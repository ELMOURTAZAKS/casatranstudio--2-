/**
 * Property tests for the block-assignment duplicate-bus validator.
 *
 * **Validates: Requirements 8.4, 8.5**
 * Feature: ui-ux-hardening, Property 10
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { findDuplicateBusIds } from './blockAssignment.ts';

const entryArb = fc.tuple(
  fc.integer({ min: 0, max: 9 }).map((n) => `BLK-${n}`),
  fc.option(fc.integer({ min: 0, max: 5 }).map((n) => `BUS-${n}`), { nil: '' }),
);
const assignmentsArb = fc
  .array(entryArb, { maxLength: 20 })
  .map((entries) => Object.fromEntries(entries));

function expectedDuplicates(assignments: Record<string, string>): string[] {
  const counts = new Map<string, number>();
  for (const busId of Object.values(assignments)) {
    if (busId === '') continue;
    counts.set(busId, (counts.get(busId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([busId]) => busId)
    .sort();
}

describe('findDuplicateBusIds (ui-ux-hardening property 10)', () => {
  it('reports exactly the bus ids assigned to multiple blocks, sorted', () => {
    fc.assert(
      fc.property(assignmentsArb, (assignments) => {
        const duplicates = findDuplicateBusIds(assignments);
        expect(duplicates).toEqual(expectedDuplicates(assignments));
        const sortedCopy = [...duplicates].sort();
        expect(duplicates).toEqual(sortedCopy);
        const nonEmptyValues = new Set(
          Object.values(assignments).filter((busId) => busId !== ''),
        );
        for (const busId of duplicates) {
          expect(nonEmptyValues.has(busId)).toBe(true);
        }
        return true;
      }),
      { numRuns: 200 },
    );
  });

  it('accepts empty and single-assignment inputs', () => {
    expect(findDuplicateBusIds({})).toEqual([]);
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 8 }),
        fc.string({ minLength: 1, maxLength: 12 }),
        (blockId, busId) => {
          expect(findDuplicateBusIds({ [blockId]: busId })).toEqual([]);
          return true;
        },
      ),
      { numRuns: 100 },
    );
  });

  it('ignores empty-string (unassigned) bus ids entirely', () => {
    expect(findDuplicateBusIds({ 'BLK-1': '', 'BLK-2': '', 'BLK-3': '' })).toEqual([]);
    expect(findDuplicateBusIds({ 'BLK-1': 'BUS-7', 'BLK-2': 'BUS-7', 'BLK-3': '' })).toEqual([
      'BUS-7',
    ]);
  });
});
