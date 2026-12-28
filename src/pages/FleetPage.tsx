import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  Bus,
  CheckCircle2,
  Clock,
  History,
  Layers,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Wrench,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { authFetch } from '../lib/firebase';
import { mergeFleetLiveFields, isPendingLiveSync } from '../shared/fleetLiveMerge';
import { isDegradedResponse } from '../lib/degradedResponse';
import type { TransitRoute } from '../shared/types';

export type FleetBusStatus =
  | 'IN_SERVICE'
  | 'MAINTENANCE'
  | 'OUT_OF_SERVICE'
  | 'DEPOT_RESERVE';

interface DepotRow {
  depotId: string;
  name: string;
  capacity: number;
}

interface FleetBusRow {
  busId: string;
  fleetCode: string;
  plateNumber: string;
  routeId: string | null;
  depotId: string;
  status: FleetBusStatus;
  model: string;
  manufacturer: string;
  capacity: number;
  year: number;
  mileageKm: number;
  totalTrips: number;
  driverName: string;
  depotName: string;
  lastUpdated: string;
  liveSpeedKmh: number | null;
  liveLoad: number | null;
  liveBunchingStatus: string | null;
  liveNextStopName: string | null;
}

interface BusHistoryRow {
  id: number;
  busId: string;
  previousRouteId: string | null;
  routeId: string | null;
  previousStatus: string | null;
  status: string;
  eventType: string;
  details: string;
  startedAt: string;
  endedAt: string | null;
}

const STATUS_META: Record<
  FleetBusStatus,
  { label: string; badgeClass: string; dotClass: string }
> = {
  IN_SERVICE: {
    label: 'In Service',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    dotClass: 'bg-emerald-500',
  },
  MAINTENANCE: {
    label: 'Maintenance',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
    dotClass: 'bg-amber-500',
  },
  OUT_OF_SERVICE: {
    label: 'Out of Service',
    badgeClass: 'bg-red-50 text-red-700 border-red-200',
    dotClass: 'bg-red-500',
  },
  DEPOT_RESERVE: {
    label: 'Depot Reserve',
    badgeClass: 'bg-slate-100 text-slate-700 border-slate-200',
    dotClass: 'bg-slate-400',
  },
};

export const FleetPage: React.FC = () => {
  const navigate = useNavigate();
  const { permissions, profile } = useAuth();
  const { snapshot, refreshSnapshot, pushNotice } = useTransit();
  const { setSelectedBusId, setSelectedRouteId } = useWorkspaceStore();

  const routes: TransitRoute[] = snapshot?.routes ?? [];
  const [buses, setBuses] = useState<FleetBusRow[]>([]);
  const [depots, setDepots] = useState<DepotRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedBusId, setSelectedRowBusId] = useState<string | null>(null);
  const [history, setHistory] = useState<BusHistoryRow[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

  // Snapshot-derived live fields (task 5.3, ui-ux-hardening)
  const snapshotBuses = useMemo(() => snapshot?.buses ?? [], [snapshot]);
  const snapshotBusIds = useMemo(
    () => new Set(snapshotBuses.map((b) => b.busId)),
    [snapshotBuses],
  );

  // Ref so fetchBusesAndDepots can apply live enrichment immediately
  // without adding snapshotBuses to its useCallback deps.
  const snapshotBusesRef = useRef(snapshotBuses);
  useEffect(() => { snapshotBusesRef.current = snapshotBuses; }, [snapshotBuses]);

  const [orchestratorOffline, setOrchestratorOffline] = useState(false);

  const [filterStatus, setFilterStatus] = useState<'ALL' | FleetBusStatus>('ALL');
  const [filterRoute, setFilterRoute] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const [assignRouteId, setAssignRouteId] = useState<string>('');
  const [assignStatus, setAssignStatus] = useState<FleetBusStatus>('IN_SERVICE');
  const [assignReason, setAssignReason] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Commission New Bus modal state
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [newFleetCode, setNewFleetCode] = useState('');
  const [newPlate, setNewPlate] = useState('');
  const [newDepotId, setNewDepotId] = useState('DEPOT_BERNOUSSI');
  const [newRouteId, setNewRouteId] = useState('');
  const [newStatus, setNewStatus] = useState<FleetBusStatus>('IN_SERVICE');
  const [newModel, setNewModel] = useState('Citaro G Hybrid');
  const [newManufacturer, setNewManufacturer] = useState('Mercedes-Benz');
  const [newCapacity, setNewCapacity] = useState(110);
  const [newDriver, setNewDriver] = useState('Y. El Mansouri');
  const [creating, setCreating] = useState(false);

  const routeById = useMemo(() => new Map<string, TransitRoute>(routes.map((r) => [r.routeId, r])), [routes]);

  const fetchBusesAndDepots = useCallback(async () => {
    setLoading(true);
    try {
      const [busesRes, depotsRes] = await Promise.all([
        authFetch('/api/v1/fleet/buses'),
        authFetch('/api/v1/depots'),
      ]);
      if (busesRes.ok) {
        const data = (await busesRes.json()) as FleetBusRow[];
        if (isDegradedResponse(data)) {
          setOrchestratorOffline(true);
          return;
        }
        setOrchestratorOffline(false);
        // Merge live fields immediately using the current snapshot so the
        // roster never renders with undefined live fields between the API
        // response and the next snapshot-driven enrichment tick.
        const merged = mergeFleetLiveFields(data, snapshotBusesRef.current);
        setBuses(merged);
        setSelectedRowBusId((prev) => prev ?? (merged[0]?.busId ?? null));
      }
      if (depotsRes.ok) {
        const dList = (await depotsRes.json()) as DepotRow[];
        setDepots(dList);
        if (dList[0]) setNewDepotId((prev) => prev || dList[0].depotId);
      } else {
        pushNotice('error', 'Could not load depot list from the server.', 'system');
      }
    } catch (err) {
      pushNotice(
        'error',
        err instanceof Error ? err.message : 'Failed to load fleet and depot data.',
        'system',
      );
    } finally {
      setLoading(false);
    }
  }, [pushNotice]);

  const fetchBusHistory = useCallback(async (busId: string) => {
    setLoadingHistory(true);
    setHistoryError(null);
    try {
      const res = await authFetch(`/api/v1/fleet/history/${encodeURIComponent(busId)}`);
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        if (isDegradedResponse(body)) {
          setHistoryError('Orchestrator offline — history unavailable.');
        } else {
          setHistoryError('Could not load history.');
        }
        setHistory([]);
        return;
      }
      setHistory((await res.json()) as BusHistoryRow[]);
    } catch {
      setHistory([]);
      setHistoryError('Could not load history.');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void fetchBusesAndDepots();
  }, [fetchBusesAndDepots]);

  // Re-apply live enrichment whenever the snapshot updates without re-fetching from the API.
  useEffect(() => {
    if (snapshotBuses.length === 0) return;
    setBuses((prev) => mergeFleetLiveFields(prev, snapshotBuses));
  }, [snapshotBuses]);

  const selectedBus = useMemo(
    () => buses.find((b) => b.busId === selectedBusId) ?? null,
    [buses, selectedBusId]
  );

  useEffect(() => {
    if (!selectedBus) return;
    setAssignRouteId(selectedBus.routeId || routes[0]?.routeId || '');
    setAssignStatus(selectedBus.status);
    setAssignReason('');
    setFeedback(null);
    void fetchBusHistory(selectedBus.busId);
  }, [selectedBus?.busId, routes, fetchBusHistory]);

  const counts = useMemo(() => {
    let inService = 0;
    let maintenance = 0;
    let outOfService = 0;
    let reserve = 0;
    for (const b of buses) {
      if (b.status === 'IN_SERVICE') inService++;
      else if (b.status === 'MAINTENANCE') maintenance++;
      else if (b.status === 'OUT_OF_SERVICE') outOfService++;
      else reserve++;
    }
    return { total: buses.length, inService, maintenance, outOfService, reserve };
  }, [buses]);

  const filteredBuses = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return buses.filter((b) => {
      if (filterStatus !== 'ALL' && b.status !== filterStatus) return false;
      if (filterRoute !== 'ALL' && b.routeId !== filterRoute) return false;
      if (q) {
        const haystack =
          `${b.fleetCode} ${b.busId} ${b.plateNumber} ${b.model} ${b.manufacturer} ${b.driverName} ${b.depotName} ${b.routeId ?? ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [buses, filterStatus, filterRoute, searchQuery]);

  const handleApplyAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBus) return;
    if (!permissions.canManageFleet) {
      setFeedback({
        type: 'err',
        text: profile
          ? `Role ${profile.role} cannot modify fleet assignments.`
          : 'Sign in with Google to reassign fleet vehicles.',
      });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await authFetch('/api/v1/fleet/assign', {
        method: 'POST',
        body: JSON.stringify({
          busId: selectedBus.busId,
          routeId: assignRouteId || null,
          status: assignStatus,
          reason: assignReason.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setFeedback({ type: 'err', text: 'Orchestrator offline — assignment requires the full backend stack.' });
        return;
      }
      if (!res.ok) {
        throw new Error(data.error || 'Failed to update bus assignment.');
      }
      await Promise.all([
        fetchBusesAndDepots(),
        fetchBusHistory(selectedBus.busId),
        refreshSnapshot(),
      ]);
      setAssignReason('');
      setFeedback({
        type: 'ok',
        text: `Updated ${selectedBus.fleetCode} to ${STATUS_META[assignStatus].label}${
          assignRouteId ? ` on line ${assignRouteId}` : ''
        } (PostgreSQL & SUMO synced).`,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Assignment failed.';
      setFeedback({ type: 'err', text: message });
      pushNotice('error', message, 'system');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCommissionBus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!permissions.canManageFleet) {
      pushNotice('warning', 'Sign in with an authorized account to commission new buses.');
      return;
    }
    setCreating(true);
    try {
      const res = await authFetch('/api/v1/fleet/buses', {
        method: 'POST',
        body: JSON.stringify({
          fleetCode: newFleetCode.trim(),
          plateNumber: newPlate.trim(),
          depotId: newDepotId,
          routeId: newRouteId || routes[0]?.routeId || null,
          status: newStatus,
          model: newModel,
          manufacturer: newManufacturer,
          capacity: newCapacity,
          driverName: newDriver,
        }),
      });
      const data = await res.json();
      if (isDegradedResponse(data)) {
        setAddModalOpen(false);
        pushNotice('error', 'Orchestrator offline — commissioning requires the full backend stack.', 'system');
        return;
      }
      if (!res.ok) throw new Error(data.error || 'Failed to commission vehicle.');
      setAddModalOpen(false);
      setNewFleetCode('');
      setNewPlate('');
      // Prepend the returned bus row immediately so it appears in the roster
      // before the snapshot confirms its live sync (Req 4.3).
      const newBusRow = mergeFleetLiveFields([data.bus as FleetBusRow], snapshotBuses)[0];
      setBuses((prev) => [newBusRow, ...prev]);
      setSelectedRowBusId(data.bus.busId);
      await refreshSnapshot();
      pushNotice(
        'info',
        `Commissioned ${data.bus.fleetCode} into PostgreSQL${
          data.bus.status === 'IN_SERVICE' ? ' and spawned in live SUMO.' : '.'
        }`
      );
    } catch (err) {
      pushNotice('error', err instanceof Error ? err.message : 'Failed to commission bus.', 'system');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto max-w-7xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              Casabus Fleet Management &amp; Dispatch Roster
            </h1>
            <p className="text-xs text-slate-500">
              Commission new vehicles, manage depot reserves &amp; workshops, and sync active line changes directly into Eclipse SUMO
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                if (!permissions.canManageFleet) {
                  pushNotice('warning', 'Sign in with Google to commission a new bus.');
                  return;
                }
                setNewRouteId(routes[0]?.routeId ?? '');
                setAddModalOpen(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              Commission New Bus
            </button>
            <button
              type="button"
              onClick={() => void fetchBusesAndDepots()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh Fleet
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Total Fleet</span>
              <Bus className="h-4 w-4 text-blue-600" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-900">
              {counts.total}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">PostgreSQL registry</div>
          </div>

          <div className="rounded-xl border border-emerald-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-emerald-700">
              <span>In Operation</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-emerald-700">
              {counts.inService}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Active in SUMO</div>
          </div>

          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-amber-800">
              <span>Maintenance</span>
              <Wrench className="h-4 w-4 text-amber-600" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-amber-700">
              {counts.maintenance}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Workshop inspection</div>
          </div>

          <div className="rounded-xl border border-red-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-red-700">
              <span>Out of Service</span>
              <AlertTriangle className="h-4 w-4 text-red-600" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-red-700">
              {counts.outOfService}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Unavailable</div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span>Depot Reserve</span>
              <Shield className="h-4 w-4 text-slate-500" />
            </div>
            <div className="mt-1.5 text-2xl font-bold tabular-nums text-slate-800">
              {counts.reserve}
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">Ready for blocks</div>
          </div>
        </div>

        {/* Main Split Layout */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* Left Roster */}
          <div className="lg:col-span-7 flex flex-col rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search code, plate, model, driver, depot..."
                    className="w-full rounded-lg border border-slate-300 bg-white pl-9 pr-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value as 'ALL' | FleetBusStatus)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
                >
                  <option value="ALL">All Statuses ({counts.total})</option>
                  <option value="IN_SERVICE">In Service ({counts.inService})</option>
                  <option value="MAINTENANCE">Maintenance ({counts.maintenance})</option>
                  <option value="OUT_OF_SERVICE">Out of Service ({counts.outOfService})</option>
                  <option value="DEPOT_RESERVE">Depot Reserve ({counts.reserve})</option>
                </select>
                <select
                  value={filterRoute}
                  onChange={(e) => setFilterRoute(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none"
                >
                  <option value="ALL">All Lines</option>
                  {routes.map((r) => (
                    <option key={r.routeId} value={r.routeId}>
                      {r.shortName} · {r.longName}
                    </option>
                  ))}
                </select>
              </div>
              <div className="text-[11px] text-slate-500">
                Showing <strong className="text-slate-800 tabular-nums">{filteredBuses.length}</strong> of{' '}
                <span className="tabular-nums">{buses.length}</span> vehicles
              </div>
            </div>

            <div className="max-h-[620px] overflow-y-auto">
              {orchestratorOffline && (
                <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
                    <span className="text-xs text-amber-800 font-medium">
                      Orchestrator offline — fleet data requires the Spring Boot backend.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void fetchBusesAndDepots()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-50 cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Retry
                  </button>
                </div>
              )}
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 z-10 border-b border-slate-200 bg-white text-[11px] text-slate-500">
                  <tr>
                    <th className="px-4 py-2.5 font-semibold">Unit</th>
                    <th className="px-3 py-2.5 font-semibold">Line</th>
                    <th className="px-3 py-2.5 font-semibold">Status</th>
                    <th className="px-3 py-2.5 font-semibold">Depot / Driver</th>
                    <th className="px-4 py-2.5 font-semibold text-right">Telemetry / Odo</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredBuses.map((bus) => {
                    const isSelected = bus.busId === selectedBusId;
                    const meta = STATUS_META[bus.status] ?? STATUS_META.DEPOT_RESERVE;
                    const routeInfo = bus.routeId ? routeById.get(bus.routeId) : undefined;

                    return (
                      <tr
                        key={bus.busId}
                        onClick={() => setSelectedRowBusId(bus.busId)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-blue-50/90' : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <span className={`h-2 w-2 rounded-full shrink-0 ${meta.dotClass}`} />
                            <div>
                              <div className="font-bold text-slate-900 font-mono">
                                {bus.fleetCode}
                              </div>
                              <div className="text-[11px] text-slate-500">
                                {bus.manufacturer} {bus.model}
                              </div>
                              {isPendingLiveSync(bus.busId, snapshotBusIds) && bus.status === 'IN_SERVICE' && (
                                <span className="mt-0.5 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold bg-amber-100 text-amber-800 border border-amber-200">
                                  Pending SUMO sync
                                </span>
                              )}
                            </div>
                          </div>
                        </td>
                        <td className="px-3 py-3">
                          {routeInfo ? (
                            <span
                              className="inline-flex items-center rounded px-2 py-0.5 text-[11px] font-bold text-white"
                              style={{ backgroundColor: routeInfo.color }}
                            >
                              {routeInfo.shortName}
                            </span>
                          ) : (
                            <span className="text-[11px] font-mono text-slate-500">
                              {bus.routeId || '—'}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <span
                            className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}
                          >
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-3 py-3">
                          <div className="text-xs font-medium text-slate-800">{bus.driverName}</div>
                          <div className="text-[11px] text-slate-500">{bus.depotName}</div>
                        </td>
                        <td className="px-4 py-3 text-right">
                          {bus.status === 'IN_SERVICE' && bus.liveSpeedKmh != null ? (
                            <div>
                              <div className="font-mono tabular-nums font-semibold text-slate-900">
                                {bus.liveSpeedKmh.toFixed(0)} km/h
                              </div>
                              <div className="text-[11px] tabular-nums text-slate-500">
                                {bus.liveLoad ?? 0}/{bus.capacity} pax
                              </div>
                            </div>
                          ) : (
                            <div>
                              <div className="font-mono tabular-nums font-medium text-slate-700">
                                {Math.round(bus.mileageKm ?? 0).toLocaleString()} km
                              </div>
                              <div className="text-[11px] tabular-nums text-slate-400">
                                {bus.totalTrips} trips
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {filteredBuses.length === 0 && (
                    <tr>
                      <td colSpan={5} className="px-4 py-10 text-center text-xs text-slate-500">
                        {loading
                          ? 'Loading fleet roster from Cloud SQL PostgreSQL...'
                          : 'No vehicles match your filters.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Right Details & History */}
          <div className="lg:col-span-5 space-y-5">
            {selectedBus ? (
              <>
                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-base font-bold text-slate-900">
                          {selectedBus.fleetCode}
                        </span>
                        <span
                          className={`inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            STATUS_META[selectedBus.status].badgeClass
                          }`}
                        >
                          {STATUS_META[selectedBus.status].label}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-600">
                        {selectedBus.manufacturer} {selectedBus.model} ({selectedBus.year}) · Plate{' '}
                        <span className="font-mono font-medium text-slate-800">
                          {selectedBus.plateNumber}
                        </span>
                      </p>
                    </div>
                    {selectedBus.status === 'IN_SERVICE' && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBusId(selectedBus.busId);
                          if (selectedBus.routeId) setSelectedRouteId(selectedBus.routeId);
                          navigate('/live');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors shrink-0 cursor-pointer"
                      >
                        <MapPin className="h-3.5 w-3.5" />
                        Locate on Map
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      <div className="text-[11px] text-slate-500">Assigned Driver</div>
                      <div className="mt-0.5 font-semibold text-slate-900">
                        {selectedBus.driverName}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      <div className="text-[11px] text-slate-500">Home Depot</div>
                      <div className="mt-0.5 font-semibold text-slate-900">
                        {selectedBus.depotName}
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      <div className="text-[11px] text-slate-500">Odometer &amp; Trips</div>
                      <div className="mt-0.5 font-mono font-semibold text-slate-900 tabular-nums">
                        {Math.round(selectedBus.mileageKm ?? 0).toLocaleString()} km ·{' '}
                        {selectedBus.totalTrips} runs
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                      <div className="text-[11px] text-slate-500">Live Telemetry</div>
                      <div className="mt-0.5 font-semibold text-slate-900 tabular-nums">
                        {selectedBus.status === 'IN_SERVICE' && selectedBus.liveSpeedKmh != null
                          ? `${selectedBus.liveSpeedKmh.toFixed(0)} km/h · ${
                              selectedBus.liveLoad ?? 0
                            }/${selectedBus.capacity} pax`
                          : 'Offline / In Depot'}
                      </div>
                    </div>
                  </div>
                </div>

                <form
                  onSubmit={handleApplyAssignment}
                  className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5"
                >
                  <div className="flex items-center gap-2">
                    <Layers className="h-4 w-4 text-blue-600" />
                    <h2 className="text-sm font-semibold text-slate-900">
                      Line Assignment &amp; Operational Status
                    </h2>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        Assigned Corridor Line
                      </label>
                      <select
                        value={assignRouteId}
                        onChange={(e) => setAssignRouteId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                      >
                        {(snapshot?.routes ?? []).map((r) => (
                          <option key={r.routeId} value={r.routeId}>
                            {r.shortName} — {r.longName}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block text-[11px] font-medium text-slate-600">
                        Operational Status
                      </label>
                      <select
                        value={assignStatus}
                        onChange={(e) => setAssignStatus(e.target.value as FleetBusStatus)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                      >
                        <option value="IN_SERVICE">In Service (Active in SUMO)</option>
                        <option value="DEPOT_RESERVE">Depot Reserve (Standby)</option>
                        <option value="MAINTENANCE">Maintenance Workshop</option>
                        <option value="OUT_OF_SERVICE">Out of Service</option>
                      </select>
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-slate-600">
                      Dispatch / Maintenance Note (Optional)
                    </label>
                    <input
                      type="text"
                      value={assignReason}
                      onChange={(e) => setAssignReason(e.target.value)}
                      placeholder="e.g., Peak headway reinforcement or brake inspection..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder-slate-400 focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  {feedback && (
                    <div
                      className={`rounded-lg border px-3 py-2 text-xs ${
                        feedback.type === 'ok'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-red-200 bg-red-50 text-red-800'
                      }`}
                    >
                      {feedback.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={submitting}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {submitting ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <>
                        <span>Save Assignment &amp; Sync Live SUMO</span>
                        <ArrowRight className="h-3.5 w-3.5" />
                      </>
                    )}
                  </button>
                </form>

                <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <History className="h-4 w-4 text-blue-600" />
                      <h2 className="text-sm font-semibold text-slate-900">
                        Line &amp; Operational History ({history.length})
                      </h2>
                    </div>
                    {loadingHistory && (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin text-slate-400" />
                    )}
                  </div>

                  <div className="max-h-64 space-y-2.5 overflow-y-auto pr-1">
                    {historyError && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                        {historyError}
                      </div>
                    )}
                    {history.map((item) => {
                      const assignedRoute = item.routeId ? routeById.get(item.routeId) : undefined;
                      return (
                        <div
                          key={item.id}
                          className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-blue-700">
                                {item.eventType.replace(/_/g, ' ')}
                              </span>
                              {item.routeId && (
                                <span
                                  className="rounded px-1.5 py-0.5 text-[10px] font-bold text-white"
                                  style={{ backgroundColor: assignedRoute?.color ?? '#334155' }}
                                >
                                  {assignedRoute?.shortName ?? item.routeId}
                                </span>
                              )}
                            </div>
                            <span className="inline-flex items-center gap-1 text-[11px] text-slate-500 tabular-nums">
                              <Clock className="h-3 w-3" />
                              {new Date(item.startedAt).toLocaleDateString()}
                            </span>
                          </div>
                          <p className="text-slate-700">{item.details}</p>
                          <div className="flex items-center justify-between text-[10px] text-slate-400">
                            <span>
                              {item.previousRouteId
                                ? `${item.previousRouteId} → ${item.routeId ?? 'Depot'}`
                                : `Assigned: ${item.routeId ?? 'Depot'}`}
                            </span>
                            <span>
                              {item.endedAt
                                ? `Ended ${new Date(item.endedAt).toLocaleTimeString()}`
                                : 'Current Active Record'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                    {!loadingHistory && history.length === 0 && (
                      <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
                        No assignment history for this bus yet.
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
                Select a bus from the fleet roster to inspect details, reassign lines, and view operating history.
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Commission New Bus Modal */}
      {addModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleCommissionBus}
            className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-5 shadow-xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h2 className="text-sm font-bold text-slate-900">Commission New Fleet Bus</h2>
                <p className="text-[11px] text-slate-500">
                  Adds a physical vehicle to PostgreSQL and spawns it into SUMO if placed In Service.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Fleet Code *
                </label>
                <input
                  required
                  type="text"
                  value={newFleetCode}
                  onChange={(e) => setNewFleetCode(e.target.value)}
                  placeholder="e.g. L05-09"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Plate Number *
                </label>
                <input
                  required
                  type="text"
                  value={newPlate}
                  onChange={(e) => setNewPlate(e.target.value)}
                  placeholder="e.g. 92140-B-6"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Home Depot *
                </label>
                {depots.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-200 px-3 py-2 text-xs text-slate-500">
                    No depots configured. Casablanca depots seed automatically on startup.
                  </p>
                ) : (
                  <select
                    value={newDepotId}
                    onChange={(e) => setNewDepotId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                  >
                    {depots.map((d) => (
                      <option key={d.depotId} value={d.depotId}>
                        {d.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Initial Status
                </label>
                <select
                  value={newStatus}
                  onChange={(e) => setNewStatus(e.target.value as FleetBusStatus)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  <option value="IN_SERVICE">In Service (Spawn in SUMO)</option>
                  <option value="DEPOT_RESERVE">Depot Reserve</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Assigned Line
                </label>
                <select
                  value={newRouteId}
                  onChange={(e) => setNewRouteId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                >
                  {routes.map((r) => (
                    <option key={r.routeId} value={r.routeId}>
                      {r.shortName} · {r.longName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Passenger Capacity
                </label>
                <input
                  type="number"
                  min={40}
                  max={160}
                  value={newCapacity}
                  onChange={(e) => setNewCapacity(Number(e.target.value))}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Manufacturer &amp; Model
                </label>
                <input
                  type="text"
                  value={`${newManufacturer} ${newModel}`}
                  onChange={(e) => {
                    const parts = e.target.value.split(' ');
                    setNewManufacturer(parts[0] || 'Mercedes-Benz');
                    setNewModel(parts.slice(1).join(' ') || 'Citaro G');
                  }}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] font-medium text-slate-600">
                  Lead Driver
                </label>
                <input
                  type="text"
                  value={newDriver}
                  onChange={(e) => setNewDriver(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setAddModalOpen(false)}
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer disabled:opacity-50"
              >
                {creating ? 'Commissioning...' : 'Commission & Save'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
