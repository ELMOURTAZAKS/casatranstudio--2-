import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CheckCircle2, RefreshCw, Shield, X } from 'lucide-react';
import { useTransit } from '../context/TransitStreamContext';
import { authFetch } from '../lib/firebase';
import { formatSec } from '../components/BusInspectorDrawer';

interface HoldingEventRow {
  id: string;
  busId: string;
  fleetCode: string;
  routeId: string;
  stopName: string;
  holdDurationSec: number;
  policyMode: string;
  appliedAt: string;
  actorUid?: string;
}

interface SimRunRow {
  id: string;
  createdAt: string;
  scenario: string;
  demandRegime: string;
  totalBuses: number;
  bunchedCount: number;
  onTimePct: number;
  headwayCV: number;
  avgExcessWaitSec: number;
  corridorKpis?: string;
}

interface AuditRow {
  actorEmail?: string;
  actorRole?: string;
  actionType: string;
  targetId?: string;
  recordedAt: string;
}

const LEVEL_CLS: Record<string, string> = {
  info: 'bg-blue-50 border-blue-200 text-blue-800',
  warning: 'bg-amber-50 border-amber-200 text-amber-800',
  error: 'bg-red-50 border-red-200 text-red-800',
  critical: 'bg-rose-100 border-rose-300 text-rose-900',
};

const LEVEL_DOT: Record<string, string> = {
  info: 'bg-blue-500',
  warning: 'bg-amber-500',
  error: 'bg-red-600',
  critical: 'bg-rose-700',
};

const MODE_CLS: Record<string, string> = {
  CP_SAT: 'bg-blue-50 text-blue-700 border-blue-200',
  MANUAL: 'bg-slate-100 text-slate-700 border-slate-200',
  AUTO: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  FIXED_60S: 'bg-amber-50 text-amber-700 border-amber-200',
  ML_EQUALIZER: 'bg-indigo-50 text-indigo-700 border-indigo-200',
};

function relativeTime(isoStr: string): string {
  const diff = Date.now() - new Date(isoStr).getTime();
  if (diff < 60000) return `${Math.round(diff / 1000)}s ago`;
  if (diff < 3600000) return `${Math.round(diff / 60000)}m ago`;
  if (diff < 86400000) return `${Math.round(diff / 3600000)}h ago`;
  return new Date(isoStr).toLocaleDateString();
}

export const NotificationsPage: React.FC = () => {
  const navigate = useNavigate();
  const { notifications, alertHistory, dismissNotice, clearAlertHistory } = useTransit();

  const [holdings, setHoldings] = useState<HoldingEventRow[]>([]);
  const [runs, setRuns] = useState<SimRunRow[]>([]);
  const [audits, setAudits] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [hRes, rRes, aRes] = await Promise.all([
        authFetch('/api/v1/telemetry/holdings'),
        authFetch('/api/v1/telemetry/runs'),
        authFetch('/api/v1/telemetry/audit-logs'),
      ]);
      if (hRes.ok) {
        const data = await hRes.json();
        setHoldings(Array.isArray(data) ? data : data.holdings ?? []);
      }
      if (rRes.ok) {
        const data = await rRes.json();
        setRuns(Array.isArray(data) ? data : data.runs ?? []);
      }
      if (aRes.ok) {
        const data = await aRes.json();
        setAudits(Array.isArray(data) ? data : data.logs ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadAll(); }, [loadAll]);

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">

        {/* Header */}
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-slate-900">Notifications &amp; Events</h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Session alerts, holding events, simulation runs, and operator audit log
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

        {/* Top row: Alert history (full width) */}
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-slate-500" />
              <span className="text-sm font-semibold text-slate-900">Session Alerts</span>
              {alertHistory.length > 0 && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                  {alertHistory.length}
                </span>
              )}
            </div>
            {alertHistory.length > 0 && (
              <button
                type="button"
                onClick={clearAlertHistory}
                className="text-xs text-slate-500 hover:text-red-600 cursor-pointer"
              >
                Clear all
              </button>
            )}
          </div>

          {alertHistory.length === 0 ? (
            <div className="px-5 py-8 text-center text-xs text-slate-400">
              No alerts this session. Notifications appear here when bunching escalates,
              holds are applied, or system events occur.
            </div>
          ) : (
            <div className="divide-y divide-slate-50 max-h-72 overflow-y-auto">
              {[...alertHistory].reverse().map((item) => (
                <div key={item.id} className="flex items-start gap-3 px-5 py-3 hover:bg-slate-50">
                  <span className={`mt-0.5 h-2 w-2 rounded-full shrink-0 ${LEVEL_DOT[item.level] ?? 'bg-slate-400'}`} />
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${LEVEL_CLS[item.level] ?? ''}`}>
                        {item.level.toUpperCase()}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                        {item.category}
                      </span>
                      <span className="text-[11px] text-slate-400 ml-auto">
                        {new Date(item.createdAt).toLocaleTimeString()}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-slate-700">{item.message}</p>
                    {item.message.includes('BUS') && (
                      <button
                        type="button"
                        onClick={() => navigate('/live')}
                        className="mt-1 text-[11px] text-blue-600 hover:underline cursor-pointer"
                      >
                        View on map →
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissNotice(item.id)}
                    className="shrink-0 rounded p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Bottom two-column grid */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">

          {/* Holding events */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-3">
              <span className="text-sm font-semibold text-slate-900">Holding Events</span>
              <span className="ml-2 text-[11px] text-slate-500">{holdings.length} recent</span>
            </div>
            {holdings.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-slate-400">
                No holding events recorded yet. Apply holds via the Live page or enable CP-SAT auto-equalize.
              </div>
            ) : (
              <div className="divide-y divide-slate-50 max-h-80 overflow-y-auto">
                {holdings.map((h) => (
                  <div key={h.id} className="px-5 py-2.5 hover:bg-slate-50">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-xs font-semibold text-slate-900">{h.fleetCode}</span>
                        <span className="text-[11px] text-slate-500 truncate">{h.stopName}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${MODE_CLS[h.policyMode] ?? 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                          {h.policyMode.replace('_', ' ')}
                        </span>
                        <span className="font-mono text-[11px] text-blue-700 font-semibold">
                          {formatSec(h.holdDurationSec)}
                        </span>
                      </div>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-400">
                      {h.routeId} · {relativeTime(h.appliedAt)}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Operator audit log */}
          <div className="rounded-xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 px-5 py-3 flex items-center gap-2">
              <Shield className="h-4 w-4 text-slate-400" />
              <span className="text-sm font-semibold text-slate-900">Operator Actions</span>
              <span className="text-[11px] text-slate-500">{audits.length} logged</span>
            </div>
            {audits.length === 0 ? (
              <div className="px-5 py-6 text-center text-xs text-slate-400">
                No operator actions logged yet.
              </div>
            ) : (
              <div className="divide-y divide-slate-50 max-h-80 overflow-y-auto">
                {audits.map((a, i) => (
                  <div key={i} className="px-5 py-2.5 hover:bg-slate-50">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-slate-800">
                        {a.actionType.replace(/_/g, ' ')}
                      </span>
                      <span className="text-[11px] text-slate-400">{relativeTime(a.recordedAt)}</span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {a.actorEmail ?? 'System'} · {a.actorRole ?? ''}
                      {a.targetId && <span className="ml-1 font-mono text-slate-400">#{a.targetId.slice(0, 8)}</span>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Simulation runs */}
        <div className="rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-5 py-3 flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-slate-400" />
            <span className="text-sm font-semibold text-slate-900">Recent Simulation Runs</span>
            <span className="text-[11px] text-slate-500">{runs.length} runs</span>
          </div>
          {runs.length === 0 ? (
            <div className="px-5 py-6 text-center text-xs text-slate-400">
              No simulation runs recorded yet.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs">
                <thead>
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
                  {runs.slice(0, 15).map((r) => (
                    <React.Fragment key={r.id}>
                      <tr
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                        onClick={() => setExpandedRunId(expandedRunId === r.id ? null : r.id)}
                      >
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
                      {expandedRunId === r.id && r.corridorKpis && (
                        <tr>
                          <td colSpan={7} className="bg-slate-50 px-5 py-3">
                            <div className="text-[11px] text-slate-600">
                              <span className="font-semibold">Per-corridor KPIs:</span>{' '}
                              {(() => {
                                try {
                                  const kpis = JSON.parse(r.corridorKpis) as Array<{corridorKey?: string; bunchedPairCount?: number; headwayCvPct?: number}>;
                                  return kpis.slice(0, 5).map((k) =>
                                    `${k.corridorKey}: ${k.bunchedPairCount ?? 0} bunched, CV ${k.headwayCvPct?.toFixed(1) ?? '?'}%`
                                  ).join(' · ');
                                } catch { return 'No detail available'; }
                              })()}
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

      </div>
    </div>
  );
};
