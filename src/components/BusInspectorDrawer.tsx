import React, { useMemo, useState, useEffect } from 'react';
import {
  AlertTriangle,
  Bus,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Gauge,
  PanelRightClose,
  PauseCircle,
  Play,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { BatchPredictionBus, SimulatedBus, TransitRoute, TransitStop } from '../shared/types';
import { apiUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';

interface BusInspectorDrawerProps {
  buses: SimulatedBus[];
  routes: TransitRoute[];
  selectedBus: SimulatedBus | null;
  selectedStop: { stop: TransitStop; route: TransitRoute } | null;
  simTimeSec: number;
  simClockBaseSec: number;
  followBus: boolean;
  onToggleFollowBus: () => void;
  onSelectBus: (busId: string | null) => void;
  onCollapsePanel?: () => void;
  onApplyHold: (busId: string, holdSec: number) => void;
  onReleaseHold: (busId: string) => void;
  onPerturbBus: (busId: string, delaySec: number) => void;
  onSurgeStop: (routeId: string, stopId: string, extraPax: number) => void;
}

type InspectorTab = 'roadmap' | 'intel' | 'controls';

export function formatSec(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m === 0) return `${rem}s`;
  return `${m}m ${String(rem).padStart(2, '0')}s`;
}

/** Format a signed delay value for the roadmap badge.
 *  |sec| < 60  → "+42s" / "-18s"
 *  |sec| >= 60 → "+4m 35s" / "-2m" (omits seconds component when rem===0)
 */
export function formatDelay(sec: number): string {
  const abs = Math.abs(sec);
  const sign = sec >= 0 ? '+' : '-';
  if (abs < 60) return `${sign}${abs}s`;
  const m = Math.floor(abs / 60);
  const s = abs % 60;
  return s === 0 ? `${sign}${m}m` : `${sign}${m}m ${String(s).padStart(2, '0')}s`;
}

export function formatClockTime(baseSec: number, offsetSec: number): string {
  const total = ((Math.round(baseSec + offsetSec) % 86400) + 86400) % 86400;
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Fetches canonical Segment ETA and Terminal ETA for `busIds` from
 * POST /api/v1/predict/batch (Requirements 3.2, 4.3).
 * Returns a map keyed by busId. Null when the endpoint is unavailable.
 */
function useBatchPredictions(busIds: string[]): Record<string, BatchPredictionBus> | null {
  const [data, setData] = useState<Record<string, BatchPredictionBus> | null>(null);

  useEffect(() => {
    if (busIds.length === 0) return;
    let cancelled = false;
    authFetch(apiUrl('/api/v1/predict/batch'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ busIds }),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { predictions?: BatchPredictionBus[] } | null) => {
        if (cancelled || !json?.predictions) return;
        const map: Record<string, BatchPredictionBus> = {};
        for (const p of json.predictions) {
          map[p.busId] = p;
        }
        setData(map);
      })
      .catch(() => {
        // Silently degrade — UI shows "—" for unavailable values.
      });
    return () => {
      cancelled = true;
    };
    // Re-fetch when the set of busIds changes meaningfully (join is stable under same buses).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busIds.join(',')]);

  return data;
}

export const BusInspectorDrawer: React.FC<BusInspectorDrawerProps> = ({
  buses,
  routes,
  selectedBus,
  selectedStop,
  simTimeSec,
  simClockBaseSec,
  followBus,
  onToggleFollowBus,
  onSelectBus,
  onCollapsePanel,
  onApplyHold,
  onReleaseHold,
  onPerturbBus,
  onSurgeStop,
}) => {
  const [activeTab, setActiveTab] = useState<InspectorTab>('roadmap');
  const [fleetFilter, setFleetFilter] = useState<'ALL' | 'OUTBOUND' | 'INBOUND' | 'BUNCHED'>('ALL');
  const [listCollapsed, setListCollapsed] = useState(false);

  // Canonical Segment ETA + Terminal ETA from /api/v1/predict/batch (Req 3.2, 4.3)
  const batchBusIds = useMemo(
    () => (selectedBus ? [selectedBus.busId] : buses.map((b) => b.busId)),
    [selectedBus, buses]
  );
  const batchPredictions = useBatchPredictions(batchBusIds);
  const selectedBusBatch = selectedBus ? (batchPredictions?.[selectedBus.busId] ?? null) : null;

  const selectedBusRoute = useMemo(
    () => (selectedBus ? routes.find((r) => r.routeId === selectedBus.routeId) ?? null : null),
    [routes, selectedBus]
  );

  if (!selectedBus) {
    const filtered = buses.filter((b) => {
      if (fleetFilter === 'OUTBOUND') return b.direction === 'OUTBOUND';
      if (fleetFilter === 'INBOUND') return b.direction === 'INBOUND';
      if (fleetFilter === 'BUNCHED') return b.bunchingStatus === 'BUNCHED' || b.bunchingStatus === 'CONVERGING';
      return true;
    });
    const sorted = [...filtered].sort(
      (a, b) => b.predictions.bunchingProbability - a.predictions.bunchingProbability
    );

    const outCount = buses.filter((b) => b.direction === 'OUTBOUND').length;
    const inCount = buses.filter((b) => b.direction === 'INBOUND').length;
    const bunchedCount = buses.filter(
      (b) => b.bunchingStatus === 'BUNCHED' || b.bunchingStatus === 'CONVERGING'
    ).length;

    return (
      <div className="flex h-full flex-col bg-white border-l border-slate-200">
        <div className="border-b border-slate-200 px-4 py-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Active Fleet &amp; Bunching Watch
              </h2>
              <p className="mt-0.5 text-[11px] text-slate-500">
                Same-line &amp; same-direction spacing monitor ({buses.length} buses)
              </p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setListCollapsed((v) => !v)}
                className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
                title={listCollapsed ? 'Expand fleet list' : 'Collapse fleet list'}
              >
                {listCollapsed ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronUp className="h-3.5 w-3.5" />
                )}
              </button>
              {onCollapsePanel && (
                <button
                  type="button"
                  onClick={onCollapsePanel}
                  className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
                  title="Collapse right inspector panel"
                >
                  <PanelRightClose className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {!listCollapsed && (
            <div className="mt-2.5 grid grid-cols-4 gap-1 rounded-lg bg-slate-100 p-1">
              {[
                { id: 'ALL', label: `All (${buses.length})` },
                { id: 'OUTBOUND', label: `Out (${outCount})` },
                { id: 'INBOUND', label: `In (${inCount})` },
                { id: 'BUNCHED', label: `Risk (${bunchedCount})` },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFleetFilter(f.id as typeof fleetFilter)}
                  className={`rounded-md py-1 text-[10px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    fleetFilter === f.id
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}
        </div>

        {selectedStop && (
          <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-slate-900 truncate">
                {selectedStop.stop.stopName}
              </span>
              <span className="tabular-nums text-xs text-slate-600 whitespace-nowrap">
                {selectedStop.route.shortName} · Stop #{selectedStop.stop.sequence}
              </span>
            </div>
            <div className="mt-2 flex items-center justify-between text-xs text-slate-600">
              <span>
                Queue:{' '}
                <strong className="tabular-nums text-slate-900">
                  {selectedStop.stop.waitingPassengers} pax
                </strong>
              </span>
              <button
                type="button"
                onClick={() =>
                  onSurgeStop(selectedStop.route.routeId, selectedStop.stop.stopId, 14)
                }
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                +14 Pax Surge
              </button>
            </div>
          </div>
        )}

        {listCollapsed ? (
          <div className="p-4 text-xs text-slate-500">
            Active fleet list collapsed ({outCount} Outbound · {inCount} Inbound · {bunchedCount}{' '}
            converging/bunched). Click the arrow above to expand.
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {sorted.map((bus) => {
              const stateTone =
                bus.state === 'HOLDING'
                  ? 'text-amber-700'
                  : bus.state === 'LAYOVER'
                  ? 'text-blue-700'
                  : bus.bunchingStatus === 'BUNCHED'
                  ? 'text-red-700'
                  : bus.bunchingStatus === 'CONVERGING'
                  ? 'text-amber-700'
                  : 'text-emerald-700';

              const stateLabel =
                bus.state === 'HOLDING'
                  ? `Holding ${Math.ceil(bus.activeHoldRemainingSec)}s`
                  : bus.state === 'LAYOVER'
                  ? 'Terminus Turnaround'
                  : bus.bunchingStatus === 'BUNCHED'
                  ? 'Bunched'
                  : bus.bunchingStatus === 'CONVERGING'
                  ? 'Converging'
                  : 'Nominal';

              return (
                <button
                  key={bus.busId}
                  type="button"
                  onClick={() => onSelectBus(bus.busId)}
                  className="w-full px-4 py-2.5 text-left hover:bg-slate-50 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white shrink-0"
                        style={{ backgroundColor: bus.routeColor }}
                      >
                        {bus.routeShortName}
                      </span>
                      <span className="tabular-nums text-xs font-semibold text-slate-900 truncate">
                        {bus.fleetCode}
                      </span>
                    </div>
                    <span className={`text-xs font-semibold whitespace-nowrap ${stateTone}`}>
                      {stateLabel}
                    </span>
                  </div>

                  <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                    <span className="truncate max-w-[165px]">
                      <span className="font-mono font-semibold text-slate-600">
                        {bus.direction === 'INBOUND' ? 'IN ←' : 'OUT →'}
                      </span>{' '}
                      · {bus.lastPassedStopName} → {bus.nextStopName}
                    </span>
                    <span className="tabular-nums text-slate-700 font-medium whitespace-nowrap">
                      {formatSec(bus.predictions.nextStopEtaSec)} · {(() => {
                        const r = bus.scheduledHeadwaySec > 0 ? bus.forwardHeadwaySec / bus.scheduledHeadwaySec : 1;
                        if (bus.bunchingStatus === 'BUNCHED') return `${Math.min(99, Math.max(90, Math.round(99 - r * 10)))}% bunching risk`;
                        if (bus.bunchingStatus === 'CONVERGING') return `${Math.min(89, Math.max(50, Math.round(89 - (r - 0.25) * 100)))}% bunching risk`;
                        return `${Math.min(45, Math.max(2, bus.predictions.bunchingProbability))}% bunching risk`;
                      })()}
                    </span>
                  </div>
                </button>
              );
            })}
            {sorted.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-400">
                No buses match this filter.
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  const pred = selectedBus.predictions;
  const loadPct = Math.min(100, Math.round((selectedBus.passengerLoad / selectedBus.capacity) * 100));
  const fwdDiff = selectedBus.forwardHeadwaySec - selectedBus.scheduledHeadwaySec;

  const statusMeta =
    selectedBus.state === 'HOLDING'
      ? {
          label: `Holding (${Math.ceil(selectedBus.activeHoldRemainingSec)}s left)`,
          cls: 'text-amber-700 bg-amber-50 border-amber-200',
        }
      : selectedBus.bunchingStatus === 'BUNCHED'
      ? {
          label: 'Bunched Pair Detected',
          cls: 'text-red-700 bg-red-50 border-red-200',
        }
      : selectedBus.bunchingStatus === 'CONVERGING'
      ? {
          label: 'Headway Converging',
          cls: 'text-amber-700 bg-amber-50 border-amber-200',
        }
      : {
          label: 'Nominal Spacing',
          cls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
        };

  const stopLookup: Record<string, TransitStop> = {};
  selectedBusRoute?.stops.forEach((s) => {
    stopLookup[s.stopId] = s;
  });

  return (
    <div className="flex h-full flex-col bg-white border-l border-slate-200">
      {/* Header with Follow Bus & All Buses */}
      <div className="border-b border-slate-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span
              className="inline-flex h-6 items-center justify-center rounded px-2 text-xs font-bold text-white shrink-0"
              style={{ backgroundColor: selectedBus.routeColor }}
            >
              {selectedBus.routeShortName}
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="tabular-nums text-sm font-semibold text-slate-900 leading-tight">
                  {selectedBus.fleetCode}
                </h2>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                  {selectedBus.direction === 'INBOUND' ? 'IN' : 'OUT'} · T{selectedBus.tripCount ?? 1}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 truncate">
                To {selectedBus.terminusStopName}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onToggleFollowBus}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                followBus
                  ? 'bg-blue-600 text-white hover:bg-blue-700'
                  : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              title="Lock Google Map camera to follow this bus live"
            >
              <Crosshair className="h-3.5 w-3.5" />
              {followBus ? 'Following' : 'Follow'}
            </button>
            <button
              type="button"
              onClick={() => onSelectBus(null)}
              className="rounded-md border border-slate-200 px-2 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Fleet
            </button>
            {onCollapsePanel && (
              <button
                type="button"
                onClick={onCollapsePanel}
                className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
                title="Collapse right inspector panel"
              >
                <PanelRightClose className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Compact Status & Live Metrics */}
        <div
          className={`mt-2.5 flex items-center justify-between rounded-md border px-2.5 py-1 text-xs font-medium ${statusMeta.cls}`}
        >
          <span>{statusMeta.label}</span>
          <span className="tabular-nums font-semibold">
            {(() => {
              const r = selectedBus.scheduledHeadwaySec > 0 ? selectedBus.forwardHeadwaySec / selectedBus.scheduledHeadwaySec : 1;
              if (selectedBus.bunchingStatus === 'BUNCHED') return `${Math.min(99, Math.max(90, Math.round(99 - r * 10)))}% bunching risk`;
              if (selectedBus.bunchingStatus === 'CONVERGING') return `${Math.min(89, Math.max(50, Math.round(89 - (r - 0.25) * 100)))}% bunching risk`;
              return `${Math.min(45, Math.max(2, pred.bunchingProbability))}% bunching risk`;
            })()}
          </span>
        </div>

        <div className="mt-2.5 grid grid-cols-3 gap-2 text-[11px]">
          <div className="flex items-center gap-1 text-slate-600">
            <Gauge className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {(selectedBus.speedKmh ?? 0).toFixed(1)} km/h
            </span>
          </div>
          <div className="flex items-center gap-1 text-slate-600">
            <Users className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {selectedBus.passengerLoad}/{selectedBus.capacity} ({loadPct}%)
            </span>
          </div>
          <div className="flex items-center gap-1 text-slate-600 justify-end">
            <Clock className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <span className="tabular-nums font-semibold text-slate-900">
              {formatSec(selectedBus.forwardHeadwaySec)}
            </span>
          </div>
        </div>

        {/* 3 Organized Inspector Tabs */}
        <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg bg-slate-100 p-1">
          {[
            { id: 'roadmap', label: 'Roadmap' },
            { id: 'intel', label: 'Intel' },
            { id: 'controls', label: 'Controls' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id as InspectorTab)}
              className={`rounded-md py-1 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === t.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto">
        {activeTab === 'roadmap' && (
          <div className="p-4 space-y-4">
            {/* Next Stop & Terminus Quick Summary Strip */}
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-2.5">
                <div className="text-[11px] font-medium text-blue-800 truncate">
                  Next: {selectedBus.nextStopName}
                </div>
                <div className="mt-0.5 tabular-nums text-base font-bold text-blue-700">
                  {formatSec(pred.nextStopEtaSec)}
                </div>
                <div className="tabular-nums text-[10px] text-blue-700/80">
                  ETA {formatClockTime(simClockBaseSec, simTimeSec + pred.nextStopEtaSec)}
                  {pred.nextStopCi90Sec <= pred.nextStopEtaSec && ` · ±${formatSec(pred.nextStopCi90Sec)}`}
                </div>
              </div>

              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-[11px] font-medium text-slate-600 truncate">
                  Terminus Arrival
                </div>
                <div className="mt-0.5 tabular-nums text-base font-bold text-slate-900">
                  {formatSec(pred.terminusEtaSec)}
                </div>
                <div className="tabular-nums text-[10px] text-slate-500">
                  ETA {formatClockTime(simClockBaseSec, simTimeSec + pred.terminusEtaSec)} ·{' '}
                  {pred.scheduleDeviationSec >= 0
                    ? `+${pred.scheduleDeviationSec}s`
                    : `${pred.scheduleDeviationSec}s`}
                </div>
              </div>
            </div>

            {/* Google Maps Mobile-Style Full Corridor Vertical Progress Roadmap */}
            <div>
              <div className="mb-2 flex items-center justify-between text-[11px] text-slate-500">
                <span className="font-semibold text-slate-800">
                  Line {selectedBus.routeShortName} Progress Roadmap
                </span>
                <span className="tabular-nums">
                  {selectedBus.stopPassages.length} passed · {pred.upcomingStops.length} ahead
                </span>
              </div>

              <div className="relative pl-6">
                {/* Vertical corridor spine */}
                <div
                  className="absolute left-[9px] top-2 bottom-2 w-0.5 rounded-full"
                  style={{ backgroundColor: `${selectedBus.routeColor}30` }}
                />

                {/* Dwell summary */}
                {selectedBus.stopPassages.length > 0 && (() => {
                  const dwells = selectedBus.stopPassages.map(p => Math.round(4 + p.boardingPax * 1.85));
                  const avgDwell = Math.round(dwells.reduce((a,b) => a+b, 0) / dwells.length);
                  return (
                    <div className="mb-2 rounded-lg bg-blue-50 border border-blue-100 px-3 py-1.5 text-[11px] text-blue-800">
                      Avg dwell at last {dwells.length} stops: <span className="font-semibold">{avgDwell}s</span>
                      {' '}&middot; Total boarding time: <span className="font-semibold">{dwells.reduce((a,b)=>a+b,0)}s</span>
                    </div>
                  );
                })()}
                {/* 1. Passed Stops */}
                {selectedBus.stopPassages.map((pass, pIdx) => {
                  const delayBadge =
                    pass.delaySec > 30
                      ? `text-red-700`
                      : pass.delaySec < -30
                      ? `text-amber-700`
                      : `text-emerald-700`;

                  return (
                    <div key={`pass_${pass.stopId}_${pass.sequence}_${pass.actualSimTimeSec}_${pIdx}`} className="relative pb-3.5">
                      <span
                        className="absolute -left-6 top-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-white border-2"
                        style={{ borderColor: selectedBus.routeColor }}
                      >
                        <CheckCircle2
                          className="h-3.5 w-3.5"
                          style={{ color: selectedBus.routeColor }}
                        />
                      </span>

                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium text-slate-700 truncate">
                            #{pass.sequence} {pass.stopName}
                          </div>
                          <div className="tabular-nums text-[11px] text-slate-500">
                            {(() => {
                              const dwellSec = Math.round(4 + pass.boardingPax * 1.85);
                              const deptTime = formatClockTime(simClockBaseSec, pass.actualSimTimeSec + dwellSec);
                              return (
                                <span>Arr: {formatClockTime(simClockBaseSec, pass.actualSimTimeSec)} · Dep: {deptTime} · Dwell: {dwellSec}s</span>
                              );
                            })()}
                          </div>
                        </div>
                        <span className={`tabular-nums text-[11px] font-semibold whitespace-nowrap ${delayBadge}`}>
                          {formatDelay(pass.delaySec)}
                        </span>
                      </div>
                    </div>
                  );
                })}

                {/* 2. Live In-Transit Bus Segment Node */}
                <div className="relative my-1 mb-4 rounded-lg border border-blue-200 bg-blue-50/70 p-2.5">
                  <span
                    className="absolute -left-[25px] top-1/2 -translate-y-1/2 flex h-5 w-5 items-center justify-center rounded-full text-white shadow-sm"
                    style={{ backgroundColor: selectedBus.routeColor }}
                  >
                    <Bus className="h-3 w-3" />
                  </span>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-slate-900">
                      Live Position · {selectedBus.segmentProgressPct}% to {selectedBus.nextStopName}
                    </span>
                    <span className="tabular-nums text-[11px] font-semibold text-blue-700">
                      {selectedBus.state === 'HOLDING'
                        ? `Holding ${Math.ceil(selectedBus.activeHoldRemainingSec)}s`
                        : selectedBus.state === 'BOARDING'
                        ? `Boarding ${Math.ceil(selectedBus.dwellRemainingSec)}s`
                        : `${(selectedBus.speedKmh ?? 0).toFixed(0)} km/h`}
                    </span>
                  </div>
                  <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{
                        width: `${selectedBus.segmentProgressPct}%`,
                        backgroundColor: selectedBus.routeColor,
                      }}
                    />
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] font-mono tabular-nums text-slate-600">
                    <span className="truncate">
                      Edge {selectedBus.sumoEdgeId} · L{selectedBus.sumoLaneIndex}
                    </span>
                    <span
                      className={
                        selectedBus.sumoSignalState === 'RED_WAIT'
                          ? 'font-semibold text-amber-700'
                          : 'text-slate-500'
                      }
                    >
                      {selectedBus.sumoSignalState === 'RED_WAIT'
                        ? 'Signal: Red Wait'
                        : selectedBus.telemetrySource === 'EXTERNAL_TRACI'
                        ? 'External TraCI'
                        : 'SUMO-Graph'}
                    </span>
                  </div>
                </div>

                {/* 3. Next Stop + All Preview Upcoming Stops through Terminus */}
                {pred.upcomingStops.map((st, idx) => {
                  const isNext = idx === 0;
                  const isTerminus = idx === pred.upcomingStops.length - 1;
                  const stopObj = stopLookup[st.stopId];
                  const predClock = formatClockTime(simClockBaseSec, simTimeSec + st.mlEtaSec);

                  return (
                    <div
                      key={`up_${st.stopId}_${st.sequence}`}
                      className={`relative pb-3.5 ${
                        isNext ? 'rounded-lg border border-slate-200 bg-slate-50 p-2.5 mb-3 -ml-1' : ''
                      }`}
                    >
                      <span
                        className={`absolute ${isNext ? '-left-[21px] top-3' : '-left-6 top-0.5'} flex items-center justify-center rounded-full border-2 bg-white`}
                        style={{
                          width: isNext || isTerminus ? 18 : 14,
                          height: isNext || isTerminus ? 18 : 14,
                          marginLeft: isNext || isTerminus ? 1 : 3,
                          borderColor: isNext ? '#1A73E8' : selectedBus.routeColor,
                        }}
                      >
                        {(isNext || isTerminus) && (
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: isNext ? '#1A73E8' : selectedBus.routeColor }}
                          />
                        )}
                      </span>

                      <div className="flex items-start justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div
                            className={`truncate ${
                              isNext || isTerminus
                                ? 'font-semibold text-slate-900'
                                : 'font-medium text-slate-800'
                            }`}
                          >
                            #{st.sequence} {st.stopName}
                            {isTerminus ? ' (Terminus)' : st.isControlPoint ? ' · Control' : ''}
                          </div>
                          <div className="tabular-nums text-[11px] text-slate-500">
                            {(st.distanceMeters / 1000).toFixed(2)} km · {predClock}
                            {stopObj ? ` · ${stopObj.waitingPassengers} waiting` : ''}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div
                            className={`tabular-nums font-semibold ${
                              isNext ? 'text-blue-700' : 'text-slate-900'
                            }`}
                          >
                            in {formatSec(st.mlEtaSec)}
                          </div>
                          <div className="tabular-nums text-[10px] text-slate-500">
                            {st.ci90Sec <= st.mlEtaSec ? `±${formatSec(st.ci90Sec)} · ` : ''}Sched {formatSec(st.scheduledEtaSec)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'intel' && (
          <div className="divide-y divide-slate-100">
            {/* ML ETA Comparison */}
            <div className="p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  ML Arrival Estimates
                </h3>
                <span className="tabular-nums text-[11px] text-slate-500">
                  Confidence {Math.round(pred.modelConfidence * 100)}%
                </span>
              </div>

              <div className="mt-2.5 grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500 truncate">
                    Next Stop ({selectedBus.nextStopName})
                  </div>
                  <div className="mt-1 tabular-nums text-base font-bold text-blue-700">
                    {formatSec(pred.nextStopEtaSec)}
                  </div>
                  <div className="mt-0.5 tabular-nums text-[11px] text-slate-500">
                    {pred.nextStopCi90Sec <= pred.nextStopEtaSec ? `±${formatSec(pred.nextStopCi90Sec)} CI` : 'CI n/a'} · Sched {formatSec(pred.nextStopScheduledEtaSec)}
                  </div>
                </div>

                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[11px] text-slate-500 truncate">
                    Terminus ({selectedBus.terminusStopName})
                  </div>
                  <div className="mt-1 tabular-nums text-base font-bold text-slate-900">
                    {formatSec(pred.terminusEtaSec)}
                  </div>
                  <div className="mt-0.5 tabular-nums text-[11px] text-slate-500">
                    {pred.terminusCi90Sec <= pred.terminusEtaSec ? `±${formatSec(pred.terminusCi90Sec)} CI` : 'CI n/a'} · Dev {pred.scheduleDeviationSec >= 0 ? `+${pred.scheduleDeviationSec}s` : `${pred.scheduleDeviationSec}s`}
                  </div>
                </div>
              </div>

              {/* Canonical Segment ETA + Terminal ETA from /api/v1/predict/batch (Req 3.2, 4.3) */}
              <div className="mt-2.5">
                <div className="mb-1.5 text-[11px] font-medium text-slate-500">
                  Canonical ETA (Orchestrator · /api/v1/predict/batch)
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-lg border border-blue-200 bg-blue-50/60 p-2.5">
                    <div className="text-[11px] font-medium text-blue-800">Segment ETA</div>
                    <div className="mt-0.5 tabular-nums text-base font-bold text-blue-700">
                      {selectedBusBatch?.segment_eta_sec != null
                        ? formatSec(selectedBusBatch.segment_eta_sec)
                        : '—'}
                    </div>
                    <div className="mt-0.5 tabular-nums text-[10px] text-blue-700/70">
                      {selectedBusBatch?.engine ?? 'awaiting batch'}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                    <div className="text-[11px] font-medium text-slate-600">Terminal ETA</div>
                    <div className="mt-0.5 tabular-nums text-base font-bold text-slate-900">
                      {selectedBusBatch?.terminal_eta_sec != null
                        ? formatSec(selectedBusBatch.terminal_eta_sec)
                        : '—'}
                    </div>
                    <div className="mt-0.5 tabular-nums text-[10px] text-slate-500">
                      {selectedBusBatch
                        ? selectedBusBatch.terminal_eta_sec == null
                          ? 'not available'
                          : selectedBusBatch.engine
                        : 'awaiting batch'}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Headway Symmetry & Buskit Spacing */}
            <div className="p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-slate-900">Headway &amp; 1-D Spacing</span>
                <span className="tabular-nums text-slate-500">
                  Target {formatSec(selectedBus.scheduledHeadwaySec)}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <div className="rounded-lg border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500">Forward Gap (to Lead)</div>
                  <div className="mt-0.5 tabular-nums text-sm font-bold text-slate-900">
                    {formatSec(selectedBus.forwardHeadwaySec)}
                  </div>
                  <div className={`tabular-nums text-[11px] ${fwdDiff < -90 || selectedBus.isSpacingBunched ? 'text-red-600 font-semibold' : 'text-slate-500'}`}>
                    {selectedBus.physicalSpacingMeters}m · {fwdDiff >= 0 ? `+${Math.round(fwdDiff)}s` : `${Math.round(fwdDiff)}s`}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5">
                  <div className="text-[11px] text-slate-500">Link Speed &amp; q-Impact</div>
                  <div className="mt-0.5 tabular-nums text-sm font-bold text-slate-900">
                    {pred.linkSpeedKmh} km/h
                  </div>
                  <div className="tabular-nums text-[11px] text-slate-500">
                    q-dwell +{pred.stopQImpactSec}s · {(selectedBus.congestionIndex ?? 1).toFixed(2)}x
                  </div>
                </div>
              </div>
            </div>

            {/* Explainable Feature Attribution */}
            <div className="p-4 space-y-2">
              <h3 className="text-xs font-semibold text-slate-900">
                Next-Stop ML Attribution
              </h3>
              {pred.topFeatures.map((feat) => (
                <div key={feat.feature} className="flex items-center justify-between text-xs">
                  <span className="text-slate-600 truncate pr-2">{feat.label}</span>
                  <span
                    className={`tabular-nums font-semibold whitespace-nowrap ${
                      feat.impactSec > 0
                        ? 'text-amber-700'
                        : feat.impactSec < 0
                        ? 'text-emerald-700'
                        : 'text-slate-500'
                    }`}
                  >
                    {feat.impactSec > 0 ? `+${feat.impactSec}s` : `${feat.impactSec}s`}
                  </span>
                </div>
              ))}
            </div>

            {/* Live SUMO Edge & Signal State */}
            <div className="p-4 space-y-1.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900">SUMO Telemetry</span>
                <span className="font-mono tabular-nums text-[11px] font-medium text-blue-700">
                  {selectedBus.telemetrySource === 'EXTERNAL_TRACI'
                    ? 'External SUMO TraCI'
                    : 'SUMO-Graph Engine'}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>Edge &amp; Lane</span>
                <span className="font-mono tabular-nums font-medium text-slate-800">
                  {selectedBus.sumoEdgeId} (Lane {selectedBus.sumoLaneIndex})
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>Junction Signal</span>
                <span
                  className={`font-mono tabular-nums font-semibold ${
                    selectedBus.sumoSignalState === 'RED_WAIT'
                      ? 'text-amber-700'
                      : selectedBus.sumoSignalState === 'GREEN'
                      ? 'text-emerald-700'
                      : 'text-slate-700'
                  }`}
                >
                  {selectedBus.sumoSignalState}
                </span>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'controls' && (
          <div className="p-4 space-y-4">
            <div>
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  Stop Holding & Headway Equalization
                </h3>
                <span className="tabular-nums text-[11px] text-slate-500">
                  Target {formatSec(selectedBus.scheduledHeadwaySec)}
                </span>
              </div>
              <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                {pred.controlReason}
              </p>

              <div className="mt-3 flex flex-wrap gap-2">
                {pred.recommendedHoldSec > 0 && (
                  <button
                    type="button"
                    onClick={() => onApplyHold(selectedBus.busId, pred.recommendedHoldSec)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <ShieldCheck className="h-3.5 w-3.5" />
                    Apply Recommended {pred.recommendedHoldSec}s
                  </button>
                )}
                {[20, 45, 60].map((sec) => (
                  <button
                    key={sec}
                    type="button"
                    onClick={() => onApplyHold(selectedBus.busId, sec)}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                    Hold {sec}s
                  </button>
                ))}
                {selectedBus.state === 'HOLDING' && (
                  <button
                    type="button"
                    onClick={() => onReleaseHold(selectedBus.busId)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Release Hold Now
                  </button>
                )}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-4">
              <h4 className="text-xs font-semibold text-slate-900">
                Perturbation & Bunching Stress Test
              </h4>
              <p className="mt-1 text-xs text-slate-500">
                Inject an artificial traffic delay to observe downstream passenger accumulation and bus bunching propagation.
              </p>
              <button
                type="button"
                onClick={() => onPerturbBus(selectedBus.busId, 120)}
                className="mt-2.5 inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Inject +2m Delay on {selectedBus.fleetCode}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
