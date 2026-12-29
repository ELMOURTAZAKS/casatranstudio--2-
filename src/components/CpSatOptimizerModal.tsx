import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Play,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { TransitRoute } from '../shared/types';
import { authFetch } from '../lib/firebase';
import { formatSec } from './BusInspectorDrawer';
import { isDegradedResponse } from '../lib/degradedResponse';

export type ApplyResult =
  | { applied: true }
  | { applied: false; reason: 'not_authorized' | 'degraded' | 'error'; message?: string };

// Real Spring API response shape (snake_case)
interface SpringDecision {
  bus_id: string;
  fleet_code: string;
  route_id: string;
  direction: 'OUTBOUND' | 'INBOUND';
  target_stop_name: string;
  recommended_hold_sec: number;
  expected_post_hold_headway_sec: number;
  reason: string;
  applied: boolean;
}

interface SpringOptimizeResponse {
  status: string;
  solver: string;
  solver_time_ms: number;
  corridors_solved: number;
  corridor_id?: string;
  decisions: SpringDecision[];
  mode: string;
  applied: boolean;
  appliedCount: number;
  error?: string;
  message?: string;
}

interface CpSatOptimizerModalProps {
  routes: TransitRoute[];
  /** Live simulator buses — included in every solve request so Spring's
   * DispatchController can derive corridor context without relying on its own
   * potentially-stale snapshot cache. */
  liveBuses?: Array<{
    busId: string;
    fleetCode?: string;
    routeId: string;
    direction: string;
    scheduledHeadwaySec?: number;
    forwardHeadwaySec?: number;
    passengerLoad?: number;
    nextStopName?: string;
    nextStopId?: string;
    /** ML-predicted ETA to next stop in seconds (from predictions.nextStopEtaSec) */
    estimatedArrivalSec?: number;
    /** Scheduled ETA to next stop in seconds (from predictions.nextStopScheduledEtaSec) */
    scheduledArrivalSec?: number;
  }>;
  selectedRouteId: string | 'ALL';
  maxHoldSec: number;
  onClose: () => void;
  onApplyInSumo: (routeId: string | 'ALL', maxHoldSec: number) => Promise<ApplyResult>;
  onSelectBusOnMap: (busId: string) => void;
}

// All directions we'll request when solving a specific route
const DIRECTIONS = ['OUTBOUND', 'INBOUND'] as const;

export const CpSatOptimizerModal: React.FC<CpSatOptimizerModalProps> = ({
  routes,
  liveBuses = [],
  selectedRouteId,
  maxHoldSec,
  onClose,
  onApplyInSumo,
  onSelectBusOnMap,
}) => {
  const [scopeRouteId, setScopeRouteId] = useState<string | 'ALL'>(selectedRouteId);
  const [holdCapSec, setHoldCapSec] = useState<number>(maxHoldSec || 90);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [results, setResults] = useState<SpringOptimizeResponse[]>([]);
  const [degradedMode, setDegradedMode] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const debounceRef = useRef<number | null>(null);

  // Stable key: only re-create runPreviewSolve when the route IDs actually change,
  // not every time the parent re-renders with a new routes array reference.
  const routeIdsKey = routes.map((r) => r.routeId).join(',');
  const runPreviewSolve = useCallback(async (routeScope: string | 'ALL', capSec: number) => {
    setDegradedMode(false);
    setLoading(true);
    setError(null);
    setResults([]);

    let detectedDegraded = false;
    try {
      if (routeScope === 'ALL') {
        // Solve all routes in parallel, one request per route+direction
        // Skip direction/route combos with no live buses to avoid 400s
        const solvePromises = routes.flatMap((r) =>
          DIRECTIONS.map((dir) => {
            const busesForCorr = liveBuses
              .filter((b) => b.routeId === r.routeId && b.direction === dir)
              .map((b) => ({
                bus_id:                b.busId,
                fleet_code:            b.fleetCode ?? '',
                route_id:              b.routeId,
                direction:             b.direction,
                scheduled_headway_sec: b.scheduledHeadwaySec ?? 300,
                current_headway_sec:   b.forwardHeadwaySec ?? 300,
                estimated_arrival_sec: b.estimatedArrivalSec ?? 0,
                scheduled_arrival_sec: b.scheduledArrivalSec ?? 0,
                passenger_load:        b.passengerLoad ?? 0,
                waiting_passengers: 0,
                next_stop_id:   b.nextStopId ?? '',
                next_stop_name: b.nextStopName ?? '',
              }));
            // No buses in this direction right now — skip to avoid 400
            if (busesForCorr.length === 0) return Promise.resolve(null);
            return authFetch('/api/v1/dispatch/optimize', {
              method: 'POST',
              body: JSON.stringify({
                routeId: r.routeId,
                direction: dir,
                maxHoldSec: capSec,
                apply: false,
                buses: busesForCorr,
              }),
            })
              .then(async (res) => {
                const body = await res.json();
                if (isDegradedResponse(body)) {
                  detectedDegraded = true;
                  setDegradedMode(true);
                  return null;
                }
                return body as SpringOptimizeResponse;
              })
              .catch(() => null);
          })
        );
        const BATCH_SIZE = 5;
        const BATCH_DELAY_MS = 50;
        const batchedResults: Array<SpringOptimizeResponse | null> = [];
        for (let i = 0; i < solvePromises.length; i += BATCH_SIZE) {
          const batch = solvePromises.slice(i, i + BATCH_SIZE);
          const results = await Promise.all(batch);
          batchedResults.push(...results);
          if (i + BATCH_SIZE < solvePromises.length) {
            await new Promise<void>((r) => window.setTimeout(r, BATCH_DELAY_MS));
          }
        }
        const all = batchedResults;
        const valid = all.filter(
          (r): r is SpringOptimizeResponse =>
            r !== null && !('error' in r && r.error) && Array.isArray(r.decisions)
        );
        setResults(valid);
      } else {
        // Solve both directions for the selected route
        const dirResults = await Promise.all(
          DIRECTIONS.map((dir) => {
            const busesForCorr = liveBuses
              .filter((b) => b.routeId === routeScope && b.direction === dir)
              .map((b) => ({
                bus_id:                b.busId,
                fleet_code:            b.fleetCode ?? '',
                route_id:              b.routeId,
                direction:             b.direction,
                scheduled_headway_sec: b.scheduledHeadwaySec ?? 300,
                current_headway_sec:   b.forwardHeadwaySec ?? 300,
                estimated_arrival_sec: b.estimatedArrivalSec ?? 0,
                scheduled_arrival_sec: b.scheduledArrivalSec ?? 0,
                passenger_load:        b.passengerLoad ?? 0,
                waiting_passengers: 0,
                next_stop_id:   b.nextStopId ?? '',
                next_stop_name: b.nextStopName ?? '',
              }));
            // Skip directions that have no live buses — they would return 400
            if (busesForCorr.length === 0) return Promise.resolve(null);
            return authFetch('/api/v1/dispatch/optimize', {
              method: 'POST',
              body: JSON.stringify({
                routeId: routeScope,
                direction: dir,
                maxHoldSec: capSec,
                apply: false,
                buses: busesForCorr,
              }),
            })
              .then(async (res) => {
                const body = await res.json();
                if (isDegradedResponse(body)) {
                  detectedDegraded = true;
                  setDegradedMode(true);
                  return null;
                }
                return body as SpringOptimizeResponse;
              })
              .catch(() => null);
          })
        );
        const valid = dirResults.filter(
          (r): r is SpringOptimizeResponse =>
            r !== null && !('error' in r && r.error) && Array.isArray(r.decisions)
        );
        if (valid.length === 0 && !detectedDegraded) {
          setError('Solver returned no results. The corridor may have no active buses.');
        }
        setResults(valid);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run CP-SAT optimizer.');
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeIdsKey, liveBuses.length]);

  const triggerSolve = useCallback(
    (routeScope: string | 'ALL', capSec: number, immediate = false) => {
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
      if (immediate) {
        void runPreviewSolve(routeScope, capSec);
        return;
      }
      debounceRef.current = window.setTimeout(() => {
        void runPreviewSolve(routeScope, capSec);
      }, 300);
    },
    [runPreviewSolve]
  );

  useEffect(() => {
    triggerSolve(scopeRouteId, holdCapSec);
  }, [triggerSolve, scopeRouteId, holdCapSec]);

  const handleApply = async () => {
    if (applying) return;
    setApplying(true);
    setApplyError(null);
    try {
      const result = await onApplyInSumo(scopeRouteId, holdCapSec);
      if (result.applied) {
        // Success: close the modal immediately so the user sees the live map
        // with holds applied. Do NOT re-solve first — that would flash the
        // spinner and potentially trigger a degraded-mode card right before close.
        onClose();
        return;
      }
      // Show contextual error — do NOT close the modal
      if (result.reason === 'degraded') {
        // Don't wipe the solve results — keep them visible so the user can
        // see what would be applied once the Orchestrator is running.
        // Show an inline error instead of replacing the entire body.
        setApplyError(
          'Orchestrator offline — connect the Spring Boot backend to apply holds. ' +
          'The holds shown above are the recommended solution when you go live.'
        );
      } else if (result.reason === 'not_authorized') {
        setApplyError('Sign in as Dispatcher or Admin to apply holds in Eclipse SUMO.');
      } else {
        setApplyError(result.message ?? 'Failed to apply holds. Check the Orchestrator logs.');
      }
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : 'Unexpected error applying holds.');
    } finally {
      setApplying(false);
    }
  };

  // Aggregate stats across all solved corridors
  // Guard against responses where decisions is undefined (error responses that slipped through)
  const allDecisions = results.flatMap((r) => r.decisions ?? []);
  const holdsRecommended = allDecisions.filter((d) => d.recommended_hold_sec >= 10).length;
  const corridorsSolved = results.length;
  const totalHoldSec = allDecisions.reduce((s, d) => s + (d.recommended_hold_sec ?? 0), 0);
  const solveTimeMs = results.reduce((s, r) => s + (r.solver_time_ms ?? 0), 0);

  // Find route color for display
  const routeColorMap = Object.fromEntries(routes.map((r) => [r.routeId, r.color]));
  const routeShortMap = Object.fromEntries(routes.map((r) => [r.routeId, r.shortName]));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">

        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">CP-SAT Bus Holding Optimizer</h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Solves coupled hold times per line &amp; direction to stop bunching without delaying already-late buses.
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-6 py-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 font-medium text-slate-700">
              Scope:
              <select value={scopeRouteId} onChange={(e) => setScopeRouteId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900">
                <option value="ALL">All 20 Casablanca Lines</option>
                {routes.map((r) => (
                  <option key={r.routeId} value={r.routeId}>
                    {r.shortName} · {r.longName}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-2 font-medium text-slate-700">
              Max Hold:
              <select value={holdCapSec} onChange={(e) => setHoldCapSec(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900">
                {[45, 60, 75, 90].map((v) => (
                  <option key={v} value={v}>Up to {v}s</option>
                ))}
              </select>
            </label>
          </div>
          <button type="button" disabled={loading} onClick={() => triggerSolve(scopeRouteId, holdCapSec, true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Re-Solve
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
              {error}
            </div>
          )}

          {degradedMode && !loading && results.length === 0 && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 space-y-3">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0" />
                <span className="text-sm font-bold text-amber-900">Orchestrator Offline</span>
              </div>
              <p className="text-xs text-amber-800 leading-relaxed">
                CP-SAT optimization requires the Spring Boot Orchestrator.
                This is Preview Runtime only — connect the Orchestrator for live solve results.
              </p>
              <button
                type="button"
                onClick={() => triggerSolve(scopeRouteId, holdCapSec, true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-50 cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Re-Solve
              </button>
            </div>
          )}

          {loading && results.length === 0 ? (
            <div className="flex items-center justify-center py-12 text-xs font-medium text-slate-600">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin text-blue-600" />
              Solving discrete holding constraints across active directional corridors…
            </div>
          ) : results.length > 0 ? (
            <>
              {/* Summary cards */}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Buses to Hold</div>
                  <div className="mt-1 font-mono tabular-nums text-lg font-bold text-amber-700">
                    {holdsRecommended}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    Total added: {formatSec(totalHoldSec)}
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Corridors Solved</div>
                  <div className="mt-1 font-mono tabular-nums text-lg font-bold text-blue-700">
                    {corridorsSolved}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    {allDecisions.length} buses analyzed
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Solver</div>
                  <div className="mt-1 flex items-center gap-1 text-sm font-bold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    OR-Tools
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                    {solveTimeMs.toFixed(0)} ms total
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Status</div>
                  <div className="mt-1 text-sm font-bold text-emerald-700">
                    {holdsRecommended > 0 ? 'Action Required' : 'No Action Needed'}
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    {results.filter((r) => r.status === 'OPTIMIZED').length} optimal
                  </div>
                </div>
              </div>

              {/* Decisions table */}
              {holdsRecommended === 0 ? (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center text-xs font-medium text-emerald-800">
                  All buses in the selected scope have healthy spacing — no holds required.
                </div>
              ) : (
                <div>
                  <div className="mb-2 text-xs font-semibold text-slate-900">
                    Recommended Holds ({holdsRecommended} buses)
                  </div>
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                        <tr>
                          <th className="px-3 py-2 font-medium">Bus</th>
                          <th className="px-3 py-2 font-medium">Dir</th>
                          <th className="px-3 py-2 font-medium">Hold At</th>
                          <th className="px-3 py-2 font-medium text-right">Gap After</th>
                          <th className="px-3 py-2 font-medium text-right">Hold</th>
                          <th className="px-3 py-2 font-medium">Reason</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {allDecisions
                          .filter((d) => d.recommended_hold_sec >= 10)
                          .sort((a, b) => b.recommended_hold_sec - a.recommended_hold_sec)
                          .map((dec) => (
                            <tr key={`${dec.bus_id}-${dec.direction}`}
                              onClick={() => { onSelectBusOnMap(dec.bus_id); onClose(); }}
                              className="hover:bg-blue-50/40 cursor-pointer transition-colors">
                              <td className="px-3 py-2.5 whitespace-nowrap">
                                <div className="flex items-center gap-2">
                                  <span
                                    className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white"
                                    style={{ backgroundColor: routeColorMap[dec.route_id] ?? '#94A3B8' }}
                                  >
                                    {routeShortMap[dec.route_id] ?? dec.route_id}
                                  </span>
                                  <span className="font-mono font-semibold text-slate-900">
                                    {dec.fleet_code}
                                  </span>
                                </div>
                              </td>
                              <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600 whitespace-nowrap">
                                {dec.direction === 'INBOUND' ? 'IN ←' : 'OUT →'}
                              </td>
                              <td className="px-3 py-2.5 text-slate-700 max-w-[160px] truncate">
                                {dec.target_stop_name}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap font-semibold text-emerald-700">
                                {formatSec(dec.expected_post_hold_headway_sec)}
                              </td>
                              <td className="px-3 py-2.5 text-right whitespace-nowrap">
                                <span className="inline-flex items-center rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-800">
                                  {dec.recommended_hold_sec}s
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-[11px] text-slate-600 max-w-[220px] truncate">
                                {dec.reason}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : !loading && !error && !degradedMode ? (
            <div className="flex items-center justify-center py-12 text-xs text-slate-400">
              No solver results yet. Click Re-Solve.
            </div>
          ) : null}
        </div>

        {/* Footer */}
        <div className="flex flex-col gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          {applyError && (
            <div className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2">
              <span className="flex-1 text-xs text-red-800">{applyError}</span>
              <button
                type="button"
                onClick={() => setApplyError(null)}
                className="shrink-0 rounded p-0.5 text-red-400 hover:text-red-600 cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
          <div className="flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500">
            Applying holds executes{' '}
            <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[10px]">traci.vehicle.setStop</code>{' '}
            inside Eclipse SUMO immediately.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer">
              Close
            </button>
            <button type="button"
              disabled={loading || applying || holdsRecommended === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer">
              {applying ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Applying…
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <Play className="h-3 w-3" />
                  Apply {holdsRecommended} Optimal Holds
                </>
              )}
            </button>
          </div>
          </div>
        </div>
      </div>
    </div>
  );
};
