import { describe, it, expect } from 'vitest';
import { isDegradedResponse } from './degradedResponse';

describe('isDegradedResponse', () => {
  it('returns true for { degraded: true }', () => {
    expect(isDegradedResponse({ degraded: true })).toBe(true);
  });

  it('returns false for { degraded: false }', () => {
    expect(isDegradedResponse({ degraded: false })).toBe(false);
  });

  it('returns false for an object without the degraded key', () => {
    expect(isDegradedResponse({ ok: true })).toBe(false);
  });

  it('returns false for null', () => {
    expect(isDegradedResponse(null)).toBe(false);
  });

  it('returns false for undefined', () => {
    expect(isDegradedResponse(undefined)).toBe(false);
  });

  it('returns false for a number', () => {
    expect(isDegradedResponse(42)).toBe(false);
  });

  it('returns false for a string', () => {
    expect(isDegradedResponse('string')).toBe(false);
  });

  it('returns true when degraded: true is present alongside extra fields', () => {
    expect(isDegradedResponse({ degraded: true, mock: true, reason: 'x' })).toBe(true);
  });
});
