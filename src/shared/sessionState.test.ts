/**
 * Property tests for the pure session-state classifier.
 *
 * **Validates: Requirements 1.3, 1.4, 1.5, 1.6**
 * Feature: ui-ux-hardening, Property 1
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { classifySession, type SessionOutcome } from './sessionState.ts';

const OUTCOMES: readonly SessionOutcome[] = [
  'ok',
  'token_expired',
  'forbidden',
  'backend_error',
  'network_error',
];

const httpStatusArb = fc.option(fc.integer({ min: 200, max: 599 }), { nil: null });
const thrownArb = fc.oneof(fc.constant(null), fc.string());

describe('classifySession (ui-ux-hardening property 1)', () => {
  it('is total and session-preserving across statuses and thrown values', () => {
    fc.assert(
      fc.property(httpStatusArb, thrownArb, (httpStatus, thrown) => {
        const state = classifySession(httpStatus, thrown);
        expect(OUTCOMES).toContain(state.outcome);
        if (state.outcome === 'ok') {
          expect(state.reason).toBeNull();
        } else {
          expect(typeof state.reason).toBe('string');
          expect((state.reason as string).length).toBeGreaterThan(0);
        }
        return true;
      }),
      { numRuns: 200 },
    );
  });

  it('classifies the pinned status codes deterministically', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(200, 204, 299, 401, 403, 500, 502, 503, 504),
        thrownArb,
        (status, thrown) => {
          const outcome = classifySession(status, thrown).outcome;
          if (status >= 200 && status < 300) expect(outcome).toBe('ok');
          else if (status === 401) expect(outcome).toBe('token_expired');
          else if (status === 403) expect(outcome).toBe('forbidden');
          else expect(outcome).toBe('backend_error');
          return true;
        },
      ),
      { numRuns: 200 },
    );
  });

  it('classifies network aborts as network_error with a human reason', () => {
    const aborted = classifySession(null, null);
    expect(aborted).toEqual({ outcome: 'network_error', reason: 'Unable to reach server' });
    const fetchFailure = classifySession(null, new TypeError('Failed to fetch'));
    expect(fetchFailure.outcome).toBe('network_error');
    expect(fetchFailure.reason).toBe('Unable to reach server');
  });

  it('classifies thrown payloads without a response as backend_error', () => {
    const malformed = classifySession(null, 'Unexpected token < in JSON');
    expect(malformed.outcome).toBe('backend_error');
    expect(malformed.reason).toBe('Server error. Retrying...');
  });
});

describe('classifySession unit examples (task 1.6, ui-ux-hardening)', () => {
  it('maps an HTTP 500 profile load to backend_error with a non-empty reason', () => {
    const state = classifySession(500, null);
    expect(state.outcome).toBe('backend_error');
    expect(typeof state.reason).toBe('string');
    expect((state.reason as string).length).toBeGreaterThan(0);
  });

  it('maps a fetch TypeError to network_error', () => {
    expect(classifySession(null, new TypeError('Failed to fetch')).outcome).toBe('network_error');
  });

  it('maps an HTTP 200 profile load to ok with a null reason', () => {
    const state = classifySession(200, null);
    expect(state.outcome).toBe('ok');
    expect(state.reason).toBeNull();
  });
});
