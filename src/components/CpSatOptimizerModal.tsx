import React, { useCallback, useEffect, useState } from 'react';
import {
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

interface CpSatBusDecision {
  busId: string;
  fleetCode: string;
  routeId: string;
  routeShortName: string;
  routeColor: string;
  direction: 'OUTBOUND' | 'INBOUND';
  nextStopName: string;
  bunchingStatus: 'NOMINAL' | 'CONVERGING' | 'BUNCHED';
  passengerLoad: number;
  currentForwardHeadwaySec: number;
  projectedForwardHeadwaySec: number;
  scheduledHeadwaySec: number;
  currentSpacingMeters: number;
  projectedSpacingMeters: number;
  recommendedHoldSec: number;
  reason: string;
}

interface CpSatOptimizationResponse {
  status: 'OPTIMAL' | 'NO_ACTION_NEEDED';
  solver: string;
  solveTimeMs: number;
  applied: boolean;
  appliedCount?: number;
  corridorsSolved: number;
  holdsRecommendedCount: number;
  totalHoldAddedSec: number;
  before: {
    bunchedCount: number;
    convergingCount: number;
    headwayCV: number;
  };
  afterProjected: {
    bunchedCount: number;
    convergingCount: number;
    headwayCV: number;
  };
  decisions: CpSatBusDecision[];
}

interface CpSatOptimizerModalProps {
  routes: TransitRoute[];
  selectedRouteId: string | 'ALL';
  maxHoldSec: number;
  onClose: () => void;
  onApplyInSumo: (routeId: string | 'ALL', maxHoldSec: number) => Promise<boolean>;
  onSelectBusOnMap: (busId: string) => void;
}

export const CpSatOptimizerModal: React.FC<CpSatOptimizerModalProps> = ({
  routes,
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
  const [result, setResult] = useState<CpSatOptimizationResponse | null>(null);

  const runPreviewSolve = useCallback(async (routeScope: string | 'ALL', capSec: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch('/api/v1/dispatch/optimize', {
        method: 'POST',
        body: JSON.stringify({
          routeId: routeScope,
          maxHoldSec: capSec,
          apply: false,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as CpSatOptimizationResponse & {
        error?: string;
      };
      if (!res.ok) {
        throw new Error(data.error || `Solver returned HTTP ${res.status}`);
      }
      setResult(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run CP-SAT optimizer.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void runPreviewSolve(scopeRouteId, holdCapSec);
  }, [runPreviewSolve, scopeRouteId, holdCapSec]);

  const handleApply = async () => {
    if (applying) return;
    setApplying(true);
    setError(null);
    try {
      const applied = await onApplyInSumo(scopeRouteId, holdCapSec);
      if (!applied) {
        setError('Sign in with Google as Dispatcher or Admin to apply holds in Eclipse SUMO.');
        return;
      }
      await runPreviewSolve(scopeRouteId, holdCapSec);
      onClose();
    } finally {
      setApplying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/35 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <Cpu className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                CP-SAT Bus Holding Optimizer
              </h2>
              <p className="mt-0.5 text-xs text-slate-600">
                Solves coupled hold times per line &amp; direction (Outbound separate from Inbound) to stop bunching without delaying already-late buses.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 hover:text-slate-800 cursor-pointer"
            aria-label="Close optimizer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-6 py-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <label className="flex items-center gap-2 font-medium text-slate-700">
              Scope:
              <select
                value={scopeRouteId}
                onChange={(e) => setScopeRouteId(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900"
              >
                <option value="ALL">All 20 Casablanca Lines</option>
                {routes.map((r) => (
                  <option key={r.routeId} value={r.routeId}>
                    {r.shortName} · {r.longName}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-2 font-medium text-slate-700">
              Max Hold Limit:
              <select
                value={holdCapSec}
                onChange={(e) => setHoldCapSec(Number(e.target.value))}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-900"
              >
                {[45, 60, 75, 90].map((v) => (
                  <option key={v} value={v}>
                    Up to {v}s
                  </option>
                ))}
              </select>
            </label>
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={() => void runPreviewSolve(scopeRouteId, holdCapSec)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Re-Solve
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs text-red-800">
              {error}
            </div>
          )}

          {loading && !result ? (
            <div className="flex items-center justify-center py-12 text-xs font-medium text-slate-600">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin text-blue-600" />
              Solving discrete holding constraints across active directional corridors…
            </div>
          ) : result ? (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Bunched Buses</div>
                  <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                    <span className="text-lg font-bold text-red-700">{result.before.bunchedCount}</span>
                    <span className="text-xs text-slate-400">→</span>
                    <span className="text-lg font-bold text-emerald-700">
                      {result.afterProjected.bunchedCount}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    Projected immediately after holds
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Gap Unevenness</div>
                  <div className="mt-1 flex items-baseline gap-2 font-mono tabular-nums">
                    <span className="text-lg font-bold text-slate-900">{result.before.headwayCV}%</span>
                    <span className="text-xs text-slate-400">→</span>
                    <span className="text-lg font-bold text-blue-700">
                      {result.afterProjected.headwayCV}%
                    </span>
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    Lower means steadier intervals
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Buses to Hold</div>
                  <div className="mt-1 font-mono tabular-nums text-lg font-bold text-amber-700">
                    {result.holdsRecommendedCount} buses
                  </div>
                  <div className="mt-0.5 text-[10px] text-slate-500">
                    Total hold budget: {formatSec(result.totalHoldAddedSec)}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-white p-3.5">
                  <div className="text-[11px] font-medium text-slate-500">Solver Status</div>
                  <div className="mt-1 flex items-center gap-1.5 text-sm font-bold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4 shrink-0" />
                    {result.status === 'OPTIMAL' ? 'Optimal Found' : 'Balanced'}
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                    {result.corridorsSolved} chains · {result.solveTimeMs} ms
                  </div>
                </div>
              </div>

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-900">
                    Recommended Holding Schedule ({result.decisions.length} buses analyzed)
                  </h3>
                  <span className="font-mono text-[11px] text-slate-500">
                    {result.solver}
                  </span>
                </div>

                {result.decisions.length === 0 ? (
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center text-xs font-medium text-emerald-800">
                    All buses in the selected scope have healthy spacing right now — no holds required.
                  </div>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
                        <tr>
                          <th className="px-3 py-2 font-medium">Bus</th>
                          <th className="px-3 py-2 font-medium">Direction</th>
                          <th className="px-3 py-2 font-medium">Hold At Stop</th>
                          <th className="px-3 py-2 font-medium text-right">Current Gap</th>
                          <th className="px-3 py-2 font-medium text-right">After Hold</th>
                          <th className="px-3 py-2 font-medium text-right">Hold Time</th>
                          <th className="px-3 py-2 font-medium">Why</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {result.decisions.map((dec) => (
                          <tr
                            key={dec.busId}
                            onClick={() => {
                              onSelectBusOnMap(dec.busId);
                              onClose();
                            }}
                            className="hover:bg-blue-50/40 cursor-pointer transition-colors"
                          >
                            <td className="px-3 py-2.5 whitespace-nowrap">
                              <div className="flex items-center gap-2">
                                <span
                                  className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white"
                                  style={{ backgroundColor: dec.routeColor }}
                                >
                                  {dec.routeShortName}
                                </span>
                                <span className="font-mono font-semibold text-slate-900">
                                  {dec.fleetCode}
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-2.5 whitespace-nowrap font-mono text-[11px] text-slate-600">
                              {dec.direction === 'INBOUND' ? 'IN ←' : 'OUT →'}
                            </td>
                            <td className="px-3 py-2.5 text-slate-700 max-w-[160px] truncate">
                              {dec.nextStopName}
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              <span
                                className={
                                  dec.bunchingStatus === 'BUNCHED'
                                    ? 'font-semibold text-red-700'
                                    : dec.bunchingStatus === 'CONVERGING'
                                    ? 'font-semibold text-amber-700'
                                    : 'text-slate-700'
                                }
                              >
                                {formatSec(dec.currentForwardHeadwaySec)}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                {dec.currentSpacingMeters}m
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap">
                              <span className="font-semibold text-emerald-700">
                                {formatSec(dec.projectedForwardHeadwaySec)}
                              </span>
                              <span className="block text-[10px] text-slate-400">
                                {dec.projectedSpacingMeters}m
                              </span>
                            </td>
                            <td className="px-3 py-2.5 text-right whitespace-nowrap">
                              {dec.recommendedHoldSec >= 10 ? (
                                <span className="inline-flex items-center rounded-md bg-amber-50 border border-amber-200 px-2 py-0.5 font-mono text-[11px] font-bold text-amber-800">
                                  {dec.recommendedHoldSec}s
                                </span>
                              ) : (
                                <span className="font-mono text-[11px] text-slate-400">0s</span>
                              )}
                            </td>
                            <td className="px-3 py-2.5 text-[11px] text-slate-600 max-w-[260px]">
                              {dec.reason}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <span className="text-[11px] text-slate-500">
            Applying holds executes <code className="rounded bg-slate-200/70 px-1 py-0.5 text-[10px]">traci.vehicle.setStop</code> inside Eclipse SUMO immediately.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={loading || applying || !result || result.holdsRecommendedCount === 0}
              onClick={() => void handleApply()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50 cursor-pointer"
            >
              {applying ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  Applying to SUMO…
                </>
              ) : (
                <>
                  <ShieldCheck className="h-3.5 w-3.5" />
                  <Play className="h-3 w-3" />
                  Apply {result?.holdsRecommendedCount ?? 0} Optimal Holds
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
