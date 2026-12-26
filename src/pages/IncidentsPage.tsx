import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldAlert, Zap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { authFetch } from '../lib/firebase';
import { getSeverityColorClass } from '../shared/incidentEffects';

interface CorridorPreset {
  id: string;
  name: string;
  defaultSeverity: 'MODERATE' | 'HIGH' | 'CRITICAL';
  routePrefixes: string[];
}

interface IncidentPreview {
  corridorId: string;
  affectedRouteIds: string[];
  affectedEdgeIds: string[];
  speedScale: number;
}

interface IncidentRow {
  incidentId: string;
  corridorId: string;
  corridorName: string;
  incidentType: string;
  severity: string;
  speedScale: number;
  affectedRouteIds: string[];
  affectedEdgeIds: string[];
  status: string;
  triggeredAt: string;
  resolvedAt: string | null;
}

export const IncidentsPage: React.FC = () => {
  const { permissions, profile } = useAuth();
  const { refreshSnapshot, pushNotice } = useTransit();

  const [presets, setPresets] = useState<CorridorPreset[]>([]);
  const [incidents, setIncidents] = useState<IncidentRow[]>([]);
  const [selectedCorridor, setSelectedCorridor] = useState('BLVD_MOHAMMED_V');
  const [incidentType, setIncidentType] = useState<'BLOCKAGE' | 'SLOWDOWN' | 'SURGE'>('BLOCKAGE');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [preview, setPreview] = useState<IncidentPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewFailed, setPreviewFailed] = useState(false);
  const previewRunRef = useRef(0);

  // Built-in Casablanca corridor presets derived from real ALSA route network
  const CASABLANCA_PRESETS: CorridorPreset[] = [
    { id: 'BLVD_MOHAMMED_V', name: 'Bd Mohammed V / Centre-Ville', defaultSeverity: 'HIGH', routePrefixes: ['CAS_L09', 'CAS_L33'] },
    { id: 'BLVD_FAR', name: 'Avenue des FAR / Casa-Port', defaultSeverity: 'HIGH', routePrefixes: ['CAS_L05', 'CAS_L11'] },
    { id: 'TWIN_CENTER', name: 'Twin Center / Maârif', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L19', 'CAS_L38', 'CAS_L60'] },
    { id: 'OULED_ZIANE', name: 'Gare Ouled Ziane', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L11', 'CAS_L20'] },
    { id: 'SIDI_MOUMEN', name: 'Sidi Moumen / Zone Industrielle', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L90'] },
    { id: 'AIN_SEBAA', name: 'Ain Sebaa / Roches Noires', defaultSeverity: 'HIGH', routePrefixes: ['CAS_L23', 'CAS_L33', 'CAS_L82'] },
    { id: 'CORNICHE', name: 'Corniche Ain Diab', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L05', 'CAS_L50'] },
    { id: 'PLACE_CONCORDE', name: 'Place de la Concorde', defaultSeverity: 'CRITICAL', routePrefixes: ['CAS_L11', 'CAS_L33', 'CAS_L55'] },
    { id: 'MOHAMMEDIA_RTE', name: 'Route Mohammedia / L900', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L900'] },
    { id: 'LISSASFA', name: 'Lissasfa / Dar Bouazza', defaultSeverity: 'MODERATE', routePrefixes: ['CAS_L16', 'CAS_L50'] },
  ];

  const loadIncidents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await authFetch('/api/v1/incidents');
      if (res.ok) {
        const data = (await res.json()) as {
          presets?: CorridorPreset[];
          incidents: IncidentRow[];
        };
        // Use embedded presets since Spring doesn't return them
        const derivedPresets = data.presets?.length ? data.presets : CASABLANCA_PRESETS;
        setPresets(derivedPresets);
        setIncidents(data.incidents ?? []);
        if (derivedPresets[0]) {
          setSelectedCorridor((prev) => prev || derivedPresets[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIncidents();
  }, [loadIncidents]);

  // Pre-trigger preview (task 6.4, ui-ux-hardening): refetch whenever the
  // target corridor or disruption class changes; a missing or failed preview
  // gates the Trigger control.
  useEffect(() => {
    const run = ++previewRunRef.current;
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewFailed(false);
    authFetch(
      `/api/v1/incidents/corridors/${encodeURIComponent(
        selectedCorridor,
      )}/preview?incidentType=${incidentType}`,
    )
      .then(async (res) => {
        if (cancelled || run !== previewRunRef.current) return;
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as IncidentPreview;
        if (!Array.isArray(data.affectedRouteIds) || !Array.isArray(data.affectedEdgeIds)) {
          throw new Error('Malformed preview payload.');
        }
        setPreview(data);
        setPreviewLoading(false);
      })
      .catch(() => {
        if (cancelled || run !== previewRunRef.current) return;
        setPreview(null);
        setPreviewFailed(true);
        setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedCorridor, incidentType]);

  const selectedCorridorName =
    presets.find((c) => c.id === selectedCorridor)?.name ?? selectedCorridor;

  const handleTrigger = async () => {
    if (!permissions.canTriggerIncident) {
      pushNotice(
        'warning',
        profile
          ? `Role ${profile.role} cannot trigger corridor incidents (Dispatcher or Admin required).`
          : 'Sign in with Google to trigger live SUMO corridor incidents.'
      );
      return;
    }
    setSubmitting(true);
    try {
      const res = await authFetch('/api/v1/incidents', {
        method: 'POST',
        body: JSON.stringify({ corridorId: selectedCorridor, incidentType }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to trigger incident.');
      await Promise.all([loadIncidents(), refreshSnapshot()]);
      pushNotice('info', `Incident triggered on ${selectedCorridorName}`, 'operational');
      pushNotice(
        'warning',
        `Incident throttled ${data.affectedEdgeIds?.length ?? 0} SUMO edges across ${
          data.affectedRouteIds?.join(', ') || selectedCorridor
        }.`
      );
    } catch (err) {
      pushNotice('error', err instanceof Error ? err.message : 'Failed to trigger incident.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResolve = async (incidentId: string) => {
    if (!permissions.canTriggerIncident) {
      pushNotice('warning', 'Sign in with Google as Dispatcher or Admin to resolve incidents.');
      return;
    }
    try {
      const res = await authFetch(
        `/api/v1/incidents/${encodeURIComponent(incidentId)}/resolve`,
        { method: 'POST' },
      );
      if (res.ok) {
        // Optimistic update (task 6.4): flip the row to RESOLVED immediately,
        // then confirm with a full reload.
        setIncidents((prev) =>
          prev.map((row) =>
            row.incidentId === incidentId
              ? { ...row, status: 'RESOLVED', resolvedAt: new Date().toISOString() }
              : row,
          ),
        );
        const resolvedRow = incidents.find((row) => row.incidentId === incidentId);
        pushNotice(
          'info',
          `Incident on ${resolvedRow?.corridorName ?? 'corridor'} resolved`,
          'operational',
        );
        await Promise.all([loadIncidents(), refreshSnapshot()]);
      } else {
        pushNotice(
          'error',
          'Failed to resolve incident — corridor remains throttled.',
        );
      }
    } catch {
      pushNotice('error', 'Resolve request could not reach the backend — incident stays ACTIVE.');
    }
  };

  const activeCount = incidents.filter((i) => i.status === 'ACTIVE').length;

  return (
    <div className="h-full overflow-y-auto bg-slate-50 p-6 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold tracking-tight text-slate-900">
              Corridor Incident &amp; Disruption Management
            </h1>
            <p className="text-xs text-slate-500">
              Inject targeted road edge throttles into Eclipse SUMO, track PostgreSQL incident history, and restore nominal link speeds
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadIncidents()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Log
          </button>
        </div>

        {/* Trigger Panel */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
              <ShieldAlert className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Dispatch Targeted Corridor Obstruction
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Select a Casablanca arterial corridor and disruption class to throttle SUMO road edges and trigger bus holding responses.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Target Casablanca Corridor
              </label>
              <select
                value={selectedCorridor}
                onChange={(e) => setSelectedCorridor(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
              >
                {presets.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.defaultSeverity})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">
                Disruption Type
              </label>
              <select
                value={incidentType}
                onChange={(e) =>
                  setIncidentType(e.target.value as 'BLOCKAGE' | 'SLOWDOWN' | 'SURGE')
                }
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
              >
                <option value="BLOCKAGE">Lane Blockage / Collision (25% edge speed)</option>
                <option value="SLOWDOWN">Weather / Bottleneck Slowdown (48% speed)</option>
                <option value="SURGE">Hub Event Surge Drag (62% speed)</option>
              </select>
            </div>
          </div>

          {/* Pre-trigger preview panel (task 6.4): affected routes, SUMO edge
              count, and resulting speed scale; missing/failed previews gate
              the Trigger control. */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
            {previewLoading || previewFailed || !preview ? (
              <p className="text-xs font-semibold text-slate-500">
                Preview unavailable — trigger gated
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Lines affected:
                  </span>
                  {preview.affectedRouteIds.map((routeId) => (
                    <span
                      key={routeId}
                      className="rounded-md border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700"
                    >
                      {routeId}
                    </span>
                  ))}
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-700">
                  <span>
                    SUMO edges throttled:{' '}
                    <strong className="font-semibold tabular-nums">
                      {preview.affectedEdgeIds.length}
                    </strong>
                  </span>
                  <span>
                    Edge speed after incident:{' '}
                    <strong className="font-semibold tabular-nums">
                      {Math.round(preview.speedScale * 100)}% of normal
                    </strong>
                  </span>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-slate-500">
              Active Corridor Incidents:{' '}
              <strong className={activeCount > 0 ? 'text-red-700' : 'text-emerald-700'}>
                {activeCount} active
              </strong>
            </span>
            <button
              type="button"
              disabled={submitting || previewLoading || previewFailed || !preview}
              onClick={() => void handleTrigger()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
            >
              <Zap className="h-3.5 w-3.5 text-amber-400" />
              {submitting ? 'Throttling SUMO Edges…' : 'Trigger Corridor Incident'}
            </button>
          </div>
        </div>

        {/* Persisted Incident Table */}
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <h2 className="text-sm font-semibold text-slate-900 mb-3">
            Recorded Incidents (Cloud SQL PostgreSQL · {incidents.length})
          </h2>
          {incidents.length === 0 ? (
            <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-xs text-slate-500">
              No corridor incidents triggered yet. All Casablanca corridors are operating at baseline speed limits.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500">
                    <th className="py-2 font-medium">Corridor</th>
                    <th className="py-2 font-medium">Type / Severity</th>
                    <th className="py-2 font-medium">Affected Lines</th>
                    <th className="py-2 font-medium text-right">Speed Scale</th>
                    <th className="py-2 font-medium">Status</th>
                    <th className="py-2 font-medium text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {incidents.map((inc) => (
                    <tr key={inc.incidentId}>
                      <td className="py-2.5">
                        <div className="font-semibold text-slate-900">{inc.corridorName}</div>
                        <div className="text-[11px] font-mono text-slate-400">
                          {new Date(inc.triggeredAt).toLocaleString()}
                        </div>
                      </td>
                      <td className="py-2.5">
                        <div className="font-semibold text-slate-800">{inc.incidentType}</div>
                        <span
                          className={`mt-0.5 inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold ${getSeverityColorClass(
                            inc.severity,
                          )}`}
                        >
                          {inc.severity}
                        </span>
                      </td>
                      <td className="py-2.5 font-mono text-[11px] text-slate-700">
                        {inc.affectedRouteIds.join(', ')} ({inc.affectedEdgeIds.length} edges)
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums font-semibold">
                        {Math.round(inc.speedScale * 100)}%
                      </td>
                      <td className="py-2.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold ${
                            inc.status === 'ACTIVE'
                              ? 'border-red-200 bg-red-50 text-red-700'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          {inc.status}
                        </span>
                      </td>
                      <td className="py-2.5 text-right">
                        {inc.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => void handleResolve(inc.incidentId)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
                          >
                            <CheckCircle2 className="h-3 w-3 text-emerald-600" />
                            Resolve
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Cleared</span>
                        )}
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
