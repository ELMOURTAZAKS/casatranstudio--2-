/**
 * Traffic-scenario effect table — shared pure module (ui-ux-hardening task 7.1).
 *
 * Requirement 7: while a non-normal Traffic_Scenario is active, the live console
 * renders a scenario chip plus a detail strip listing affected routes, the edge
 * speed reduction percentage, and the predicted headway increase percentage.
 * This module owns that data as a total table so both the Live page and the
 * notification wiring read one source of truth.
 *
 * Pure TypeScript only: no React, no network, no clock access.
 */

import type { TrafficScenario } from './types.ts';

export interface ScenarioEffect {
  /** Human-readable display label rendered on the scenario chip. */
  label: string;
  /** Fraction removed from affected edge speeds, percent (1..99). */
  speedReductionPct: number;
  /** Predicted headway increase, percent (>= 0). */
  headwayImpactPct: number;
  /**
   * Affected route ID prefixes; empty list means every route is affected
   * (network-wide) or the affected set is operator-specified elsewhere.
   */
  affectedRoutePrefixes: string[];
}

/**
 * Scenario union used for table totality checks. Mirrors
 * `TrafficScenario` in `./types.ts`; declared locally so the table stays
 * self-contained for consumers that only want the effect data.
 */
export const TRAFFIC_SCENARIO_KEYS: readonly TrafficScenario[] = [
  'NORMAL_FLOW',
  'DOWNTOWN_GRIDLOCK',
  'RAIN_SLOWDOWN',
  'HUB_EVENT_SURGE',
  'CORRIDOR_INCIDENT',
];

/**
 * Total effect table over the traffic-scenario union.
 * `NORMAL_FLOW` maps to `null`: no indicator, no detail panel.
 */
export const SCENARIO_EFFECTS: Record<string, ScenarioEffect | null> = {
  NORMAL_FLOW: null,
  DOWNTOWN_GRIDLOCK: {
    label: 'Downtown Gridlock',
    speedReductionPct: 48,
    headwayImpactPct: 35,
    affectedRoutePrefixes: ['CAS_L05', 'CAS_L09', 'CAS_L11', 'CAS_L19', 'CAS_L33', 'CAS_L38'],
  },
  RAIN_SLOWDOWN: {
    label: 'Rain Slowdown',
    speedReductionPct: 26,
    headwayImpactPct: 18,
    affectedRoutePrefixes: [], // network-wide: all routes affected
  },
  HUB_EVENT_SURGE: {
    label: 'Hub Event Surge',
    speedReductionPct: 20,
    headwayImpactPct: 25,
    affectedRoutePrefixes: ['CAS_L05', 'CAS_L07', 'CAS_L19', 'CAS_L38'],
  },
  CORRIDOR_INCIDENT: {
    label: 'Corridor Incident',
    speedReductionPct: 62,
    headwayImpactPct: 45,
    affectedRoutePrefixes: [], // operator-specified corridor
  },
};

/**
 * Resolve the affected route IDs for a scenario effect.
 *
 * - No effect (NORMAL_FLOW): no routes, no indicator.
 * - Empty prefix list (network-wide scenarios such as RAIN_SLOWDOWN and
 *   CORRIDOR_INCIDENT): every available route ID is affected.
 * - Otherwise: the available route IDs whose IDs start with any prefix.
 */
export function affectedRouteIds(
  effect: ScenarioEffect | null,
  allRouteIds: string[],
): string[] {
  if (!effect) return [];
  if (effect.affectedRoutePrefixes.length === 0) return [...allRouteIds];
  return allRouteIds.filter((routeId) =>
    effect.affectedRoutePrefixes.some((prefix) => routeId.startsWith(prefix)),
  );
}
