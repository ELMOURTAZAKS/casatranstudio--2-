/**
 * Property tests for the incident effect tables.
 *
 * **Validates: Requirements 5.1, 5.5**
 * Feature: ui-ux-hardening, Property 12
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
  INCIDENT_TYPE_SPEED_SCALE,
  SEVERITY_COLOR_CLASS,
  SEVERITY_FALLBACK_CLASS,
  getSeverityColorClass,
  getSpeedScale,
} from './incidentEffects.ts';

const speedTypeArb = fc.constantFrom(...Object.keys(INCIDENT_TYPE_SPEED_SCALE));
const severityArb = fc.constantFrom(...Object.keys(SEVERITY_COLOR_CLASS));
const unknownSpeedTypeArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((value) => !(value in INCIDENT_TYPE_SPEED_SCALE));
const unknownSeverityArb = fc
  .string({ minLength: 1, maxLength: 24 })
  .filter((value) => !(value in SEVERITY_COLOR_CLASS));

describe('incident effect tables (ui-ux-hardening property 12)', () => {
  it('keeps every defined speed scale strictly inside (0,1)', () => {
    fc.assert(
      fc.property(speedTypeArb, (incidentType) => {
        const scale = INCIDENT_TYPE_SPEED_SCALE[incidentType];
        expect(scale).toBeGreaterThan(0);
        expect(scale).toBeLessThan(1);
        expect(getSpeedScale(incidentType)).toBe(scale);
        return true;
      }),
      { numRuns: 100 },
    );
  });

  it('maps every defined severity to exactly one non-fallback color class', () => {
    fc.assert(
      fc.property(severityArb, (severity) => {
        const colorClass = SEVERITY_COLOR_CLASS[severity];
        expect(typeof colorClass).toBe('string');
        expect(colorClass.length).toBeGreaterThan(0);
        expect(colorClass).not.toBe(SEVERITY_FALLBACK_CLASS);
        expect(getSeverityColorClass(severity)).toBe(colorClass);
        return true;
      }),
      { numRuns: 100 },
    );
    // One class per severity: no class is shared between severities.
    expect(new Set(Object.values(SEVERITY_COLOR_CLASS)).size).toBe(
      Object.keys(SEVERITY_COLOR_CLASS).length,
    );
  });

  it('falls back for unknown severities and speed scales', () => {
    fc.assert(
      fc.property(unknownSeverityArb, (severity) => {
        expect(getSeverityColorClass(severity)).toBe(SEVERITY_FALLBACK_CLASS);
        return true;
      }),
      { numRuns: 100 },
    );
    fc.assert(
      fc.property(unknownSpeedTypeArb, (incidentType) => {
        expect(getSpeedScale(incidentType)).toBe(0.5);
        return true;
      }),
      { numRuns: 100 },
    );
  });

  it('covers the pinned incident types and severities', () => {
    expect(Object.keys(INCIDENT_TYPE_SPEED_SCALE).sort()).toEqual([
      'BLOCKAGE',
      'SLOWDOWN',
      'SURGE',
    ]);
    expect(Object.keys(SEVERITY_COLOR_CLASS).sort()).toEqual([
      'CRITICAL',
      'HIGH',
      'MODERATE',
    ]);
  });
});

// ----------------------------------------------------------------------------
// Example tests (task 6.6, ui-ux-hardening)
// Validates: Requirements 5.2, 5.5
// ----------------------------------------------------------------------------
describe('incident effects — example tests', () => {
  it('getSeverityColorClass("CRITICAL") returns the red class string', () => {
    const colorClass = getSeverityColorClass('CRITICAL');
    expect(colorClass).toContain('red');
    expect(colorClass).not.toBe(SEVERITY_FALLBACK_CLASS);
  });

  it('getSeverityColorClass("UNKNOWN_SEVERITY") returns SEVERITY_FALLBACK_CLASS', () => {
    expect(getSeverityColorClass('UNKNOWN_SEVERITY')).toBe(SEVERITY_FALLBACK_CLASS);
  });

  it('getSpeedScale("BLOCKAGE") returns 0.25', () => {
    expect(getSpeedScale('BLOCKAGE')).toBe(0.25);
  });

  it('getSpeedScale("UNKNOWN_TYPE") returns 0.5 (neutral fallback)', () => {
    expect(getSpeedScale('UNKNOWN_TYPE')).toBe(0.5);
  });
});
