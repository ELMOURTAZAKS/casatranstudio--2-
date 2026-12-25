import React from 'react';
import type { RoutePerformanceMetric, TransitRoute } from '../shared/types';
import { ShieldCheck, Award, AlertCircle } from 'lucide-react';
import { formatSec } from './BusInspectorDrawer';

interface GtfsScheduleAuditViewProps {
  routes: TransitRoute[];
  routePerformance: RoutePerformanceMetric[];
  onFocusRouteOnMap: (routeId: string) => void;
}

export const GtfsScheduleAuditView: React.FC<GtfsScheduleAuditViewProps> = ({
  routes,
  routePerformance,
  onFocusRouteOnMap,
}) => {
  const overallOtp = Math.round(
    routePerformance.reduce((acc, r) => acc + r.onTimePct, 0) / Math.max(1, routePerformance.length)
  );

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <Award className="h-5 w-5" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              GTFS Schedule Adherence &amp; Compliance Audit
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Evaluates corridor punctuality against official Alsa Casablanca GTFS scheduled headway benchmarks (±3 minute tolerance).
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2">
          <span className="text-xs font-semibold text-emerald-900">Network OTP Score:</span>
          <span className="font-mono tabular-nums text-lg font-bold text-emerald-700">
            {overallOtp}%
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <div className="text-xs text-slate-500">On-Time Performance Benchmark</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-bold text-slate-900">
            {overallOtp >= 75 ? 'Grade A (Compliant)' : overallOtp >= 60 ? 'Grade B (Acceptable)' : 'Grade C (Action Required)'}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Based on 3-minute headway arrival window
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <div className="text-xs text-slate-500">Scheduled Corridors Audited</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-bold text-blue-700">
            {routes.length} Active Lines
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            GTFS feed: Alsa Casablanca (20 lines)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4">
          <div className="text-xs text-slate-500">Excess Wait Time Penalty</div>
          <div className="mt-1 font-mono tabular-nums text-xl font-bold text-amber-700">
            {formatSec(Math.round(routePerformance.reduce((s, r) => s + r.excessWaitSec, 0) / Math.max(1, routePerformance.length)))}
          </div>
          <div className="mt-1 text-[11px] text-slate-500">
            Average passenger delay across lines
          </div>
        </div>
      </div>

      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-200 bg-slate-50 text-slate-500">
            <tr>
              <th className="px-4 py-2.5 font-medium">Line</th>
              <th className="px-4 py-2.5 font-medium">Corridor Name</th>
              <th className="px-4 py-2.5 font-medium text-right">Scheduled Headway</th>
              <th className="px-4 py-2.5 font-medium text-right">Headway CV</th>
              <th className="px-4 py-2.5 font-medium text-right">On-Time %</th>
              <th className="px-4 py-2.5 font-medium text-right">Compliance Grade</th>
              <th className="px-4 py-2.5 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {routePerformance.map((rp) => {
              const grade = rp.onTimePct >= 80 ? 'A' : rp.onTimePct >= 65 ? 'B' : rp.onTimePct >= 50 ? 'C' : 'F';
              const gradeColor =
                grade === 'A'
                  ? 'bg-emerald-100 text-emerald-800'
                  : grade === 'B'
                  ? 'bg-blue-100 text-blue-800'
                  : grade === 'C'
                  ? 'bg-amber-100 text-amber-800'
                  : 'bg-red-100 text-red-800';

              return (
                <tr key={rp.routeId} className="hover:bg-slate-50 transition-colors">
                  <td className="px-4 py-3 whitespace-nowrap">
                    <span
                      className="inline-flex h-5 min-w-[34px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white"
                      style={{ backgroundColor: rp.color }}
                    >
                      {rp.shortName}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-900">{rp.longName}</td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                    {formatSec(rp.scheduledHeadwaySec)}
                  </td>
                  <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                    {rp.headwayCV}%
                  </td>
                  <td
                    className={`px-4 py-3 text-right font-mono tabular-nums font-bold ${
                      rp.onTimePct < 60 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    {rp.onTimePct}%
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className={`inline-flex items-center justify-center rounded-md px-2.5 py-0.5 font-mono text-xs font-bold ${gradeColor}`}>
                      Grade {grade}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => onFocusRouteOnMap(rp.routeId)}
                      className="rounded border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                    >
                      View Map
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};
