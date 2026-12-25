import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Download, RotateCcw, Upload, Cable, CheckCircle2, AlertCircle, AlertTriangle, Database, Trash2, RefreshCw, Play, Square } from 'lucide-react';
import { apiUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';
import type { SimSourceMode, TraciBridgeStatus, TrafficScenario, TransitRoute } from '../shared/types';
import { formatSec } from './BusInspectorDrawer';

interface EmbeddedSumoStatus {
  installed: boolean;
  running: boolean;
  pid: number | null;
  sumoVersion: string | null;
  step: number;
  activeVehicles: number;
  lastError: string | null;
}

interface GtfsSumoStudioViewProps {
  routes: TransitRoute[];
  gtfsSourceName: string;
  sourceMode: SimSourceMode;
  traciStatus: TraciBridgeStatus;
  trafficScenario: TrafficScenario;
  runHistory?: any[];
  onSetSourceMode: (mode: SimSourceMode) => void;
  onGtfsUpdated: () => Promise<void>;
}

interface BackendRunRecord {
  /** Canonical `/api/v1/telemetry/runs` field names (contract fixture). */
  runId?: string;
  startedAt?: string;
  bunchedPairsCount?: number;
  headwayCVPct?: number;
  /* Legacy Preview Runtime field names, tolerated for degraded preview mode. */
  id?: string;
  simClockBaseSec?: number;
  elapsedSimSec?: number;
  scenario?: string;
  demandRegime?: string;
  totalBuses?: number;
  bunchedCount?: number;
  headwayCv?: number;
  avgExcessWaitSec?: number;
  onTimePct?: number;
  createdAt?: string;
}

export const GtfsSumoStudioView: React.FC<GtfsSumoStudioViewProps> = ({
  routes,
  gtfsSourceName,
  sourceMode,
  traciStatus,
  trafficScenario,
  runHistory = [],
  onSetSourceMode,
  onGtfsUpdated,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [backendRuns, setBackendRuns] = useState<BackendRunRecord[]>([]);
  const [dbStatusLabel, setDbStatusLabel] = useState<string>('Checking persistence...');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [sumoStatus, setSumoStatus] = useState<EmbeddedSumoStatus | null>(null);
  const [sumoBusy, setSumoBusy] = useState(false);

  const [localHistory, setLocalHistory] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('casabus_run_history');
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  const fetchSumoStatus = useCallback(async () => {
    try {
      const res = await fetch(apiUrl('/api/v1/sumo/status'));
      if (res.ok) {
        setSumoStatus(await res.json());
      }
    } catch {
      // ignore
    }
  }, []);

  const handleToggleSumo = async () => {
    if (!sumoStatus) return;
    setSumoBusy(true);
    try {
      const endpoint = sumoStatus.running ? '/api/v1/sumo/stop' : '/api/v1/sumo/start';
      const res = await authFetch(endpoint, { method: 'POST' });
      const data = await res.json();
      if (!res.ok) {
        setStatusMsg({ type: 'err', text: data.error || 'Dispatcher or Admin sign-in required.' });
        return;
      }
      if (data.status) {
        setSumoStatus(data.status);
      }
      await onGtfsUpdated();
    } finally {
      setSumoBusy(false);
    }
  };

  const fetchBackendHistory = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const [runsRes, statusRes] = await Promise.all([
        authFetch('/api/v1/telemetry/runs'),
        fetch(apiUrl('/api/v1/telemetry/status')),
      ]);
      if (runsRes.ok) {
        const runsData = await runsRes.json();
        if (Array.isArray(runsData)) {
          setBackendRuns(runsData);
        }
      }
      if (statusRes.ok) {
        const st = await statusRes.json();
        const backendHeader = statusRes.headers.get('x-casabus-backend');
        if (st.relationalStore || st.telemetryStore) {
          // Canonical `/api/v1/telemetry/status` payload: explicit store connectivity blocks.
          const relationalUp = Boolean(st.relationalStore?.connected);
          const telemetryUp = Boolean(st.telemetryStore?.connected);
          setDbStatusLabel(
            relationalUp && telemetryUp
              ? 'PostgreSQL + MongoDB via Spring Boot Orchestrator'
              : relationalUp
              ? 'PostgreSQL via Spring Boot (telemetry store degraded)'
              : 'Broadcasting live (relational store disconnected)'
          );
        } else if (
          backendHeader === 'spring-boot' ||
          st.springConnected ||
          st.database?.includes('PostgreSQL') ||
          st.database === 'MongoDB'
        ) {
          setDbStatusLabel(`${st.database || 'PostgreSQL + MongoDB'} via Spring Boot`);
        } else {
          setDbStatusLabel(st.database || 'SQLite (data/casabus.db)');
        }
      }
    } catch {
      setDbStatusLabel('Browser Local Cache');
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void fetchBackendHistory();
    void fetchSumoStatus();
    const id = window.setInterval(() => {
      void fetchBackendHistory();
      void fetchSumoStatus();
    }, 3000);
    return () => window.clearInterval(id);
  }, [fetchBackendHistory, fetchSumoStatus]);

  const normalizedRuns =
    backendRuns.length > 0
      ? backendRuns.map((r) => ({
          id: r.runId ?? r.id ?? `RUN-${Date.now()}`,
          timestamp: Date.parse(r.startedAt ?? r.createdAt ?? '') || Date.now(),
          runLabel: (r.runId ?? r.id ?? '').startsWith('LOCAL_')
            ? `RUN-${r.simClockBaseSec ?? 0}`
            : (r.runId ?? r.id ?? '').slice(-8).toUpperCase(),
          scenario: r.scenario ?? 'NORMAL_FLOW',
          timeSec: r.elapsedSimSec ?? 0,
          totalBuses: r.totalBuses ?? 96,
          bunchedCount: r.bunchedPairsCount ?? r.bunchedCount ?? 0,
          headwayCV: r.headwayCVPct ?? r.headwayCv ?? 0,
          avgExcessWaitSec: r.avgExcessWaitSec ?? 0,
          onTimePct: r.onTimePct ?? 85,
        }))
      : (runHistory && runHistory.length > 0 ? runHistory : localHistory).map((entry: any) => ({
          id: `${entry.runId}-${entry.timestamp}`,
          timestamp: entry.timestamp ?? Date.now(),
          runLabel: `RUN-${entry.runId ?? 0}`,
          scenario: entry.scenario ?? 'LIVE',
          timeSec: entry.timeSec ?? 0,
          totalBuses: entry.kpis?.totalBuses ?? 96,
          bunchedCount: entry.kpis?.bunchedPairsCount ?? 0,
          headwayCV: entry.kpis?.headwayCV ?? 0,
          avgExcessWaitSec: entry.kpis?.avgExcessWaitSec ?? 0,
          onTimePct: entry.kpis?.onTimePct ?? 85,
        }));

  const handleClearHistory = async () => {
    try {
      const res = await authFetch('/api/v1/telemetry/runs', { method: 'DELETE' });
      if (!res.ok) {
        const d = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMsg({ type: 'err', text: d.error || 'Admin sign-in required to clear history.' });
        return;
      }
      setBackendRuns([]);
      localStorage.removeItem('casabus_run_history');
      setLocalHistory([]);
    } catch {
      // ignore
    }
  };

  const handleExportHistory = () => {
    if (normalizedRuns.length === 0) return;
    const blob = new Blob([JSON.stringify(normalizedRuns, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `casabus-run-history-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setUploading(true);
    setStatusMsg(null);

    try {
      const filesPayload: Record<string, string> = {};
      for (const file of Array.from(fileList)) {
        if (file.name.toLowerCase().endsWith('.zip')) {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let binary = '';
          for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
          }
          filesPayload[file.name] = btoa(binary);
        } else {
          filesPayload[file.name] = await file.text();
        }
      }

      const res = await authFetch('/api/v1/gtfs/import', {
        method: 'POST',
        body: JSON.stringify({
          files: filesPayload,
          sourceName: fileList.length === 1 ? fileList[0].name : 'Uploaded GTFS Feed',
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to import GTFS feed.');
      }
      await onGtfsUpdated();
      setStatusMsg({
        type: 'ok',
        text: `Imported ${data.routesLoaded} active routes (${data.totalRoutesInFeed} in feed).${
          data.warnings?.length ? ` ${data.warnings.join(' ')}` : ''
        }`,
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'GTFS import failed.',
      });
    } finally {
      setUploading(false);
    }
  };

  const handleRestoreCasablanca = async () => {
    setUploading(true);
    setStatusMsg(null);
    try {
      const res = await authFetch('/api/v1/gtfs/reset-casablanca', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error || 'Admin sign-in required to reset GTFS routes.');
      await onGtfsUpdated();
      setStatusMsg({
        type: 'ok',
        text: 'Restored pre-loaded Casablanca Alsa corridors (20 lines: L05–L900 snapped to Casablanca roads).',
      });
    } catch (err) {
      setStatusMsg({
        type: 'err',
        text: err instanceof Error ? err.message : 'Reset failed.',
      });
    } finally {
      setUploading(false);
    }
  };

  const wsBridgeUrl =
    typeof window !== 'undefined'
      ? `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws/traci`
      : 'ws://localhost:3000/ws/traci';

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6">
      <div className="mx-auto max-w-6xl space-y-6">
        {/* GTFS Importer & Network Inventory */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  Casablanca GTFS Network Loader
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Active Feed: <strong className="text-slate-800">{gtfsSourceName}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={handleRestoreCasablanca}
                disabled={uploading}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Restore Casabus
              </button>
            </div>

            <div className="mt-4 rounded-lg border border-dashed border-slate-300 bg-slate-50 p-5 text-center">
              <Upload className="mx-auto h-6 w-6 text-slate-400" />
              <p className="mt-2 text-xs font-medium text-slate-800">
                Upload GTFS <span className="tabular-nums">.zip</span> archive or{' '}
                <span className="tabular-nums">routes.txt, stops.txt, trips.txt, stop_times.txt, shapes.txt</span>
              </p>
              <p className="mt-1 text-[11px] text-slate-500">
                Compatible with CasaTransport-GTFS / Mobility Database Casabus exports
              </p>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".zip,.txt,.csv"
                className="hidden"
                onChange={(e) => handleFilesSelected(e.target.files)}
              />
              <div className="mt-3 flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={uploading}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {uploading ? 'Parsing GTFS...' : 'Select GTFS Files'}
                </button>
                <a
                  href="/api/gtfs/export"
                  download="casablanca-gtfs.zip"
                  className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export GTFS (.zip)
                </a>
              </div>
            </div>

            {statusMsg && (
              <div
                className={`mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                  statusMsg.type === 'ok'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {statusMsg.type === 'ok' ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <span>{statusMsg.text}</span>
              </div>
            )}
          </div>

          {/* SUMO & TraCI Bridge Panel */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-slate-900">
                  SUMO & TraCI Bridge Configuration
                </h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Run canonical SUMO-Graph physics or auto-sync live 96-bus SUMO TraCI frames
                </p>
              </div>
              <a
                href="/api/sumo/export"
                download="casabus-sumo-scenario.zip"
                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Export SUMO Bundle
              </a>
            </div>

            <div className="mt-4">
              <div className="text-xs font-medium text-slate-700 mb-1.5">
                Active Simulation Data Source (Auto-switches when TraCI connects)
              </div>
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => onSetSourceMode('INTERNAL_PHYSICS')}
                  className={`rounded-md px-3 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                    sourceMode === 'INTERNAL_PHYSICS'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Internal Physics (Standalone)
                </button>
                <button
                  type="button"
                  onClick={() => onSetSourceMode('EXTERNAL_TRACI')}
                  disabled={sourceMode === 'INTERNAL_PHYSICS' && !traciStatus.connected}
                  title={
                    sourceMode === 'INTERNAL_PHYSICS' && !traciStatus.connected
                      ? 'Connect the SUMO bridge first (python scripts/traci_mqtt_bridge.py ...)'
                      : undefined
                  }
                  className={`rounded-md px-3 py-2 text-xs font-semibold transition-colors ${
                    sourceMode === 'EXTERNAL_TRACI'
                      ? 'bg-white text-slate-900 shadow-sm cursor-pointer'
                      : !traciStatus.connected
                      ? 'cursor-not-allowed opacity-50 text-slate-400'
                      : 'cursor-pointer text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {traciStatus.connected
                    ? `SUMO TraCI Bridge (${traciStatus.mappedVehicles} vehicles)`
                    : 'SUMO TraCI Bridge'}
                </button>
              </div>
            </div>

            <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900 block">
                    Embedded Eclipse SUMO Engine
                  </span>
                  <span className="text-[11px] text-slate-500">
                    {sumoStatus?.installed
                      ? `${sumoStatus.sumoVersion || 'Eclipse SUMO'} · ${
                          sumoStatus.running
                            ? `Running (PID ${sumoStatus.pid}, ${sumoStatus.activeVehicles} buses)`
                            : 'Stopped'
                        }`
                      : 'Detecting SUMO binary...'}
                  </span>
                </div>
                {sumoStatus?.installed && (
                  <button
                    type="button"
                    onClick={() => void handleToggleSumo()}
                    disabled={sumoBusy}
                    className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                      sumoStatus.running
                        ? 'border border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                        : 'bg-blue-600 text-white hover:bg-blue-700'
                    }`}
                  >
                    {sumoStatus.running ? (
                      <>
                        <Square className="h-3 w-3" />
                        Stop SUMO
                      </>
                    ) : (
                      <>
                        <Play className="h-3 w-3" />
                        Start SUMO
                      </>
                    )}
                  </button>
                )}
              </div>
              {sumoStatus?.lastError && (
                <div className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] text-red-700">
                  {sumoStatus.lastError}
                </div>
              )}
            </div>

            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                  <Cable className="h-3.5 w-3.5 text-slate-500" />
                  TraCI Bridge Status
                </span>
                <span
                  className={`font-semibold ${
                    traciStatus.connected ? 'text-emerald-700' : 'text-slate-600'
                  }`}
                >
                  {traciStatus.connected ? 'Connected (Live Sync)' : 'Waiting for TraCI Client'}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>WebSocket Endpoint</span>
                <span className="tabular-nums text-[11px] font-medium text-slate-800">
                  {wsBridgeUrl}
                </span>
              </div>
              <div className="flex items-center justify-between text-slate-600">
                <span>SUMO Step / Mapped Vehicles</span>
                <span className="tabular-nums font-medium text-slate-800">
                  Step {traciStatus.sumoStep} · {traciStatus.mappedVehicles} vehicles
                </span>
              </div>
              {traciStatus.connected && traciStatus.lastCommandAck && (
                <div className="flex items-center justify-between text-slate-600">
                  <span>Last SUMO Sync</span>
                  <span className="tabular-nums text-[11px] font-medium text-emerald-700 truncate max-w-[260px]">
                    {traciStatus.lastCommandAck}
                  </span>
                </div>
              )}
            </div>

            {/* Task 8.4: Scenario out-of-sync warning badge */}
            {sourceMode === 'EXTERNAL_TRACI' &&
              traciStatus.syncedScenario !== undefined &&
              traciStatus.syncedScenario !== trafficScenario && (
                <div className="mt-2 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5 text-amber-600" />
                  <span>
                    Scenario out of sync: SUMO running{' '}
                    <strong className="font-semibold">{traciStatus.syncedScenario}</strong>, console
                    set to{' '}
                    <strong className="font-semibold">{trafficScenario}</strong>
                  </span>
                </div>
              )}

            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-900 p-3 text-[11px] text-slate-200 font-mono overflow-x-auto space-y-1">
              <div>netconvert --node-files=casabus.nod.xml --edge-files=casabus.edg.xml --connection-files=casabus.con.xml --proj.utm=true --junctions.join=true --junctions.join-dist=25 -o casabus.net.xml</div>
              <div>python3 scripts/run_live_sumo.py --cfg casabus_traci.sumocfg --net casabus.net.xml --fleet casabus_fleet.json</div>
            </div>
            <p className="mt-2 text-[11px] text-slate-500">
              Exported bundle includes WGS84-to-UTM Zone 29N (<span className="font-mono">EPSG:32629</span>) bidirectional corridor edges, turnaround connections, and <span className="font-mono">casabus_fleet.json</span> (continuous 96-bus looping across 20 lines).
            </p>
          </div>
        </div>

        {/* Active GTFS Route Table */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            Active GTFS Corridors ({routes.length} routes loaded)
          </h3>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 font-medium">Line</th>
                  <th className="py-2 font-medium">Corridor Name</th>
                  <th className="py-2 font-medium text-right">Stops</th>
                  <th className="py-2 font-medium text-right">Length</th>
                  <th className="py-2 font-medium text-right">Target Headway</th>
                  <th className="py-2 font-medium text-right">Base Speed</th>
                  <th className="py-2 font-medium text-right">Waiting Pax</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {routes.map((r) => {
                  const waitingTotal = r.stops.reduce((s, st) => s + st.waitingPassengers, 0);
                  return (
                    <tr key={r.routeId}>
                      <td className="py-2.5">
                        <span
                          className="inline-flex h-5 min-w-[36px] items-center justify-center rounded px-1.5 text-[11px] font-bold text-white"
                          style={{ backgroundColor: r.color }}
                        >
                          {r.shortName}
                        </span>
                      </td>
                      <td className="py-2.5 font-medium text-slate-900">{r.longName}</td>
                      <td className="py-2.5 tabular-nums text-right text-slate-700">
                        {r.stops.length}
                      </td>
                      <td className="py-2.5 tabular-nums text-right text-slate-700">
                        {(r.totalLengthMeters / 1000).toFixed(1)} km
                      </td>
                      <td className="py-2.5 tabular-nums text-right text-slate-700">
                        {formatSec(r.scheduledHeadwaySec)}
                      </td>
                      <td className="py-2.5 tabular-nums text-right text-slate-700">
                        {r.baseSpeedKmh} km/h
                      </td>
                      <td className="py-2.5 tabular-nums text-right font-semibold text-slate-900">
                        {waitingTotal}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Historical Simulation Runs & Persistence Audit */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Database className="h-4 w-4 text-blue-600" />
                <h3 className="text-sm font-semibold text-slate-900">
                  Historical Simulation Runs &amp; Persistence Audit
                </h3>
                <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                  {dbStatusLabel}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                Throttled 10s simulation snapshots archived without resetting ({normalizedRuns.length} records).
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void fetchBackendHistory()}
                disabled={loadingHistory}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loadingHistory ? 'animate-spin' : ''}`} />
                Refresh
              </button>
              <button
                type="button"
                onClick={handleExportHistory}
                disabled={normalizedRuns.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" />
                Export History (JSON)
              </button>
              <button
                type="button"
                onClick={() => void handleClearHistory()}
                disabled={normalizedRuns.length === 0}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
                title="Clear persisted run history"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear
              </button>
            </div>
          </div>

          {normalizedRuns.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-xs text-slate-500">
              No historical snapshots recorded yet. Every 10 simulated seconds, a snapshot is persisted automatically.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Recorded At</th>
                    <th className="py-2 font-medium">Snapshot</th>
                    <th className="py-2 font-medium">Scenario</th>
                    <th className="py-2 font-medium text-right">Elapsed</th>
                    <th className="py-2 font-medium text-right">Buses</th>
                    <th className="py-2 font-medium text-right">Bunched</th>
                    <th className="py-2 font-medium text-right">Headway CV</th>
                    <th className="py-2 font-medium text-right">Excess Wait</th>
                    <th className="py-2 font-medium text-right">Regularity</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {normalizedRuns.map((entry, idx) => (
                    <tr key={`${entry.id || idx}-${entry.timestamp}`} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2 text-slate-700 font-mono tabular-nums">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </td>
                      <td className="py-2 text-slate-600 font-mono text-[11px]">
                        {entry.runLabel}
                      </td>
                      <td className="py-2 text-slate-600 text-[11px]">
                        {entry.scenario}
                      </td>
                      <td className="py-2 tabular-nums text-right text-slate-700">
                        {formatSec(entry.timeSec || 0)}
                      </td>
                      <td className="py-2 tabular-nums text-right text-slate-700">
                        {entry.totalBuses}
                      </td>
                      <td className={`py-2 tabular-nums text-right font-semibold ${
                        entry.bunchedCount > 0 ? 'text-red-700' : 'text-emerald-700'
                      }`}>
                        {entry.bunchedCount}
                      </td>
                      <td className="py-2 tabular-nums text-right font-semibold text-slate-900">
                        {entry.headwayCV}%
                      </td>
                      <td className="py-2 tabular-nums text-right text-slate-700">
                        {formatSec(entry.avgExcessWaitSec)}
                      </td>
                      <td className="py-2 tabular-nums text-right font-semibold text-emerald-700">
                        {entry.onTimePct}%
                      </td>
                    </tr>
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
