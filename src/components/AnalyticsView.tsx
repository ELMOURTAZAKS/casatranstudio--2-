import React, { useMemo, useState } from 'react';
import type {
  BunchingTrendPoint,
  HoldingPolicy,
  NetworkKPIs,
  RoutePerformanceMetric,
  SimulatedBus,
  TrafficScenario,
  TransitRoute,
} from '../shared/types';
import { formatSec } from './BusInspectorDrawer';
import {
  BuskitCorridor1DChart,
  BuskitStopHeadwayBars,
  BuskitStopWaitQChart,
  HeadwayDonutChart,
  SplineAreaChart,
} from './charts/TransitCharts';
import { IncidentReroutingPanel } from './IncidentReroutingPanel';
import { GtfsScheduleAuditView } from './GtfsScheduleAuditView';

interface AnalyticsViewProps {
  kpis: NetworkKPIs;
  routes: TransitRoute[];
  routePerformance: RoutePerformanceMetric[];
  bunchingTrend: BunchingTrendPoint[];
  buses: SimulatedBus[];
  holdingPolicy: HoldingPolicy;
  trafficScenario: TrafficScenario;
  onChangeHoldingPolicy: (policy: HoldingPolicy) => void;
  onApplyScenario: (scenario: TrafficScenario, intensity: number) => Promise<void>;
  onFocusRouteOnMap: (routeId: string) => void;
  onSelectBusOnMap: (busId: string) => void;
  onOpenCpSatModal?: () => void;
}

type PerfMetricKey =
  | 'onTimePct'
  | 'headwayCV'
  | 'avgSpeedKmh'
  | 'excessWaitSec'
  | 'bunchingExposureVehSec'
  | 'avgLoadPct';

const METRIC_OPTIONS: { key: PerfMetricKey; label: string; unit: string; lowerBetter?: boolean }[] = [
  { key: 'onTimePct', label: 'On-Time %', unit: '%' },
  { key: 'headwayCV', label: 'Regularity', unit: '%', lowerBetter: true },
  { key: 'avgSpeedKmh', label: 'Speed', unit: 'km/h' },
  { key: 'excessWaitSec', label: 'Excess Wait', unit: 's', lowerBetter: true },
  { key: 'bunchingExposureVehSec', label: 'Bunching Score', unit: '', lowerBetter: true },
  { key: 'avgLoadPct', label: 'Load %', unit: '%' },
];

const POLICY_OPTIONS: { value: HoldingPolicy; label: string }[] = [
  { value: 'NONE', label: 'No Control' },
  { value: 'FIXED_60S', label: 'Fixed Hold' },
  { value: 'NAIVE_HEADWAY', label: 'Proportional' },
  { value: 'ML_EQUALIZER', label: 'CP-SAT Optimizer' },
];

export const AnalyticsView: React.FC<AnalyticsViewProps> = ({
  kpis,
  routes,
  routePerformance,
  bunchingTrend,
  buses,
  holdingPolicy,
  trafficScenario,
  onChangeHoldingPolicy,
  onApplyScenario,
  onFocusRouteOnMap,
  onSelectBusOnMap,
  onOpenCpSatModal,
}) => {
  const [metricKey, setMetricKey] = useState<PerfMetricKey>('onTimePct');
  const [corridorId, setCorridorId] = useState<string>(routes[0]?.routeId ?? '');
  const [selectedStopId, setSelectedStopId] = useState<string>('');
  const [scorecardOpen, setScorecardOpen] = useState(false);

  const activeMetric = METRIC_OPTIONS.find((m) => m.key === metricKey) ?? METRIC_OPTIONS[0];

  const activeCorridor = useMemo(
    () => routes.find((r) => r.routeId === corridorId) ?? routes[0],
    [routes, corridorId]
  );

  const activeStop = useMemo(() => {
    if (!activeCorridor) return null;
    return (
      activeCorridor.stops.find((s) => s.stopId === selectedStopId) ??
      activeCorridor.stops[Math.floor(activeCorridor.stops.length / 2)] ??
      activeCorridor.stops[0] ??
      null
    );
  }, [activeCorridor, selectedStopId]);

  const corridorBuses = useMemo(
    () => (activeCorridor ? buses.filter((b) => b.routeId === activeCorridor.routeId) : []),
    [buses, activeCorridor]
  );

  // Smooth Spline Area Chart data
  const { xLabels, trendSeries } = useMemo(() => {
    return {
      xLabels: bunchingTrend.map((p) => formatSec(p.simTimeSec)),
      trendSeries: [
        {
          id: 'converging',
          label: 'Converging',
          color: '#D97706',
          values: bunchingTrend.map((p) => p.convergingCount),
          fillArea: true,
          fillOpacity: 0.16,
          strokeWidth: 2,
          axis: 'left' as const,
          unit: ' buses',
        },
        {
          id: 'bunched',
          label: 'Bunched',
          color: '#DC2626',
          values: bunchingTrend.map((p) => p.bunchedCount),
          fillArea: true,
          fillOpacity: 0.24,
          strokeWidth: 2.5,
          axis: 'left' as const,
          unit: ' buses',
        },
        {
          id: 'holds',
          label: 'Active Holds',
          color: '#1A73E8',
          values: bunchingTrend.map((p) => p.activeHolds),
          fillArea: true,
          fillOpacity: 0.12,
          strokeWidth: 1.9,
          axis: 'left' as const,
          unit: ' holds',
        },
        {
          id: 'cv',
          label: 'Headway CV',
          color: '#0F172A',
          values: bunchingTrend.map((p) => p.headwayCV),
          fillArea: false,
          strokeWidth: 1.8,
          dashed: true,
          axis: 'right' as const,
          unit: '%',
        },
      ],
    };
  }, [bunchingTrend]);

  const maxPerfVal = useMemo(() => {
    if (metricKey === 'onTimePct' || metricKey === 'avgLoadPct') return 100;
    const vals = routePerformance.map((r) => Number(r[metricKey]));
    return Math.max(10, ...vals) * 1.15;
  }, [routePerformance, metricKey]);

  const headwaySegments = useMemo(() => {
    const bins = [
      { label: '<0.42x (Bunched)', count: 0, color: '#DC2626' },
      { label: '0.42–0.72x (Conv.)', count: 0, color: '#D97706' },
      { label: '0.72–1.25x (Nominal)', count: 0, color: '#16A34A' },
      { label: '>1.25x (Gapped)', count: 0, color: '#0284C7' },
    ];
    for (const b of buses) {
      const ratio = b.forwardHeadwaySec / Math.max(60, b.scheduledHeadwaySec);
      if (ratio < 0.42 || b.isSpacingBunched) bins[0].count += 1;
      else if (ratio < 0.72) bins[1].count += 1;
      else if (ratio <= 1.25) bins[2].count += 1;
      else bins[3].count += 1;
    }
    return bins;
  }, [buses]);

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Live SUMO Scenario & Edge Telemetry Status Bar */}
        <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-semibold text-slate-900">
                SUMO Scenario &amp; Edge Telemetry
              </span>
              <span className="rounded bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                {kpis.totalBuses} buses active
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Active Scenario: <strong className="text-slate-800">{kpis.bunchedPairsCount > 0 ? 'Congested / Bunched' : 'Nominal Flow'}</strong> · Signalized Waits: <strong className="text-slate-800">{kpis.activeHoldsCount} holds</strong>
            </p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-slate-600 font-mono tabular-nums">
              Network CV: <strong className="text-slate-900">{kpis.headwayCV}%</strong> · Excess Wait: <strong className="text-slate-900">{formatSec(kpis.avgExcessWaitSec)}</strong>
            </span>
            {onOpenCpSatModal && (
              <button
                type="button"
                onClick={onOpenCpSatModal}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap cursor-pointer"
              >
                Optimize Holds (CP-SAT)
              </button>
            )}
          </div>
        </div>

        {/* Top Fleet Performance Summary */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Network On-Time Regularity</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-emerald-700">
              {kpis.onTimePct}%
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              {kpis.activeRoutes} lines · {kpis.totalBuses} buses
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Bunched &amp; &lt;300m Alerts</div>
            <div
              className={`mt-1 font-mono tabular-nums text-2xl font-bold ${
                kpis.bunchedPairsCount > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {kpis.bunchedPairsCount}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              {kpis.spacingBunchedCount} spacing &lt;300m · {kpis.convergingCount} conv
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Service Regularity</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-slate-900">
              {kpis.headwayCV}%
            </div>
            <div className="mt-1 text-[11px] text-slate-500">
              Lower = more regular (target &lt; 22%)
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Expected Wait Penalty</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-slate-900">
              {formatSec(kpis.avgExcessWaitSec)}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              Avg dwell factor: {(kpis.avgStopQFactor * 100).toFixed(1)}%
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">Bunching Severity Score</div>
            <div className="mt-1 font-mono tabular-nums text-2xl font-bold text-blue-700">
              {kpis.bunchingExposureVehSec}
            </div>
            <div className="mt-1 font-mono tabular-nums text-[11px] text-slate-500">
              Total hold: {formatSec(kpis.totalHoldPenaltySec)}
            </div>
          </div>
        </div>

        {/* Row 2: Smooth Spline Area Bunching Trend + Headway Ratio Donut */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-5 lg:col-span-2">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Bunching Trend &amp; Service Regularity
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Live bunching events, converging pairs, and headway regularity over time
                </p>
              </div>
              <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                {POLICY_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => onChangeHoldingPolicy(opt.value)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      holdingPolicy === opt.value
                        ? 'bg-white text-blue-700 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-2 flex flex-wrap items-center gap-4 text-[11px] text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-red-600" />
                Bunched
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-amber-600" />
                Converging
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-sm bg-blue-600" />
                Active Holds
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-slate-900" />
                Headway CV % (right axis)
              </span>
            </div>

            <div className="mt-2 w-full">
              <SplineAreaChart
                series={trendSeries}
                xLabels={xLabels}
                height={230}
                rightUnit="%"
                leftMaxFloor={6}
                rightMaxFloor={45}
                referenceLine={{
                  value: 22,
                  label: '22% Target CV',
                  color: '#94A3B8',
                  axis: 'right',
                }}
              />
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Fleet Headway Spacing Breakdown
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Forward headway relative to scheduled target across all {routes.length} corridors
              </p>
            </div>
            <div className="my-auto py-3">
              <HeadwayDonutChart segments={headwaySegments} total={buses.length} />
            </div>
          </div>
        </div>

        {/* Row 3: Buskit Corridor & Stop Diagnostics Lab */}
        {activeCorridor && (
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Corridor Spacing &amp; Stop Timing
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Real-time bus positions, stop headways, and passenger dwell time per stop
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1">
                {routes.map((r) => (
                  <button
                    key={r.routeId}
                    type="button"
                    onClick={() => {
                      setCorridorId(r.routeId);
                      setSelectedStopId('');
                    }}
                    className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      activeCorridor.routeId === r.routeId
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {r.shortName}
                  </button>
                ))}
              </div>
            </div>

            {/* Buskit 1-D Corridor Schematic */}
            <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-3">
              <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-slate-800">
                  {activeCorridor.shortName} · {activeCorridor.longName} (1-D Line View)
                </span>
                <span className="font-mono tabular-nums text-[11px] text-slate-500">
                  {(activeCorridor.totalLengthMeters / 1000).toFixed(1)} km · Target H = {formatSec(activeCorridor.scheduledHeadwaySec)} · Click any stop or bus
                </span>
              </div>
              <BuskitCorridor1DChart
                route={activeCorridor}
                buses={corridorBuses}
                selectedStopId={activeStop?.stopId}
                onSelectStop={(id) => setSelectedStopId(id)}
                onSelectBus={(busId) => onSelectBusOnMap(busId)}
              />
            </div>

            {/* Buskit Stop Headways + Expected Passenger Wait & q-Factor */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {activeStop && (
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-semibold text-slate-900">
                        Bus Arrival Interval vs Schedule: {activeStop.stopName}
                      </h3>
                      <p className="font-mono tabular-nums text-[11px] text-slate-500">
                        Nominal Target Interval = {formatSec(activeCorridor.scheduledHeadwaySec)} · Exp Wait {formatSec(activeStop.expectedWaitSec)} (q = {(activeStop.qFactor * 100).toFixed(1)}%)
                      </p>
                    </div>
                    <select
                      value={activeStop.stopId}
                      onChange={(e) => setSelectedStopId(e.target.value)}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700"
                    >
                      {activeCorridor.stops.map((st) => (
                        <option key={st.stopId} value={st.stopId}>
                          S{st.sequence} · {st.stopName}
                        </option>
                      ))}
                    </select>
                  </div>
                  <BuskitStopHeadwayBars
                    stop={activeStop}
                    scheduledHeadwaySec={activeCorridor.scheduledHeadwaySec}
                  />
                </div>
              )}

              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-xs font-semibold text-slate-900">
                      Passenger Wait &amp; Stop Dwell Time
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Wait time at each stop (blue). Higher = more passenger delay at that stop
                    </p>
                  </div>
                </div>
                <BuskitStopWaitQChart
                  stops={activeCorridor.stops}
                  selectedStopId={activeStop?.stopId}
                  onSelectStop={(id) => setSelectedStopId(id)}
                />
              </div>
            </div>
          </div>
        )}

        {/* Row 4: Multi-Line Performance Comparison + Bunching Breakdown by Line */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  {routes.length}-Line Performance Comparison
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Click any corridor to focus its live fleet on the map
                </p>
              </div>
              <div className="flex flex-wrap gap-1 rounded-lg bg-slate-100 p-1">
                {METRIC_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setMetricKey(opt.key)}
                    className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                      metricKey === opt.key
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              {routePerformance.map((rp) => {
                const rawVal = Number(rp[metricKey]);
                const barPct = Math.min(100, Math.max(3, (rawVal / maxPerfVal) * 100));
                const warn =
                  activeMetric.lowerBetter
                    ? (metricKey === 'headwayCV' && rawVal > 35) ||
                      (metricKey === 'excessWaitSec' && rawVal > 90) ||
                      (metricKey === 'bunchingExposureVehSec' && rawVal > 180)
                    : metricKey === 'onTimePct' && rawVal < 60;

                return (
                  <button
                    key={rp.routeId}
                    type="button"
                    onClick={() => onFocusRouteOnMap(rp.routeId)}
                    className="w-full text-left group cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-2 font-medium text-slate-800 group-hover:text-blue-700">
                        <span
                          className="inline-flex h-4 min-w-[32px] items-center justify-center rounded px-1 text-[10px] font-bold text-white"
                          style={{ backgroundColor: rp.color }}
                        >
                          {rp.shortName}
                        </span>
                        <span className="truncate max-w-[210px]">{rp.longName}</span>
                      </span>
                      <span
                        className={`font-mono tabular-nums font-semibold ${
                          warn ? 'text-red-700' : 'text-slate-900'
                        }`}
                      >
                        {rawVal}
                        {activeMetric.unit}
                      </span>
                    </div>
                    <div className="mt-1 h-2 w-full overflow-hidden rounded-full bg-slate-100">
                      <div
                        className="h-full rounded-full transition-all duration-300"
                        style={{
                          width: `${barPct}%`,
                          backgroundColor: warn ? '#DC2626' : rp.color,
                        }}
                      />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Bus Bunching Composition by Line
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Combines headway compression and Buskit &lt;300 m spacing
                </p>
              </div>
              <div className="flex items-center gap-2.5 text-[11px] text-slate-600">
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-sm bg-emerald-600" /> Nominal
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-sm bg-amber-500" /> Conv
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-2 rounded-sm bg-red-600" /> Bunched
                </span>
              </div>
            </div>

            <div className="mt-4 space-y-2.5">
              {routePerformance.map((rp) => {
                const total = Math.max(1, rp.activeBuses);
                const nomPct = (rp.nominalCount / total) * 100;
                const convPct = (rp.convergingCount / total) * 100;
                const bunchPct = (rp.bunchedCount / total) * 100;

                return (
                  <button
                    key={rp.routeId}
                    type="button"
                    onClick={() => onFocusRouteOnMap(rp.routeId)}
                    className="w-full text-left group cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="inline-flex items-center gap-2 font-medium text-slate-800 group-hover:text-blue-700">
                        <span
                          className="inline-flex h-4 min-w-[32px] items-center justify-center rounded px-1 text-[10px] font-bold text-white"
                          style={{ backgroundColor: rp.color }}
                        >
                          {rp.shortName}
                        </span>
                        <span className="font-mono tabular-nums text-[11px] text-slate-500">
                          {rp.activeBuses} buses · q {(rp.avgQFactor * 100).toFixed(1)}%
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-[11px] font-semibold text-slate-700">
                        {rp.bunchedCount > 0 ? (
                          <span className="text-red-700">
                            {rp.bunchedCount} bunched{rp.spacingBunchedCount > 0 ? ` (${rp.spacingBunchedCount} <300m)` : ''}
                          </span>
                        ) : rp.convergingCount > 0 ? (
                          <span className="text-amber-700">{rp.convergingCount} converging</span>
                        ) : (
                          <span className="text-emerald-700">All nominal</span>
                        )}
                      </span>
                    </div>

                    <div className="mt-1 flex h-2.5 w-full overflow-hidden rounded-full bg-slate-100">
                      {nomPct > 0 && (
                        <div
                          className="h-full bg-emerald-600 transition-all duration-300"
                          style={{ width: `${nomPct}%` }}
                        />
                      )}
                      {convPct > 0 && (
                        <div
                          className="h-full bg-amber-500 transition-all duration-300"
                          style={{ width: `${convPct}%` }}
                        />
                      )}
                      {bunchPct > 0 && (
                        <div
                          className="h-full bg-red-600 transition-all duration-300"
                          style={{ width: `${bunchPct}%` }}
                        />
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Full Corridor Performance Scorecard */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              {routes.length}-Line Performance Scorecard
            </h2>
            <button
              type="button"
              onClick={() => setScorecardOpen(o => !o)}
              className="text-xs text-blue-600 hover:text-blue-800 font-medium cursor-pointer"
            >
              {scorecardOpen ? 'Hide details ▲' : 'Show all lines ▼'}
            </button>
          </div>
          {!scorecardOpen && (
            <p className="mt-1 text-xs text-slate-500">
              {routes.length} lines monitored · {kpis.bunchedPairsCount > 0 ? <span className="text-red-700 font-semibold">{kpis.bunchedPairsCount} bunched pairs</span> : <span className="text-emerald-700">No bunching</span>} · Network regularity: <span className="font-semibold">{100 - kpis.headwayCV}% stable</span>
            </p>
          )}
          {scorecardOpen && <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Line</th>
                  <th className="py-2 font-medium">Corridor</th>
                  <th className="py-2 font-medium text-right">Buses</th>
                  <th className="py-2 font-medium text-right">Bunched</th>
                  <th className="py-2 font-medium text-right">Bunch Score</th>
                  <th className="py-2 font-medium text-right">Regularity</th>
                  <th className="py-2 font-medium text-right">Avg Speed</th>
                  <th className="py-2 font-medium text-right">Dwell Factor</th>
                  <th className="py-2 font-medium text-right">Added Wait</th>
                  <th className="py-2 font-medium text-right">On-Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {routePerformance.map((rp) => (
                  <tr
                    key={rp.routeId}
                    onClick={() => onFocusRouteOnMap(rp.routeId)}
                    className="hover:bg-slate-50 cursor-pointer transition-colors"
                  >
                    <td className="py-2.5">
                      <span
                        className="inline-flex h-5 min-w-[36px] items-center justify-center rounded px-1.5 text-[10px] font-bold text-white"
                        style={{ backgroundColor: rp.color }}
                      >
                        {rp.shortName}
                      </span>
                    </td>
                    <td className="py-2.5 font-medium text-slate-900">{rp.longName}</td>
                    <td className="py-2.5 font-mono tabular-nums text-right text-slate-700">
                      {rp.activeBuses}
                    </td>
                    <td
                      className={`py-2.5 font-mono tabular-nums text-right font-semibold ${
                        rp.bunchedCount > 0 ? 'text-red-700' : 'text-slate-600'
                      }`}
                    >
                      {rp.bunchedCount}
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-right text-slate-700">
                      {rp.bunchingExposureVehSec} v·s
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-right font-semibold text-slate-900">
                      {rp.headwayCV}%
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-right text-slate-700">
                      {rp.avgSpeedKmh} km/h
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-right text-amber-700 font-medium">
                      {(rp.avgQFactor * 100).toFixed(1)}%
                    </td>
                    <td className="py-2.5 font-mono tabular-nums text-right text-slate-700">
                      {formatSec(rp.excessWaitSec)}
                    </td>
                    <td
                      className={`py-2.5 font-mono tabular-nums text-right font-semibold ${
                        rp.onTimePct < 60 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {rp.onTimePct}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
        </div>
</div>
    </div>
  );
};
