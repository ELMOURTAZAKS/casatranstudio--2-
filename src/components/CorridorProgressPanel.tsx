/**
 * CorridorProgressPanel — per-corridor plan-progress indicators.
 *
 * Renders headway regularity, bunching severity, holding activity, and ETA
 * availability for every corridor carried in the WebSocket snapshot's
 * `corridorKpis` array (broadcasted by the Orchestrator per task 5.2).
 *
 * Requirement 7.2: headway regularity, bunching, holding effectiveness, and
 * prediction quality indicators must all be visible simultaneously once a plan
 * is active. All four appear in every corridor row below.
 */

import React from 'react';
import { Activity, Clock, PauseCircle, TrendingDown } from 'lucide-react';
import type { BunchingSeverityLevel, CorridorKpi } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';

interface CorridorProgressPanelProps {
  corridorKpis: CorridorKpi[] | undefined;
}

function severityColor(severity: BunchingSeverityLevel): string {
  if (severity === 'SEVERE') return 'text-red-700';
  if (severity === 'WARNING') return 'text-amber-700';
  return 'text-emerald-700';
}

function severityBg(severity: BunchingSeverityLevel): string {
  if (severity === 'SEVERE') return 'bg-red-100 border-red-200';
  if (severity === 'WARNING') return 'bg-amber-50 border-amber-200';
  return 'bg-emerald-50 border-emerald-200';
}

function severityDot(severity: BunchingSeverityLevel): string {
  if (severity === 'SEVERE') return 'bg-red-600';
  if (severity === 'WARNING') return 'bg-amber-500';
  return 'bg-emerald-500';
}

function cvBarColor(cvPct: number): string {
  if (cvPct > 40) return 'bg-red-500';
  if (cvPct > 20) return 'bg-amber-500';
  return 'bg-emerald-500';
}

/** Clamp to 0–100 for the regularity bar width. */
function cvBarWidth(cvPct: number): number {
  return Math.min(100, cvPct);
}

export const CorridorProgressPanel: React.FC<CorridorProgressPanelProps> = ({ corridorKpis }) => {
  if (!corridorKpis || corridorKpis.length === 0) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-500">
        <span className="font-medium text-slate-700">Corridor Plan Progress</span>
        <span className="ml-2 italic">— awaiting telemetry</span>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
      {/* Panel header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200">
        <span className="text-xs font-semibold text-slate-900">Corridor Plan Progress</span>
        <span className="text-[11px] text-slate-500">{corridorKpis.length} corridors</span>
      </div>

      <div className="divide-y divide-slate-100">
        {corridorKpis.map((kpi) => {
          const worstSeverity = kpi.bunchingSeverity?.worstSeverity ?? 'NONE';
          return (
          <div key={kpi.corridorKey} className="px-4 py-3 space-y-2">
            {/* Row 1: corridor identity + severity badge */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-semibold ${severityBg(worstSeverity)}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${severityDot(worstSeverity)}`} />
                  <span className={severityColor(worstSeverity)}>
                    {worstSeverity === 'NONE' ? 'Nominal' : worstSeverity}
                  </span>
                </span>
                <span className="font-mono text-[11px] font-semibold text-slate-900 truncate">
                  {kpi.corridorKey}
                </span>
                <span
                  className={`text-[10px] font-semibold uppercase tracking-wide ${
                    kpi.direction === 'INBOUND' ? 'text-purple-700' : 'text-blue-700'
                  }`}
                >
                  {kpi.direction === 'INBOUND' ? '← IN' : 'OUT →'}
                </span>
              </div>

              {/* Bunched pair count */}
              <span
                className={`tabular-nums text-[11px] font-semibold whitespace-nowrap ${
                  kpi.bunchedPairCount > 0 ? 'text-red-700' : 'text-slate-400'
                }`}
              >
                {kpi.bunchedPairCount} bunched
              </span>
            </div>

            {/* Row 2: four-column visibility strip (Req 7.2) */}
            <div className="grid grid-cols-4 gap-1.5 text-[11px]">
              {/* 1 — Headway regularity */}
              <div className="rounded bg-slate-50 border border-slate-100 px-2 py-1.5">
                <div className="flex items-center gap-1 text-slate-500 mb-1">
                  <Activity className="h-3 w-3 shrink-0" />
                  <span className="text-[10px] font-medium">Regularity</span>
                </div>
                <div className="tabular-nums font-semibold text-slate-900">
                  {formatSec(kpi.meanHeadwaySec)}
                </div>
                {/* CV bar */}
                <div className="mt-1 h-1 w-full overflow-hidden rounded-full bg-slate-200">
                  <div
                    className={`h-full rounded-full ${cvBarColor(kpi.headwayCvPct ?? 0)}`}
                    style={{ width: `${cvBarWidth(kpi.headwayCvPct ?? 0)}%` }}
                  />
                </div>
                <div className={`mt-0.5 tabular-nums text-[10px] ${(kpi.headwayCvPct ?? 0) > 20 ? 'text-amber-700 font-semibold' : 'text-slate-500'}`}>
                  CV {(kpi.headwayCvPct ?? 0).toFixed(1)}%
                </div>
              </div>

              {/* 2 — Bunching */}
              <div className="rounded bg-slate-50 border border-slate-100 px-2 py-1.5">
                <div className="flex items-center gap-1 text-slate-500 mb-1">
                  <TrendingDown className="h-3 w-3 shrink-0" />
                  <span className="text-[10px] font-medium">Bunching</span>
                </div>
                <div className={`tabular-nums font-semibold ${kpi.bunchedPairCount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {kpi.bunchedPairCount} pairs
                </div>
                <div className={`mt-1 text-[10px] font-semibold ${severityColor(worstSeverity)}`}>
                  {worstSeverity === 'NONE' ? 'Clear' : worstSeverity}
                </div>
              </div>

              {/* 3 — Holding activity */}
              <div className="rounded bg-slate-50 border border-slate-100 px-2 py-1.5">
                <div className="flex items-center gap-1 text-slate-500 mb-1">
                  <PauseCircle className="h-3 w-3 shrink-0" />
                  <span className="text-[10px] font-medium">Holds</span>
                </div>
                <div className={`tabular-nums font-semibold ${kpi.activeHoldCount > 0 ? 'text-amber-700' : 'text-slate-400'}`}>
                  {kpi.activeHoldCount} active
                </div>
                <div className="mt-1 text-[10px] text-slate-400">
                  {kpi.activeHoldCount > 0 ? 'equalizing' : 'none'}
                </div>
              </div>

              {/* 4 — ETA availability (Req 7.2 prediction quality) */}
              <div className="rounded bg-slate-50 border border-slate-100 px-2 py-1.5">
                <div className="flex items-center gap-1 text-slate-500 mb-1">
                  <Clock className="h-3 w-3 shrink-0" />
                  <span className="text-[10px] font-medium">ETA</span>
                </div>
                <div className={`text-[10px] font-semibold ${kpi.segmentEtaAvailable ? 'text-blue-700' : 'text-slate-400'}`}>
                  Seg {kpi.segmentEtaAvailable ? '✓' : '—'}
                </div>
                <div className={`text-[10px] font-semibold ${kpi.terminalEtaAvailable ? 'text-blue-700' : 'text-slate-400'}`}>
                  Term {kpi.terminalEtaAvailable ? '✓' : '—'}
                </div>
              </div>
            </div>
          </div>
          );
        })}
      </div>
    </div>
  );
};
