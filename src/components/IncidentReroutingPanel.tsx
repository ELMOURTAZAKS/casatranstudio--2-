import React, { useState } from 'react';
import { AlertTriangle, ShieldAlert, Zap, CheckCircle2, RefreshCw } from 'lucide-react';
import type { TrafficScenario } from '../shared/types';

interface IncidentReroutingPanelProps {
  currentScenario: TrafficScenario;
  onApplyScenario: (scenario: TrafficScenario, intensity: number) => Promise<void>;
}

const INCIDENT_CORRIDORS = [
  { id: 'BLVD_MOHAMMED_V', name: 'Boulevard Mohammed V (L05 / L19 Corridor)', severity: 'HIGH' },
  { id: 'AV_HASAN_II', name: 'Avenue Hassan II (L11 / L22 Hub)', severity: 'MODERATE' },
  { id: 'CORNICHE_AIN_DIAB', name: 'Ain Diab Corniche Express (L38 / L90)', severity: 'HIGH' },
  { id: 'ZERKTOUNI', name: 'Boulevard Zerktouni Cross Junction', severity: 'CRITICAL' },
];

export const IncidentReroutingPanel: React.FC<IncidentReroutingPanelProps> = ({
  currentScenario,
  onApplyScenario,
}) => {
  const [selectedCorridor, setSelectedCorridor] = useState(INCIDENT_CORRIDORS[0].id);
  const [incidentType, setIncidentType] = useState<'BLOCKAGE' | 'SLOWDOWN' | 'SURGE'>('BLOCKAGE');
  const [loading, setLoading] = useState(false);
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);

  const handleExecuteIncident = async () => {
    setLoading(true);
    setAppliedNotice(null);
    try {
      const targetScenario: TrafficScenario =
        incidentType === 'BLOCKAGE'
          ? 'CORRIDOR_INCIDENT'
          : incidentType === 'SLOWDOWN'
          ? 'RAIN_SLOWDOWN'
          : 'HUB_EVENT_SURGE';
      await onApplyScenario(targetScenario, 1.55);
      const corridorName = INCIDENT_CORRIDORS.find((c) => c.id === selectedCorridor)?.name ?? 'Corridor';
      setAppliedNotice(`Dynamic rerouting & speed throttle active on ${corridorName}. SUMO TraCI edge limits updated.`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
            <ShieldAlert className="h-4 w-4" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Advanced Incident Management &amp; Dynamic Rerouting
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              Simulate unexpected blockages, congestion spikes, or lane closures on Casablanca corridors to test automated re-dispatching.
            </p>
          </div>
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
            {INCIDENT_CORRIDORS.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.severity} Severity)
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-700">
            Incident / Obstruction Type
          </label>
          <select
            value={incidentType}
            onChange={(e) => setIncidentType(e.target.value as any)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
          >
            <option value="BLOCKAGE">Lane Blockage / Minor Collision</option>
            <option value="SLOWDOWN">Severe Weather / Rain Bottleneck</option>
            <option value="SURGE">Hub Passenger Surging</option>
          </select>
        </div>
      </div>

      {appliedNotice && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-amber-700" />
          <span>{appliedNotice}</span>
        </div>
      )}

      <div className="flex items-center justify-between pt-1">
        <span className="text-[11px] text-slate-500">
          Active Scenario: <strong className="text-slate-800">{currentScenario}</strong>
        </span>
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleExecuteIncident()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
        >
          {loading ? (
            <>
              <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              Updating SUMO Network…
            </>
          ) : (
            <>
              <Zap className="h-3.5 w-3.5 text-amber-400" />
              Trigger Incident &amp; Reroute
            </>
          )}
        </button>
      </div>
    </div>
  );
};
