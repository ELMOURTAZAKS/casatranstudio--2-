/**
 * Property tests for the traffic-scenario effect table.
 *
 * **Validates: Requirements 7.1, 7.2, 7.3**
 * Feature: ui-ux-hardening, Property 8
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  SCENARIO_EFFECTS,
  TRAFFIC_SCENARIO_KEYS,
  affectedRouteIds,
} from './scenarioEffects.ts';

const scenarioKeyArb = fc.constantFrom(...TRAFFIC_SCENARIO_KEYS);
const routeIdsArb = fc.array(
  fc.integer({ min: 1, max: 60 }).map((n) => `CAS_L${n < 10 ? `0${n}` : n}`),
  { maxLength: 20 },
);

describe('SCENARIO_EFFECTS (ui-ux-hardening property 8)', () => {
  it('is total over the traffic-scenario union with bounded impact percentages', () => {
    const expectedKeys = [
      'NORMAL_FLOW',
      'DOWNTOWN_GRIDLOCK',
      'HUB_EVENT_SURGE',
      'RAIN_SLOWDOWN',
      'CORRIDOR_INCIDENT',
    ].sort();
    expect(Object.keys(SCENARIO_EFFECTS).sort()).toEqual(expectedKeys);
    for (const key of TRAFFIC_SCENARIO_KEYS) {
      expect(SCENARIO_EFFECTS).toHaveProperty(key);
    }
    fc.assert(
      fc.property(scenarioKeyArb, (key) => {
        const effect = SCENARIO_EFFECTS[key];
        if (key === 'NORMAL_FLOW') {
          expect(effect).toBeNull();
        } else {
          expect(effect).not.toBeNull();
          expect(effect!.speedReductionPct).toBeGreaterThanOrEqual(0);
          expect(effect!.speedReductionPct).toBeLessThanOrEqual(100);
          expect(effect!.headwayImpactPct).toBeGreaterThanOrEqual(0);
          expect(effect!.headwayImpactPct).toBeLessThanOrEqual(100);
          expect(effect!.label.length).toBeGreaterThan(0);
        }
        return true;
      }),
      { numRuns: 100 },
    );
  });
});

describe('affectedRouteIds (ui-ux-hardening property 8)', () => {
  it('returns no routes for the normal-flow null effect', () => {
    fc.assert(
      fc.property(routeIdsArb, (routeIds) => {
        expect(affectedRouteIds(SCENARIO_EFFECTS.NORMAL_FLOW, routeIds)).toEqual([]);
        expect(affectedRouteIds(null, routeIds)).toEqual([]);
        return true;
      }),
      { numRuns: 100 },
    );
  });

  it('returns every route id as a fresh copy for network-wide scenarios', () => {
    fc.assert(
      fc.property(routeIdsArb, (routeIds) => {
        const rain = SCENARIO_EFFECTS.RAIN_SLOWDOWN!;
        const corridor = SCENARIO_EFFECTS.CORRIDOR_INCIDENT!;
        expect(rain.affectedRoutePrefixes).toEqual([]);
        expect(corridor.affectedRoutePrefixes).toEqual([]);
        const allRain = affectedRouteIds(rain, routeIds);
        expect(allRain).toEqual(routeIds);
        expect(allRain).not.toBe(routeIds);
        expect(affectedRouteIds(corridor, routeIds)).toEqual(routeIds);
        return true;
      }),
      { numRuns: 100 },
    );
  });

  it('returns a subset of the provided route ids for every scenario', () => {
    fc.assert(
      fc.property(scenarioKeyArb, routeIdsArb, (key, routeIds) => {
        const result = affectedRouteIds(SCENARIO_EFFECTS[key], routeIds);
        const allowed = new Set(routeIds);
        for (const routeId of result) {
          expect(allowed.has(routeId)).toBe(true);
        }
        const gridlock = SCENARIO_EFFECTS.DOWNTOWN_GRIDLOCK!;
        const expected = routeIds.filter((routeId) =>
          gridlock.affectedRoutePrefixes.some((prefix) => routeId.startsWith(prefix)),
        );
        expect(affectedRouteIds(gridlock, routeIds)).toEqual(expected);
        return true;
      }),
      { numRuns: 120 },
    );
  });

  it('matches prefixed routes for prefix-listed scenarios', () => {
    const routeIds = ['CAS_L05', 'CAS_L07', 'CAS_L19', 'CAS_L38', 'CAS_L99'];
    const surge = SCENARIO_EFFECTS.HUB_EVENT_SURGE!;
    expect(surge.affectedRoutePrefixes).toEqual(['CAS_L05', 'CAS_L07', 'CAS_L19', 'CAS_L38']);
    expect(affectedRouteIds(surge, routeIds)).toEqual([
      'CAS_L05',
      'CAS_L07',
      'CAS_L19',
      'CAS_L38',
    ]);
  });
});
