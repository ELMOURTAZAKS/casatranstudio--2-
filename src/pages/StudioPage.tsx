import React, { useEffect, useState } from 'react';
import { Database, RefreshCw, Server } from 'lucide-react';
import { GtfsSumoStudioView } from '../components/GtfsSumoStudioView';
import { useTransit } from '../context/TransitStreamContext';
import { apiUrl } from '../lib/apiConfig';

interface TelemetryHealth {
  postgres: {
    connected: boolean;
    database: string;
    runsCount: number;
    lastError: string | null;
  };
  mongodb: {
    configured: boolean;
    connected: boolean;
    database: string | null;
    collections: {
      busTelemetry: number;
      stopPassages: number;
      mlPredictionAudits: number;
      operatorActionLogs: number;
    };
    note: string;
  };
}

export const StudioPage: React.FC = () => {
  const { snapshot, runHistory, setSourceMode, refreshSnapshot } = useTransit();
  const [telemetry, setTelemetry] = useState<TelemetryHealth | null>(null);

  const loadHealth = async () => {
    try {
      const res = await fetch(apiUrl('/api/v1/telemetry/status'));
      if (res.ok) {
        setTelemetry(await res.json());
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadHealth();
  }, []);

  if (!snapshot) return null;

  return (
    <div className="h-full overflow-y-auto bg-slate-50">
      <div className="mx-auto max-w-6xl px-6 pt-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              GTFS, Eclipse SUMO &amp; Dual-Database Persistence
            </h1>
            <p className="text-xs text-slate-500">
              Cloud SQL PostgreSQL relational core paired with MongoDB time-series telemetry &amp; operator audit storage
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadHealth()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh DB Status
          </button>
        </div>

        {/* Dual DB Status Strip */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Database className="h-4 w-4 text-blue-600" />
                <span className="text-xs font-bold text-slate-900">
                  Cloud SQL PostgreSQL (us-west1)
                </span>
              </div>
              <span
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                  telemetry?.postgres.connected
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                {telemetry?.postgres.connected ? 'CONNECTED' : 'STANDBY / SYNCING'}
              </span>
            </div>
            <p className="mt-2 text-[11px] text-slate-600">
              Stores routes, stops, GTFS trips, vehicle blocks, fleet assets, users/RBAC, incidents, and{' '}
              <strong className="font-mono tabular-nums">{telemetry?.postgres.runsCount ?? 0}</strong>{' '}
              persisted simulation runs.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Server className="h-4 w-4 text-emerald-600" />
                <span className="text-xs font-bold text-slate-900">
                  MongoDB Telemetry Store
                </span>
              </div>
              <span
                className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                  telemetry?.mongodb.connected
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-slate-200 bg-slate-100 text-slate-700'
                }`}
              >
                {telemetry?.mongodb.connected
                  ? 'CONNECTED'
                  : telemetry?.mongodb.configured
                  ? 'UNREACHABLE'
                  : 'CONFIGURE MONGODB_URI'}
              </span>
            </div>
            <p className="mt-2 text-[11px] text-slate-600">
              {telemetry?.mongodb.connected
                ? `Database ${telemetry.mongodb.database}: ${telemetry.mongodb.collections.busTelemetry} telemetry frames · ${telemetry.mongodb.collections.operatorActionLogs} audit logs.`
                : telemetry?.mongodb.note ||
                  'Set MONGODB_URI in environment variables to persist high-frequency bus telemetry & audit logs.'}
            </p>
          </div>
        </div>
      </div>

      <GtfsSumoStudioView
        routes={snapshot.routes}
        gtfsSourceName={snapshot.config.gtfsSourceName}
        sourceMode={snapshot.config.sourceMode}
        traciStatus={snapshot.traciStatus}
        trafficScenario={snapshot.config.trafficScenario}
        runHistory={runHistory}
        onSetSourceMode={(mode) => void setSourceMode(mode)}
        onGtfsUpdated={refreshSnapshot}
      />
    </div>
  );
};
