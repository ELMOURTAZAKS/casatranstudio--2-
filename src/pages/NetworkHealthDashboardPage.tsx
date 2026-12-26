import React, { useEffect, useState } from 'react';
import { useTransit } from '../context/TransitStreamContext';
import { authFetch } from '../lib/firebase';
import {
  deriveNetworkHealth,
  type NetworkHealthInput,
  type NetworkHealthSummary,
} from '../shared/networkHealth';

// ---------------------------------------------------------------------------
// Polling intervals
// ---------------------------------------------------------------------------
const POLL_MS = 5_000;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function relativeTime(isoString: string | null): string {
  if (!isoString) return '—';
  const diff = Math.floor((Date.now() - new Date(isoString).getTime()) / 1_000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3_600) return `${Math.floor(diff / 60)}m ago`;
  return `${Math.floor(diff / 3_600)}h ago`;
}

function StatusDot({ ok }: { ok: boolean | null }) {
  if (ok === null) {
    return <span className="inline-block h-2 w-2 rounded-full bg-slate-300" title="Unknown" />;
  }
  return (
    <span
      className={`inline-block h-2 w-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-red-500'}`}
      title={ok ? 'Connected' : 'Disconnected'}
    />
  );
}

// ---------------------------------------------------------------------------
// StatCard
// ---------------------------------------------------------------------------

interface StatCardProps {
  label: string;
  value: React.ReactNode;
}

function StatCard({ label, value }: StatCardProps) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <div className="text-xs text-slate-500">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-slate-900">{value}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Section header
// ---------------------------------------------------------------------------

function SectionHeading({ title }: { title: string }) {
  return (
    <h2 className="text-xs font-semibold uppercase tracking-widest text-slate-400">{title}</h2>
  );
}

// ---------------------------------------------------------------------------
// NetworkHealthDashboardPage
// ---------------------------------------------------------------------------

type IncidentPayload = { status: string; affectedRouteIds?: string[] };
type SumoStatusPayload = NetworkHealthInput['sumoStatus'];
type TelemetryStatusPayload = NetworkHealthInput['telemetryStatus'];

export const NetworkHealthDashboardPage: React.FC = () => {
  const { snapshot } = useTransit();

  const [incidents, setIncidents] = useState<IncidentPayload[]>([]);
  const [sumoStatus, setSumoStatus] = useState<SumoStatusPayload>(null);
  const [telemetryStatus, setTelemetryStatus] = useState<TelemetryStatusPayload>(null);

  // Poll the three auxiliary endpoints every 5 s.
  useEffect(() => {
    let alive = true;

    async function fetchAll() {
      try {
        const incRes = await authFetch('/api/v1/incidents');
        if (alive && incRes.ok) {
          const data = (await incRes.json()) as { incidents?: IncidentPayload[] };
          setIncidents(Array.isArray(data.incidents) ? data.incidents : []);
        }
      } catch {
        // tolerate network failures — stale data stays in state
      }

      try {
        const sumoRes = await fetch('/api/v1/sumo/status');
        if (alive && sumoRes.ok) {
          const data = (await sumoRes.json()) as SumoStatusPayload;
          setSumoStatus(data);
        }
      } catch {
        // tolerate
      }

      try {
        const telRes = await fetch('/api/v1/telemetry/status');
        if (alive && telRes.ok) {
          const data = (await telRes.json()) as TelemetryStatusPayload;
          setTelemetryStatus(data);
        }
      } catch {
        // tolerate
      }
    }

    void fetchAll();
    const id = setInterval(() => void fetchAll(), POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  const health: NetworkHealthSummary = deriveNetworkHealth({
    snapshot,
    incidents,
    sumoStatus,
    telemetryStatus,
  });

  // ---------------------------------------------------------------------------
  // Derived display values
  // ---------------------------------------------------------------------------

  const bunchedValue = (
    <span className={health.bunchedPairCount > 0 ? 'text-red-600' : undefined}>
      {health.bunchedPairCount}
    </span>
  );

  const headwayValue = (
    <span className={health.headwayCvPct > 25 ? 'text-amber-600' : undefined}>
      {health.headwayCvPct.toFixed(1)}%
    </span>
  );

  const incidentValue = (
    <span className={health.activeIncidentCount > 0 ? 'text-amber-600' : undefined}>
      {health.activeIncidentCount}
    </span>
  );

  const sumoConnectedValue = (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot ok={health.sumoConnected} />
      {health.sumoConnected === null ? 'Unknown' : health.sumoConnected ? 'Yes' : 'No'}
    </span>
  );

  const springValue = (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot ok={health.springConnected} />
      {health.springConnected === null ? 'Unknown' : health.springConnected ? 'OK' : 'Down'}
    </span>
  );

  const postgresValue = (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot ok={health.postgresConnected} />
      {health.postgresConnected === null ? 'Unknown' : health.postgresConnected ? 'OK' : 'Down'}
    </span>
  );

  const mongoValue = (
    <span className="inline-flex items-center gap-1.5">
      <StatusDot ok={health.mongoConnected} />
      {health.mongoConnected === null ? 'Unknown' : health.mongoConnected ? 'OK' : 'Down'}
    </span>
  );

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-5">
        {/* Page title */}
        <div>
          <h1 className="text-base font-bold text-slate-900">Network Health Dashboard</h1>
          <p className="mt-0.5 text-xs text-slate-500">
            Live snapshot · polls every 5 s
          </p>
        </div>

        {/* ── NETWORK ─────────────────────────────────────────────────── */}
        <section className="space-y-3">
          <SectionHeading title="Network" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Active Buses" value={health.activeBusCount} />
            <StatCard label="Bunched Pairs" value={bunchedValue} />
            <StatCard label="Headway CV" value={headwayValue} />
            <StatCard label="Active Holds" value={health.activeHoldsCount} />
            <StatCard label="Active Incidents" value={incidentValue} />
            <StatCard label="Affected Routes" value={health.affectedRouteCount} />
          </div>
        </section>

        {/* ── SUMO ────────────────────────────────────────────────────── */}
        <section className="space-y-3">
          <SectionHeading title="SUMO" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <StatCard
              label="Source Mode"
              value={
                <span className="text-sm font-semibold tracking-tight">
                  {health.sourceMode ?? '—'}
                </span>
              }
            />
            <StatCard label="SUMO Connected" value={sumoConnectedValue} />
            <StatCard
              label="SUMO Vehicles"
              value={health.sumoVehicleCount ?? '—'}
            />
          </div>
        </section>

        {/* ── DATA ────────────────────────────────────────────────────── */}
        <section className="space-y-3">
          <SectionHeading title="Data" />
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <StatCard label="Spring API" value={springValue} />
            <StatCard label="PostgreSQL" value={postgresValue} />
            <StatCard label="MongoDB" value={mongoValue} />
            <StatCard
              label="Telemetry Docs"
              value={health.telemetryDocCount ?? '—'}
            />
            <StatCard label="Runs" value={health.runCount ?? '—'} />
            <StatCard
              label="Last Snapshot"
              value={
                <span className="text-sm font-semibold">
                  {relativeTime(health.lastSnapshotAt)}
                </span>
              }
            />
          </div>
        </section>
      </div>
    </div>
  );
};
