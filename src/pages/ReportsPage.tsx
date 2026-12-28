import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useTransit } from '../context/TransitStreamContext';
import { authFetch } from '../lib/firebase';
import { formatSec } from '../components/BusInspectorDrawer';

interface SimRunRow {
  id: string;
  createdAt: string;
  scenario: string;
  demandRegime: string;
  totalBuses: number;
  bunchedCount: number;
  onTimePct: number;
  headwayCV: number;
}

interface HoldingEventRow {
  id: string;
  policyMode: string;
  holdDurationSec: number;
}

function relativeTime(isoStr: string): string {
  const diff = Date.now() - new Date(isoStr).getTime();
  if (diff < 60000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
  return new Date(isoStr).toLocaleDateString();
}

export const ReportsPage: React.FC = () => {
  const { snapshot } = useTransit();
  const [runs, setRuns] = useState<SimRunRow[]>([]);
  const [holdings, setHoldings] = useState<HoldingEventRow[]>([]);
  const [loading, setLoading] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [rRes, hRes] = await Promise.all([
        authFetch('/api/v1/telemetry/runs'),
        authFetch('/api/v1/telemetry/holdings'),
      ]);
      if (rRes.ok) {
        const data = await rRes.json();
        setRuns(Array.isArray(data) ? data : data.runs ?? []);
      }
      if (hRes.ok) {
        const data = await hRes.json();
        setHoldings(Array.isArray(data) ? data : data.holdings ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll(); }, [loadAll]);

  // Top 5 worst lines by headwayCV descending
  const top5Lines = useMemo(() => {
    if (!snapshot?.routePerformance) return [];
    return [...snapshot.routePerformance]
      .sort((a, b) => b.headwayCV - a.headwayCV)
      .slice(0, 5);
  }, [snapshot]);

  // Holdings grouped by policyMode
  const holdingsByMode = useMemo(() => {
    const counts: Record<string, number> = {};
    const totalSec: Record<string, number> = {};
    for (const h of holdings) {
      counts[h.policyMode] = (counts[h.policyMode] ?? 0) + 1;
      totalSec[h.policyMode] = (totalSec[h.policyMode] ?? 0) + h.holdDurationSec;
    }
    return Object.entries(counts)
      .map(([mode, count]) => ({ mode, count, avgSec: Math.round((totalSec[mode] ?? 0) / count) }))
      .sort((a, b) => b.count - a.count);
  }, [holdings]);

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-slate-900">Network Summary</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Worst lines, recent simulation runs, and holding mode breakdown
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadAll()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {/* Card 1: Top 5 Worst Lines */}
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Top 5 Worst Lines (by Headway CV)</h2>
            <p className="text-xs text-slate-500 mt-0.5">Live snapshot · sorted by regularity variance descending</p>
          </div>
          {top5Lines.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-400">Waiting for simulation snapshot…</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="px-5 py-2.5 font-medium">Line</th>
                    <th className="px-3 py-2.5 font-medium text-right">Headway CV</th>
                    <th className="px-3 py-2.5 font-medium text-right">On-Time %</th>
                    <th className="px-3 py-2.5 font-medium text-right">Added Wait</th>
                    <th className="px-3 py-2.5 font-medium text-right">Bunched</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {top5Lines.map((rp) => (
                    <tr key={rp.routeId} className="hover:bg-slate-50 transition-colors">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2">
                          <span
                            className="inline-flex h-5 min-w-[32px] items-center justify-center rounded px-1 text-[10px] font-bold text-white"
                            style={{ backgroundColor: rp.color }}
                          >
                            {rp.shortName}
                          </span>
                          <span className="text-slate-700 truncate max-w-[160px]">{rp.longName}</span>
                        </div>
                      </td>
                      <td className={`px-3 py-2.5 font-mono tabular-nums text-right font-semibold ${rp.headwayCV > 35 ? 'text-red-700' : rp.headwayCV > 20 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {rp.headwayCV}%
                      </td>
                      <td className={`px-3 py-2.5 font-mono tabular-nums text-right font-semibold ${rp.onTimePct < 60 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {rp.onTimePct}%
                      </td>
                      <td className="px-3 py-2.5 font-mono tabular-nums text-right text-slate-700">
                        {formatSec(rp.excessWaitSec)}
                      </td>
                      <td className={`px-3 py-2.5 font-mono tabular-nums text-right font-semibold ${rp.bunchedCount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {rp.bunchedCount}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Card 2: Last 10 Simulation Runs */}
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-5 py-3">
            <h2 className="text-sm font-semibold text-slate-900">Last 10 Simulation Runs</h2>
            <p className="text-xs text-slate-500 mt-0.5">{runs.length} run(s) recorded</p>
          </div>
          {runs.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-400">No simulation runs recorded yet.</div>
          ) : (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-white z-10">
                  <tr className="border-b border-slate-100 text-slate-500">
                    <th className="px-5 py-2.5 font-medium">Time</th>
                    <th className="px-3 py-2.5 font-medium">Scenario</th>
                    <th className="px-3 py-2.5 font-medium">Demand</th>
                    <th className="px-3 py-2.5 font-medium text-right">Buses</th>
                    <th className="px-3 py-2.5 font-medium text-right">Bunched</th>
                    <th className="px-3 py-2.5 font-medium text-right">On-Time</th>
                    <th className="px-3 py-2.5 font-medium text-right">CV</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-50">
                  {runs.slice(0, 10).map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50 transition-colors">
                      <td className="px-5 py-2 text-slate-500 whitespace-nowrap">{relativeTime(r.createdAt)}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                          r.scenario === 'NORMAL_FLOW' ? 'bg-slate-100 text-slate-600' :
                          r.scenario === 'DOWNTOWN_GRIDLOCK' ? 'bg-red-50 text-red-700' :
                          r.scenario === 'RAIN_SLOWDOWN' ? 'bg-blue-50 text-blue-700' :
                          'bg-amber-50 text-amber-700'
                        }`}>
                          {r.scenario.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td className="px-3 py-2 text-slate-600">{r.demandRegime.replace(/_/g, ' ')}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-right text-slate-700">{r.totalBuses}</td>
                      <td className={`px-3 py-2 font-mono tabular-nums text-right font-semibold ${r.bunchedCount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {r.bunchedCount}
                      </td>
                      <td className={`px-3 py-2 font-mono tabular-nums text-right font-semibold ${r.onTimePct < 60 ? 'text-red-700' : 'text-emerald-700'}`}>
                        {r.onTimePct}%
                      </td>
                      <td className={`px-3 py-2 font-mono tabular-nums text-right font-semibold ${r.headwayCV > 35 ? 'text-red-700' : r.headwayCV > 20 ? 'text-amber-700' : 'text-emerald-700'}`}>
                        {r.headwayCV}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Card 3: Holding Events by Mode */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">Holding Events by Mode</h2>
          {holdingsByMode.length === 0 ? (
            <div className="text-center text-xs text-slate-400 py-4">
              No holding events recorded yet. Enable CP-SAT auto-equalize or apply manual holds.
            </div>
          ) : (
            <div className="space-y-2">
              {holdingsByMode.map(({ mode, count, avgSec }) => {
                const pct = Math.round((count / holdings.length) * 100);
                const barCls = mode === 'CP_SAT' ? 'bg-blue-500'
                  : mode === 'MANUAL' ? 'bg-slate-400'
                  : mode.includes('FIXED') ? 'bg-amber-500'
                  : 'bg-emerald-500';
                return (
                  <div key={mode}>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="font-medium text-slate-700">{mode.replace(/_/g, ' ')}</span>
                      <span className="tabular-nums text-slate-500">{count} events · avg {formatSec(avgSec)}</span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div className={`h-full rounded-full ${barCls}`} style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

      </div>
    </div>
  );
};
