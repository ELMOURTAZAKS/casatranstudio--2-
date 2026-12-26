/**
 * Property tests for the SUMO source-mode badge resolver.
 *
 * **Validates: Requirements 3.1, 3.2**
 * Feature: ui-ux-hardening, Property 4
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { resolveSourceBadge } from './sourceModeBadge.ts';

const modeArb = fc.oneof(
  fc.constantFrom('EXTERNAL_TRACI', 'INTERNAL_PHYSICS'),
  fc.string({ minLength: 0, maxLength: 24 }),
);

describe('resolveSourceBadge (ui-ux-hardening property 4)', () => {
  it('is total and two-valued over connected flags and mode strings', () => {
    fc.assert(
      fc.property(fc.boolean(), modeArb, (traciConnected, sourceMode) => {
        const badge = resolveSourceBadge(traciConnected, sourceMode);
        expect(badge === 'SUMO' || badge === 'SIM').toBe(true);
        const expected =
          traciConnected === true && sourceMode === 'EXTERNAL_TRACI' ? 'SUMO' : 'SIM';
        expect(badge).toBe(expected);
        return true;
      }),
      { numRuns: 200 },
    );
  });

  it('covers the exhaustive (boolean x mode) truth table', () => {
    const table: Array<[boolean, string, 'SUMO' | 'SIM']> = [
      [true, 'EXTERNAL_TRACI', 'SUMO'],
      [false, 'EXTERNAL_TRACI', 'SIM'],
      [true, 'INTERNAL_PHYSICS', 'SIM'],
      [false, 'INTERNAL_PHYSICS', 'SIM'],
      [true, 'SUMO_TRACI', 'SIM'],
      [false, '', 'SIM'],
      [true, 'external_traci', 'SIM'],
    ];
    for (const [connected, mode, expected] of table) {
      expect(resolveSourceBadge(connected, mode)).toBe(expected);
    }
  });
});
