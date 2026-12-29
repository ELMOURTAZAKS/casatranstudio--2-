import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { APIProvider } from '@vis.gl/react-google-maps';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cpu,
  Loader2,
  PanelRightOpen,
  Pause,
  Pin,
  PinOff,
  Play,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import { SCENARIO_EFFECTS, affectedRouteIds } from '../shared/scenarioEffects';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { authFetch } from '../lib/firebase';
import { CasablancaMap } from '../components/CasablancaMap';
import { CasablancaFallbackMap } from '../components/CasablancaFallbackMap';
import { BusInspectorDrawer, formatSec } from '../components/BusInspectorDrawer';
import { QuickBunchingChart } from '../components/QuickBunchingChart';
import { StopInspectorModal } from '../components/StopInspectorModal';
import { CpSatOptimizerModal, type ApplyResult } from '../components/CpSatOptimizerModal';
import { isDegradedResponse } from '../lib/degradedResponse';
import { CorridorProgressPanel } from '../components/CorridorProgressPanel';
import type { DemandRegime, HoldingPolicy, TrafficScenario } from '../shared/types';

/** Minimal incident shape needed for the Live map overlay. */
interface ActiveIncidentZone {
  incidentId: string;
  corridorId: string;
  corridorName: string;
  incidentType: string;
  affectedRouteIds: string[];
  status: string;
}

const DEMAND_LABELS: { value: DemandRegime; label: string }[] = [
  { value: 'OFF_PEAK', label: 'Off-Peak' },
  { value: 'MIDDAY', label: 'Midday' },
  { value: 'MORNING_PEAK', label: 'AM Peak' },
  { value: 'EVENING_SURGE', label: 'PM Surge' },
];

const TRAFFIC_SCENARIO_LABELS: { value: TrafficScenario; label: string; shortLabel: string }[] = [
  { value: 'NORMAL_FLOW', label: 'Normal Flow', shortLabel: 'Normal' },
  { value: 'DOWNTOWN_GRIDLOCK', label: 'Downtown Gridlock', shortLabel: 'Gridlock' },
  { value: 'HUB_EVENT_SURGE', label: 'Hub Event Surge', shortLabel: 'Hub Surge' },
  { value: 'RAIN_SLOWDOWN', label: 'Rain Slowdown', shortLabel: 'Rain' },
  { value: 'CORRIDOR_INCIDENT', label: 'Corridor Incident', shortLabel: 'Incident' },
];

const POLICY_LABELS: { value: HoldingPolicy; label: string }[] = [
  { value: 'NONE', label: 'No Control' },
  { value: 'FIXED_60S', label: 'Fixed 60s' },
  { value: 'NAIVE_HEADWAY', label: 'Naive HW' },
  { value: 'ML_EQUALIZER', label: 'ML Equalizer' },
];

export const LiveNetworkPage: React.FC = () => {
  const navigate = useNavigate();
  const { permissions, profile } = useAuth();
  const {
    snapshot,
    connected,
    runtimeMapsKey,
    clientConfigLoaded,
    pushNotice,
    refreshSnapshot,
    setRunning,
    setSpeed,
    setMaxBusSpeed,
    setDemandRegime,
    setTrafficScenario,
    setTrafficIntensity,
    resetSim,
    perturbBus,
    surgeStop,
    setHoldingPolicy,
    applyHold,
    releaseHold,
  } = useTransit();

  const {
    controlsRailOpen,
    setControlsRailOpen,
    controlsCollapsed,
    setControlsCollapsed,
    inspectorOpen,
    setInspectorOpen,
    selectedRouteId,
    setSelectedRouteId,
    selectedBusId,
    setSelectedBusId,
    selectedStop,
    setSelectedStop,
    directionFilter,
    setDirectionFilter,
    showStops,
    setShowStops,
    followBus,
    setFollowBus,
    cpSatOpen,
    setCpSatOpen,
  } = useWorkspaceStore();

  const [pendingControlTask, setPendingControlTask] = useState<{
    label: string;
    detail: string;
  } | null>(null);
  const [draftIntensity, setDraftIntensity] = useState<number | null>(null);
  const [activeMaxSpeedKmh, setActiveMaxSpeedKmh] = useState<number>(60);
  const [scenarioChipExpanded, setScenarioChipExpanded] = useState(false);
  const [activeIncidents, setActiveIncidents] = useState<ActiveIncidentZone[]>([]);
  const [baselinePin, setBaselinePin] = useState<{
    label: string;
    headwayCV: number;
    bunchedPairsCount: number;
    avgExcessWaitSec: number;
    onTimePct: number;
  } | null>(null);

  const isControlBusy = pendingControlTask !== null;

  const prevScenarioRef = useRef<string | null>(null);

  // Poll GET /api/v1/incidents every 10 s to populate the active-incident zone
  // overlay (Requirement 5.3). Runs alongside the snapshot stream so the overlay
  // stays current without a full page reload.
  useEffect(() => {
    let cancelled = false;

    const fetchIncidents = () => {
      void authFetch('/api/v1/incidents')
        .then(async (res) => {
          if (cancelled || !res.ok) return;
          const data = (await res.json()) as {
            incidents?: ActiveIncidentZone[];
          };
          if (cancelled) return;
          const active = (data.incidents ?? []).filter((i) => i.status === 'ACTIVE');
          setActiveIncidents(active);
        })
        .catch(() => {
          // Network failures are silent — the overlay simply stays at its last
          // known state rather than displaying an error on the map.
        });
    };

    fetchIncidents();
    const timerId = window.setInterval(fetchIncidents, 10_000);

    return () => {
      cancelled = true;
      window.clearInterval(timerId);
    };
  }, []);

  const envMapsKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY;
  const mapsApiKey =
    envMapsKey && envMapsKey.startsWith('AIza') && envMapsKey.length > 20
      ? envMapsKey
      : runtimeMapsKey && runtimeMapsKey.startsWith('AIza') && runtimeMapsKey.length > 20
      ? runtimeMapsKey
      : '';

  const selectedBus = useMemo(() => {
    if (!snapshot || !selectedBusId) return null;
    return snapshot.buses.find((b) => b.busId === selectedBusId) ?? null;
  }, [snapshot, selectedBusId]);

  const filteredBuses = useMemo(() => {
    if (!snapshot) return [];
    return snapshot.buses.filter((b) => {
      if (selectedRouteId !== 'ALL' && b.routeId !== selectedRouteId) return false;
      if (directionFilter !== 'ALL' && b.direction !== directionFilter) return false;
      return true;
    });
  }, [snapshot, selectedRouteId, directionFilter]);

  // Track scenario changes and emit a notification when the scenario changes.
  // Must run before the early return so hooks are always called in the same order.
  const currentScenario = snapshot?.config.trafficScenario ?? null;
  React.useEffect(() => {
    if (currentScenario === null) return;
    const prev = prevScenarioRef.current;
    if (prev !== null && prev !== currentScenario) {
      const newEffect = SCENARIO_EFFECTS[currentScenario];
      if (newEffect) {
        pushNotice(
          'info',
          `Scenario changed to ${newEffect.label} — headway impact +${newEffect.headwayImpactPct}%`,
          'operational'
        );
      } else {
        // Returned to NORMAL_FLOW
        pushNotice('info', 'Scenario returned to Normal Flow', 'operational');
      }
    }
    prevScenarioRef.current = currentScenario;
  }, [currentScenario, pushNotice]);

  if (!snapshot) return null;

  const { config, routes: rawRoutes, buses: rawBuses, kpis, routePerformance, bunchingTrend, traciStatus } = snapshot;
  // Runtime guard: snapshot frames from WebSocket can arrive with missing arrays
  // during simulator resets. Never pass undefined to .map() calls.
  const routes = rawRoutes ?? [];
  const buses = rawBuses ?? [];

  // Compute the active scenario effect (null for NORMAL_FLOW).
  const activeEffect = SCENARIO_EFFECTS[config.trafficScenario] ?? null;
  const affectedIds = affectedRouteIds(activeEffect, routes.map((r) => r.routeId));

  const handleSelectBus = (busId: string | null) => {
    setSelectedBusId(busId);
    if (busId) {
      setInspectorOpen(true);
      const bus = snapshot.buses.find((b) => b.busId === busId);
      if (bus) setSelectedRouteId(bus.routeId);
    } else {
      setFollowBus(false);
    }
  };

  const runLockedControl = async (
    label: string,
    detail: string,
    action: () => Promise<unknown>
  ) => {
    if (isControlBusy) return;
    if (!permissions.canOperateLiveSim) {
      pushNotice(
        'warning',
        profile
          ? `Role ${profile.role} cannot execute live dispatch controls (Dispatcher or Admin required).`
          : 'Sign in with Google from the top bar to execute live SUMO controls.'
      );
      return;
    }
    setPendingControlTask({ label, detail });
    const minWait = new Promise((r) => window.setTimeout(r, 260));
    try {
      await Promise.all([action(), minWait]);
    } finally {
      setPendingControlTask(null);
    }
  };

  const handleResetSimulation = async () => {
    setSelectedBusId(null);
    setSelectedStop(null);
    setFollowBus(false);
    setBaselinePin(null);
    setDraftIntensity(null);
    await runLockedControl(
      'Resetting Eclipse SUMO & Fleet',
      'Respawning active fleet across Casablanca corridors…',
      async () => {
        await resetSim();
        await refreshSnapshot();
      }
    );
  };

  const handleToggleRunning = (nextRunning: boolean) =>
    void runLockedControl(
      nextRunning ? 'Resuming Eclipse SUMO' : 'Stopping Eclipse SUMO',
      nextRunning
        ? 'Restarting TraCI simulation steps across active corridors…'
        : 'Pausing all vehicles and locking simulation clock…',
      () => setRunning(nextRunning)
    );

  const handleApplyCpSatHolds = async (
    routeScope: string | 'ALL',
    maxHoldCap: number
  ): Promise<ApplyResult> => {
    if (!permissions.canOperateLiveSim) {
      return { applied: false, reason: 'not_authorized' };
    }
    try {
      // Build per-bus inputs from the live snapshot with real ETA values.
      // SimulatedBus has nextStopIndex but no nextStopId. We use the first
      // upcomingStop from predictions which carries the real stop ID from
      // the ML service, falling back to nextStopName from the bus frame.
      const liveBuses = (snapshot?.buses ?? [])
        .filter((b) => routeScope === 'ALL' || b.routeId === routeScope)
        .map((b) => {
          const preds = (b as unknown as {
            predictions?: {
              nextStopEtaSec?: number;
              nextStopScheduledEtaSec?: number;
              upcomingStops?: Array<{ stopId?: string; stopName?: string }>;
            };
          }).predictions ?? {};
          const upcomingStop = preds.upcomingStops?.[0];
          // Derive next_stop_id from predictions.upcomingStops[0].stopId if available
          const nextStopId = upcomingStop?.stopId ?? '';
          const nextStopName = b.nextStopName ?? upcomingStop?.stopName ?? '';
          return {
            bus_id:                   b.busId,
            fleet_code:               b.fleetCode ?? '',
            route_id:                 b.routeId,
            direction:                b.direction,
            scheduled_headway_sec:    b.scheduledHeadwaySec ?? 300,
            current_headway_sec:      b.forwardHeadwaySec ?? 300,
            // Use real ML-predicted ETA values, not zeros
            estimated_arrival_sec:    preds.nextStopEtaSec ?? 0,
            scheduled_arrival_sec:    preds.nextStopScheduledEtaSec ?? 0,
            passenger_load:           b.passengerLoad ?? 0,
            waiting_passengers:       0,
            next_stop_id:             nextStopId,
            next_stop_name:           nextStopName,
          };
        });

      if (liveBuses.length === 0) {
        return {
          applied: false,
          reason: 'error',
          message: 'No live buses found for this scope. Is the simulator running?',
        };
      }

      const res = await authFetch('/api/v1/dispatch/optimize', {
        method: 'POST',
        body: JSON.stringify({
          ...(routeScope !== 'ALL' && { routeId: routeScope }),
          maxHoldSec: maxHoldCap,
          apply: true,
          buses: liveBuses,
        }),
      });

      // Auth failures
      if (res.status === 401 || res.status === 403) {
        return { applied: false, reason: 'not_authorized' };
      }

      const data = await res.json();

      // Degraded Preview Runtime response
      if (isDegradedResponse(data)) {
        return { applied: false, reason: 'degraded' };
      }

      // Handle fallback solver block — retry with explicit opt-in
      const typedData = data as { applied?: boolean; applyBlockedReason?: string };
      if (
        res.ok &&
        !typedData.applied &&
        typedData.applyBlockedReason === 'solver_fallback_requires_explicit_opt_in'
      ) {
        const retryRes = await authFetch('/api/v1/dispatch/optimize', {
          method: 'POST',
          body: JSON.stringify({
            ...(routeScope !== 'ALL' && { routeId: routeScope }),
            maxHoldSec: maxHoldCap,
            apply: true,
            forceApplyFallback: true,
            buses: liveBuses,
          }),
        });
        const retryData = (await retryRes.json()) as { applied?: boolean };
        if (retryData.applied === true) {
          await refreshSnapshot();
          return { applied: true };
        }
        return {
          applied: false,
          reason: 'error' as const,
          message: 'Solver used fallback mode — holds could not be applied. The ML service may be offline.',
        };
      }

      // Other HTTP errors
      if (!res.ok) {
        return {
          applied: false,
          reason: 'error',
          message: (data as { error?: string }).error ?? `Server error ${res.status}`,
        };
      }

      // Success — refresh the map snapshot
      if ((data as { applied?: boolean }).applied === true) {
        await refreshSnapshot();
        return { applied: true };
      }

      return {
        applied: false,
        reason: 'error',
        message: (data as { message?: string }).message ?? 'Orchestrator did not confirm holds were applied.',
      };
    } catch (err) {
      return {
        applied: false,
        reason: 'error',
        message: err instanceof Error ? err.message : 'Network error applying holds.',
      };
    }
  };

  return (
    <div className="flex h-full w-full overflow-hidden relative">
      {/* Left Route & Simulation Control Rail */}
      {controlsRailOpen && (
        <aside className="hidden lg:flex w-72 shrink-0 flex-col border-r border-slate-200 bg-white overflow-y-auto">
          <div className="border-b border-slate-200 p-3.5 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="text-xs font-semibold text-slate-900 block">
                  Simulator Control
                </span>
                <span className="text-[10px] font-mono tabular-nums text-slate-500 block truncate">
                  {config.sourceMode === 'EXTERNAL_TRACI' && traciStatus.connected
                    ? `External TraCI · Step ${traciStatus.sumoStep}`
                    : `SUMO-Graph · ${buses.length} buses`}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span
                  className={`tabular-nums text-[11px] font-medium ${
                    config.running ? 'text-slate-500' : 'text-amber-700'
                  }`}
                >
                  {formatSec(config.simTimeSec)} ·{' '}
                  {!config.running ? 'Stopped' : connected ? 'Live' : 'Sync'}
                </span>
                <button
                  type="button"
                  onClick={() => setControlsCollapsed(!controlsCollapsed)}
                  className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
                  title={controlsCollapsed ? 'Expand controls' : 'Collapse controls'}
                >
                  {controlsCollapsed ? (
                    <ChevronDown className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronUp className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
            </div>

            <div className="mt-2.5 flex items-center gap-2">
              <button
                type="button"
                disabled={isControlBusy}
                onClick={() => handleToggleRunning(!config.running)}
                className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold text-white transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                  config.running
                    ? 'bg-slate-900 hover:bg-slate-800'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {config.running ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    Stop
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    Resume
                  </>
                )}
              </button>
              <button
                type="button"
                disabled={isControlBusy}
                onClick={() => void handleResetSimulation()}
                className="inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className={`h-3.5 w-3.5 ${isControlBusy ? 'animate-spin' : ''}`} />
                Reset
              </button>
            </div>

            {!controlsCollapsed && (
              <div className="mt-3 space-y-3">
                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Simulation Speed
                  </div>
                  <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
                    {[1, 2, 5, 10].map((spd) => (
                      <button
                        key={spd}
                        type="button"
                        disabled={isControlBusy}
                        onClick={() =>
                          void runLockedControl(
                            `Setting Simulation Speed to ${spd}x`,
                            'Adjusting Eclipse SUMO TraCI substep pacing…',
                            () => setSpeed(spd)
                          )
                        }
                        className={`tabular-nums rounded-md py-1 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                          config.speedMultiplier === spd
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {spd}x
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Max Bus Speed (SUMO)
                  </div>
                  <div className="grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
                    {([20, 40, 60, 90] as const).map((kmh) => (
                      <button
                        key={kmh}
                        type="button"
                        disabled={isControlBusy}
                        onClick={() => {
                          setActiveMaxSpeedKmh(kmh);
                          void runLockedControl(
                            `Max Bus Speed → ${kmh} km/h`,
                            'Applying speed limit to all SUMO vehicles via TraCI…',
                            () => setMaxBusSpeed(kmh)
                          );
                        }}
                        className={`tabular-nums rounded-md py-1 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                          activeMaxSpeedKmh === kmh
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {kmh}
                      </button>
                    ))}
                  </div>
                  <p className="mt-1 text-[10px] text-slate-400">km/h · SUMO vehicles via TraCI · default 60</p>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Passenger Demand Regime
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                    {DEMAND_LABELS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        disabled={isControlBusy}
                        onClick={() =>
                          void runLockedControl(
                            `Applying ${item.label} Demand`,
                            'Updating stop arrival rates and dwell delays…',
                            () => setDemandRegime(item.value)
                          )
                        }
                        className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          config.demandRegime === item.value
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Traffic &amp; Disruption Scenario
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                    {TRAFFIC_SCENARIO_LABELS.map((item, idx) => (
                      <button
                        key={item.value}
                        type="button"
                        disabled={isControlBusy}
                        onClick={() =>
                          void runLockedControl(
                            `Loading ${item.label}`,
                            'Rewriting live Eclipse SUMO road edge speed limits…',
                            () => setTrafficScenario(item.value)
                          )
                        }
                        className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          idx === TRAFFIC_SCENARIO_LABELS.length - 1 ? 'col-span-2' : ''
                        } ${
                          config.trafficScenario === item.value
                            ? 'bg-white text-slate-900 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between text-[11px]">
                    <span className="font-medium text-slate-500">Traffic Intensity</span>
                    <span className="font-mono tabular-nums font-semibold text-slate-800">
                      {(draftIntensity ?? config.trafficIntensity).toFixed(2)}x
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.7}
                    max={1.8}
                    step={0.05}
                    disabled={isControlBusy}
                    value={draftIntensity ?? config.trafficIntensity}
                    onChange={(e) => setDraftIntensity(Number(e.target.value))}
                    onMouseUp={(e) => {
                      const val = Number((e.target as HTMLInputElement).value);
                      setDraftIntensity(null);
                      void runLockedControl(
                        `Applying ${val.toFixed(2)}x Traffic Load`,
                        'Updating congestion scaling on SUMO links…',
                        () => setTrafficIntensity(val)
                      );
                    }}
                    className="w-full accent-blue-600 cursor-pointer disabled:opacity-50"
                  />
                </div>

                <div>
                  <div className="mb-1 text-[11px] font-medium text-slate-500">
                    Holding Control Policy
                  </div>
                  <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                    {POLICY_LABELS.map((item) => (
                      <button
                        key={item.value}
                        type="button"
                        disabled={isControlBusy}
                        onClick={() =>
                          void runLockedControl(
                            `Switching Policy to ${item.label}`,
                            'Configuring real-time stop holding rules…',
                            () => setHoldingPolicy(item.value)
                          )
                        }
                        className={`rounded-md py-1 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 ${
                          config.holdingPolicy === item.value
                            ? 'bg-white text-blue-700 shadow-sm'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={isControlBusy}
                  onClick={() => setCpSatOpen(true)}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <Cpu className="h-3.5 w-3.5" />
                  Optimize Hold Times (CP-SAT)
                </button>
              </div>
            )}
          </div>

          <div className="flex-1 min-h-[240px] p-4 overflow-y-auto">
            <div className="flex items-center justify-between mb-2.5">
              <span className="text-xs font-semibold text-slate-900">
                Casablanca Corridors ({routes.length})
              </span>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showStops}
                  onChange={(e) => setShowStops(e.target.checked)}
                  className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Stops
              </label>
            </div>

            <div className="space-y-1">
              <button
                type="button"
                onClick={() => {
                  setSelectedRouteId('ALL');
                  handleSelectBus(null);
                }}
                className={`w-full rounded-lg px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                  selectedRouteId === 'ALL'
                    ? 'bg-blue-50 text-blue-800 font-semibold'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <div className="flex items-center justify-between">
                  <span>All Active Lines</span>
                  <span className="tabular-nums text-[11px]">{buses.length} buses</span>
                </div>
              </button>

              {routes.map((route) => {
                const routeBuses = buses.filter((b) => b.routeId === route.routeId);
                const bunched = routeBuses.filter((b) => b.bunchingStatus === 'BUNCHED').length;
                const active = selectedRouteId === route.routeId;

                return (
                  <button
                    key={route.routeId}
                    type="button"
                    onClick={() => {
                      setSelectedRouteId(route.routeId);
                      handleSelectBus(null);
                    }}
                    className={`w-full rounded-lg px-3 py-2 text-left transition-colors cursor-pointer ${
                      active ? 'bg-blue-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white shrink-0"
                        style={{ backgroundColor: route.color }}
                      >
                        {route.shortName}
                      </span>
                      <span className="truncate text-xs font-medium text-slate-900">
                        {route.longName}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <span className="tabular-nums">{routeBuses.length} buses</span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">H={formatSec(route.scheduledHeadwaySec)}</span>
                      {bunched > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-red-700 tabular-nums">
                            {bunched} bunched
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Per-corridor plan-progress indicators — Requirement 7.2 */}
          <div className="shrink-0 p-4 border-t border-slate-200">
            <CorridorProgressPanel corridorKpis={snapshot.corridorKpis} />
          </div>
        </aside>
      )}

      {/* Center Viewport */}
      <section className="flex flex-1 flex-col min-w-0 overflow-hidden">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 py-2 overflow-x-auto">
          <div className="flex items-center gap-2 lg:hidden">
            <button
              type="button"
              disabled={isControlBusy}
              onClick={() => handleToggleRunning(!config.running)}
              className="inline-flex items-center gap-1 rounded-md bg-slate-900 px-2.5 py-1 text-xs font-semibold text-white whitespace-nowrap disabled:opacity-50"
            >
              {config.running ? 'Pause' : 'Play'}
            </button>
          </div>

          <div className="hidden lg:flex items-center gap-2">
            <button
              type="button"
              onClick={() => setControlsRailOpen(!controlsRailOpen)}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              {controlsRailOpen ? 'Hide Controls' : 'Show Controls'}
            </button>
            {!inspectorOpen && (
              <button
                type="button"
                onClick={() => setInspectorOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <PanelRightOpen className="h-3.5 w-3.5" />
                Active Fleet
              </button>
            )}
          </div>

          <div className="flex items-center gap-3.5 text-[11px] whitespace-nowrap">
            <div>
              <span className="text-slate-500">Bunched </span>
              <span
                className={`tabular-nums font-bold ${
                  kpis.bunchedPairsCount > 0 ? 'text-red-700' : 'text-emerald-700'
                }`}
              >
                {kpis.bunchedPairsCount}
              </span>
              <span className="text-slate-400">/{kpis.totalBuses}</span>
            </div>
            <div>
              <span className="text-slate-500">CV </span>
              <span className="tabular-nums font-bold text-slate-900">{kpis.headwayCV}%</span>
            </div>
            <div>
              <span className="text-slate-500">Wait </span>
              <span className="tabular-nums font-bold text-slate-900">
                {formatSec(kpis.avgExcessWaitSec)}
              </span>
            </div>
            <div>
              <span className="text-slate-500">ETA </span>
              <span className="tabular-nums font-bold text-blue-700">
                {kpis.mlNextStopMaeSec !== null
                  ? `${kpis.mlNextStopMaeSec.toFixed(1)}s`
                  : 'Sync'}
              </span>
            </div>
            <div>
              <span className="text-slate-500">Holds </span>
              <span className="tabular-nums font-bold text-amber-700">
                {kpis.activeHoldsCount}
              </span>
            </div>

            {baselinePin ? (
              <div className="flex items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-mono tabular-nums">
                <span className="font-sans font-semibold text-slate-600">
                  vs {baselinePin.label}:
                </span>
                <span
                  className={
                    kpis.headwayCV - baselinePin.headwayCV > 0.2
                      ? 'font-semibold text-red-700'
                      : 'font-semibold text-emerald-700'
                  }
                >
                  CV {kpis.headwayCV - baselinePin.headwayCV >= 0 ? '+' : ''}
                  {(kpis.headwayCV - baselinePin.headwayCV).toFixed(1)}%
                </span>
                <button
                  type="button"
                  onClick={() => setBaselinePin(null)}
                  className="ml-1 inline-flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <PinOff className="h-3 w-3" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  const scLabel =
                    TRAFFIC_SCENARIO_LABELS.find((s) => s.value === config.trafficScenario)
                      ?.shortLabel ?? config.trafficScenario;
                  const polLabel =
                    POLICY_LABELS.find((p) => p.value === config.holdingPolicy)?.label ??
                    config.holdingPolicy;
                  setBaselinePin({
                    label: `${scLabel} / ${polLabel}`,
                    headwayCV: kpis.headwayCV,
                    bunchedPairsCount: kpis.bunchedPairsCount,
                    avgExcessWaitSec: kpis.avgExcessWaitSec,
                    onTimePct: kpis.onTimePct,
                  });
                }}
                className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Pin className="h-3 w-3 text-blue-600" />
                Pin Baseline
              </button>
            )}
          </div>
        </div>

        {/* Scenario-active chip — Requirement 7.1, 7.2, 7.3 */}
        {activeEffect !== null && (
          <div className="shrink-0 border-b border-amber-200 bg-amber-50 px-3 py-1.5">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600" aria-hidden="true" />
              <span className="text-xs font-semibold text-amber-900">
                {activeEffect.label}
              </span>
              <span className="text-[11px] text-amber-700">
                — edge speeds -{activeEffect.speedReductionPct}% · headway +{activeEffect.headwayImpactPct}% predicted
              </span>
              <button
                type="button"
                onClick={() => setScenarioChipExpanded((v) => !v)}
                className="ml-auto inline-flex items-center gap-0.5 rounded border border-amber-200 bg-white px-1.5 py-0.5 text-[10px] font-medium text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer shrink-0"
                aria-expanded={scenarioChipExpanded}
              >
                {scenarioChipExpanded ? (
                  <>Less <ChevronUp className="h-3 w-3" /></>
                ) : (
                  <>Routes <ChevronDown className="h-3 w-3" /></>
                )}
              </button>
            </div>
            {scenarioChipExpanded && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {affectedIds.length === 0 ? (
                  <span className="text-[11px] text-amber-700 italic">All routes affected</span>
                ) : (
                  affectedIds.map((routeId) => {
                    const route = routes.find((r) => r.routeId === routeId);
                    return (
                      <span
                        key={routeId}
                        className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                        style={{ backgroundColor: route?.color ?? '#78716c' }}
                      >
                        {route?.shortName ?? routeId}
                      </span>
                    );
                  })
                )}
              </div>
            )}
          </div>
        )}

        <div className="relative flex-1 min-h-[260px] w-full">
          {/* Active incident zone overlay — Requirement 5.3 */}
          {activeIncidents.length > 0 && (
            <div className="absolute top-0 left-0 right-0 z-10 border-b border-red-200 bg-red-50 px-3 py-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-600" aria-hidden="true" />
                <span className="text-xs font-semibold text-red-900">
                  {activeIncidents.length === 1
                    ? 'Active corridor incident'
                    : `${activeIncidents.length} active corridor incidents`}
                </span>
                <span className="text-[11px] text-red-700">—</span>
                {activeIncidents.map((inc) => (
                  <span
                    key={inc.incidentId}
                    className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-red-800"
                  >
                    {inc.corridorName || inc.corridorId}
                    <span className="font-normal text-red-500">· {inc.incidentType}</span>
                  </span>
                ))}
              </div>
            </div>
          )}
          {Boolean(mapsApiKey && mapsApiKey.startsWith('AIza') && mapsApiKey.length > 20) ? (
            <APIProvider
              apiKey={mapsApiKey}
              libraries={['marker', 'maps', 'core']}
              language="en"
              region="MA"
            >
              <CasablancaMap
                routes={routes}
                buses={buses}
                selectedRouteId={selectedRouteId}
                selectedBusId={selectedBusId}
                selectedStopId={selectedStop?.stop.stopId ?? null}
                showStops={showStops}
                onToggleStops={() => setShowStops(!showStops)}
                directionFilter={directionFilter}
                onChangeDirectionFilter={setDirectionFilter}
                followBus={followBus}
                onDisableFollow={() => setFollowBus(false)}
                onSelectBus={handleSelectBus}
                onSelectStop={(stop, route) => {
                  setSelectedStop({ stop, route });
                  handleSelectBus(null);
                }}
              />
            </APIProvider>
          ) : !clientConfigLoaded ? (
            <div className="flex h-full w-full items-center justify-center bg-slate-100 text-xs text-slate-500">
              Loading Google Maps network view...
            </div>
          ) : (
            <CasablancaFallbackMap
              routes={routes}
              buses={buses}
              selectedRouteId={selectedRouteId}
              selectedBusId={selectedBusId}
              selectedStopId={selectedStop?.stop.stopId ?? null}
              showStops={showStops}
              onToggleStops={() => setShowStops(!showStops)}
              directionFilter={directionFilter}
              onChangeDirectionFilter={setDirectionFilter}
              followBus={followBus}
              reasonNotice="Vector Map Mode · Google Maps API key unavailable"
              onDisableFollow={() => setFollowBus(false)}
              onSelectBus={handleSelectBus}
              onSelectStop={(stop, route) => {
                setSelectedStop({ stop, route });
                handleSelectBus(null);
              }}
            />
          )}

          <QuickBunchingChart
            bunchingTrend={bunchingTrend}
            routePerformance={routePerformance}
            spacingBunchedCount={kpis.spacingBunchedCount}
            onOpenFullAnalytics={() => navigate('/analytics')}
            onSelectRoute={(routeId) => {
              setSelectedRouteId(routeId);
              handleSelectBus(null);
            }}
          />
        </div>
      </section>

      {inspectorOpen && (
        <aside className="hidden md:block w-80 xl:w-[360px] shrink-0 h-full overflow-hidden">
          <BusInspectorDrawer
            buses={filteredBuses}
            routes={routes}
            selectedBus={selectedBus}
            selectedStop={selectedStop}
            simTimeSec={config.simTimeSec}
            simClockBaseSec={config.simClockBaseSec}
            followBus={followBus}
            onToggleFollowBus={() => setFollowBus(!followBus)}
            onSelectBus={handleSelectBus}
            onCollapsePanel={() => setInspectorOpen(false)}
            onApplyHold={(busId, holdSec) =>
              void runLockedControl(
                `Holding Bus (${holdSec}s)`,
                'Sending stop hold command to Eclipse SUMO…',
                () => applyHold(busId, holdSec)
              )
            }
            onReleaseHold={(busId) =>
              void runLockedControl(
                'Releasing Bus Hold',
                'Resuming bus departure in Eclipse SUMO…',
                () => releaseHold(busId)
              )
            }
            onPerturbBus={(busId, delaySec) =>
              void runLockedControl(
                `Injecting +${Math.round(delaySec / 60)}m Delay`,
                'Applying traffic delay to vehicle in SUMO…',
                () => perturbBus(busId, delaySec)
              )
            }
            onSurgeStop={(routeId, stopId, extraPax) =>
              void runLockedControl(
                `Adding +${extraPax} Waiting Passengers`,
                'Updating stop boarding queue and dwell impact…',
                () => surgeStop(routeId, stopId, extraPax)
              )
            }
          />
        </aside>
      )}

      {pendingControlTask && (
        <div
          className="absolute bottom-4 right-4 z-40 flex items-center gap-3 rounded-xl border border-slate-200 bg-white/95 px-4 py-3 shadow-lg backdrop-blur-sm"
          role="status"
          aria-live="polite"
        >
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" />
          <div className="min-w-0">
            <div className="text-xs font-bold text-slate-900">{pendingControlTask.label}</div>
            <div className="text-[10px] text-slate-500 truncate max-w-[220px]">
              {pendingControlTask.detail}
            </div>
          </div>
        </div>
      )}

      {cpSatOpen && (
        <CpSatOptimizerModal
          routes={routes ?? []}
          liveBuses={((buses ?? []) as typeof buses).map((b) => {
            const preds = (b as unknown as {
              predictions?: {
                nextStopEtaSec?: number;
                nextStopScheduledEtaSec?: number;
                upcomingStops?: Array<{ stopId?: string; stopName?: string }>;
              };
            }).predictions ?? {};
            const upcomingStop = preds.upcomingStops?.[0];
            return {
              busId:                 b.busId,
              fleetCode:             b.fleetCode,
              routeId:               b.routeId,
              direction:             b.direction,
              scheduledHeadwaySec:   b.scheduledHeadwaySec,
              forwardHeadwaySec:     b.forwardHeadwaySec,
              passengerLoad:         b.passengerLoad,
              nextStopName:          b.nextStopName,
              nextStopId:            upcomingStop?.stopId ?? '',
              estimatedArrivalSec:   preds.nextStopEtaSec,
              scheduledArrivalSec:   preds.nextStopScheduledEtaSec,
            };
          })}
          selectedRouteId={selectedRouteId}
          maxHoldSec={config.maxHoldSec}
          onClose={() => setCpSatOpen(false)}
          onApplyInSumo={handleApplyCpSatHolds}
          onSelectBusOnMap={(busId) => {
            handleSelectBus(busId);
            setCpSatOpen(false);
          }}
        />
      )}

      {selectedStop && (
        <StopInspectorModal
          stop={selectedStop.stop}
          route={selectedStop.route}
          allRoutes={routes}
          activeBuses={buses}
          onClose={() => setSelectedStop(null)}
          onSelectBus={(busId) => {
            handleSelectBus(busId);
            setSelectedStop(null);
          }}
          onFocusRoute={(routeId) => {
            setSelectedRouteId(routeId);
            handleSelectBus(null);
            setSelectedStop(null);
          }}
        />
      )}
    </div>
  );
};
