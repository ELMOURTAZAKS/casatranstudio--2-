import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, ShieldAlert, Zap } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTransit } from '../context/TransitStreamContext';
import { apiUrl } from '../lib/apiConfig';
import { authFetch } from '../lib/firebase';

interface CorridorPreset {
  id: string;
  name: string;
  defaultSeverity: 'MODERATE' | 'HIGH' | 'CRITICAL';
  routePrefixes: string[];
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

  const loadIncidents = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(apiUrl('/api/v1/incidents'));
      if (res.ok) {
        const data = (await res.json()) as {
          presets: CorridorPreset[];
          incidents: IncidentRow[];
        };
        setPresets(data.presets);
        setIncidents(data.incidents);
        if (data.presets[0]) {
          setSelectedCorridor((prev) => prev || data.presets[0].id);
        }
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadIncidents();
  }, [loadIncidents]);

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
    const res = await authFetch(`/api/v1/incidents/${encodeURIComponent(incidentId)}/resolve`, {
      method: 'POST',
    });
    if (res.ok) {
      await Promise.all([loadIncidents(), refreshSnapshot()]);
      pushNotice('info', 'Incident cleared and SUMO corridor speed limits restored.');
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

          <div className="flex items-center justify-between pt-1">
            <span className="text-xs text-slate-500">
              Active Corridor Incidents:{' '}
              <strong className={activeCount > 0 ? 'text-red-700' : 'text-emerald-700'}>
                {activeCount} active
              </strong>
            </span>
            <button
              type="button"
              disabled={submitting}
              onClick={() => void handleTrigger()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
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
                        <span className="font-semibold text-slate-800">{inc.incidentType}</span> ·{' '}
                        <span className="text-slate-500">{inc.severity}</span>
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
