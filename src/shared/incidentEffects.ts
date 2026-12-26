/**
 * Pure incident effect tables (task 6.1, ui-ux-hardening).
 *
 * Single source of truth for incident-type speed scales and severity color
 * classes so the Incidents page, preview panel, and map overlays never ship
 * divergent copies. Data only; no React imports.
 *
 * Requirements: 5.1, 5.5.
 */

/** Edge speed multiplier applied per incident type (fraction of base speed). */
export const INCIDENT_TYPE_SPEED_SCALE: Record<string, number> = {
  BLOCKAGE: 0.25,
  SLOWDOWN: 0.48,
  SURGE: 0.62,
};

/** Severity badge styling per incident severity, using design tokens. */
export const SEVERITY_COLOR_CLASS: Record<string, string> = {
  MODERATE: 'text-amber-700 bg-amber-50 border-amber-200',
  HIGH: 'text-orange-700 bg-orange-50 border-orange-200',
  CRITICAL: 'text-red-700 bg-red-50 border-red-200',
};

/** Neutral badge styling for unknown severities. */
export const SEVERITY_FALLBACK_CLASS = 'text-slate-700 bg-slate-50 border-slate-200';

/** Speed scale for an incident type; neutral 0.5 fallback for unknown types. */
export function getSpeedScale(incidentType: string): number {
  return INCIDENT_TYPE_SPEED_SCALE[incidentType] ?? 0.5;
}

/** Color class for a severity; fallback class for unknown severities. */
export function getSeverityColorClass(severity: string): string {
  return SEVERITY_COLOR_CLASS[severity] ?? SEVERITY_FALLBACK_CLASS;
}
