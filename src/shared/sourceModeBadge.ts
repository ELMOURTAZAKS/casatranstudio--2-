/**
 * Pure SUMO source-mode badge resolver (task 3.1, ui-ux-hardening).
 *
 * Requirements: 3.1, 3.2.
 */

/** Header badge value: real SUMO telemetry vs internal physics fallback. */
export type SourceBadge = 'SUMO' | 'SIM';

/**
 * Resolve the header badge from the live snapshot signals.
 *
 * Returns `'SUMO'` if and only if the Simulator Worker is attached to a live
 * SUMO instance (`traciConnected === true`) while the snapshot config runs
 * the external TraCI source mode; every other combination (including unknown
 * mode strings) resolves to the internal-physics `'SIM'` badge.
 */
export function resolveSourceBadge(traciConnected: boolean, sourceMode: string): SourceBadge {
  return traciConnected === true && sourceMode === 'EXTERNAL_TRACI' ? 'SUMO' : 'SIM';
}
