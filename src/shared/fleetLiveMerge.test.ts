/**
 * Property tests for the pure fleet live-field merge.
 *
 * **Validates: Requirements 4.1, 4.2, 4.3**
 * Feature: ui-ux-hardening, Property 5
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  isPendingLiveSync,
  mergeFleetLiveFields,
  type SnapshotBusFields,
} from './fleetLiveMerge.ts';

const busIdArb = fc.integer({ min: 0, max: 8 }).map((n) => `CAS-BUS-${n}`);

const fleetRowsArb = fc
  .array(fc.tuple(busIdArb, fc.string({ minLength: 1, maxLength: 12 })), { maxLength: 12 })
  .map((entries) => entries.map(([busId, label]) => ({ busId, label })));

const snapshotBusesArb = fc
  .array(
    fc.record({
      busId: busIdArb,
      speedKmh: fc.double({ min: 0, max: 90, noNaN: true }),
      passengerLoad: fc.integer({ min: 0, max: 120 }),
      bunchingStatus: fc.constantFrom('NORMAL', 'BUNCHED', 'GAP', 'OUT_OF_SERVICE'),
      nextStopName: fc.option(fc.string({ minLength: 1, maxLength: 16 }), { nil: '' }),
    }),
    { maxLength: 9 },
  )
  .map((buses) => buses.map((bus) => ({ ...bus, nextStopName: bus.nextStopName ?? 'Depot' }) as SnapshotBusFields));

function expectedLive(busId: string, buses: SnapshotBusFields[]) {
  const match = buses.filter((bus) => bus.busId === busId).at(-1) ?? null;
  return match;
}

describe('mergeFleetLiveFields (ui-ux-hardening property 5)', () => {
  it('preserves row length and order while filling live fields by bus identity', () => {
    fc.assert(
      fc.property(fleetRowsArb, snapshotBusesArb, (rows, buses) => {
        const merged = mergeFleetLiveFields(rows, buses);
        expect(merged.length).toBe(rows.length);
        expect(merged.map((row) => row.busId)).toEqual(rows.map((row) => row.busId));
        expect(merged.map((row) => row.label)).toEqual(rows.map((row) => row.label));
        for (let i = 0; i < rows.length; i++) {
          const live = expectedLive(rows[i].busId, buses);
          if (live) {
            expect(merged[i].liveSpeedKmh).toBe(live.speedKmh);
            expect(merged[i].liveLoad).toBe(live.passengerLoad);
            expect(merged[i].liveBunchingStatus).toBe(live.bunchingStatus);
            expect(merged[i].liveNextStopName).toBe(live.nextStopName);
          } else {
            expect(merged[i].liveSpeedKmh).toBeNull();
            expect(merged[i].liveLoad).toBeNull();
            expect(merged[i].liveBunchingStatus).toBeNull();
            expect(merged[i].liveNextStopName).toBeNull();
          }
        }
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('null-fills unmatched rows and never mutates the inputs', () => {
    const rows = [
      { busId: 'A1', label: 'alpha' },
      { busId: 'B2', label: 'beta' },
    ];
    const buses: SnapshotBusFields[] = [
      { busId: 'B2', speedKmh: 41.5, passengerLoad: 30, bunchingStatus: 'BUNCHED', nextStopName: 'Hub' },
    ];
    const merged = mergeFleetLiveFields(rows, buses);
    expect(merged[0].liveSpeedKmh).toBeNull();
    expect(merged[0].liveLoad).toBeNull();
    expect(merged[0].liveBunchingStatus).toBeNull();
    expect(merged[0].liveNextStopName).toBeNull();
    expect(merged[1]).toEqual({
      busId: 'B2',
      label: 'beta',
      liveSpeedKmh: 41.5,
      liveLoad: 30,
      liveBunchingStatus: 'BUNCHED',
      liveNextStopName: 'Hub',
    });
    expect(rows[0]).toEqual({ busId: 'A1', label: 'alpha' });
    expect(rows[1]).toEqual({ busId: 'B2', label: 'beta' });
  });

  it('reports pending live sync exactly by snapshot membership', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 16 }),
        fc.array(fc.string({ minLength: 1, maxLength: 16 }), { maxLength: 8 }),
        (busId, ids) => {
          const snapshotBusIds = new Set(ids);
          expect(isPendingLiveSync(busId, snapshotBusIds)).toBe(!snapshotBusIds.has(busId));
          return true;
        },
      ),
      { numRuns: 150 },
    );
  });
});
