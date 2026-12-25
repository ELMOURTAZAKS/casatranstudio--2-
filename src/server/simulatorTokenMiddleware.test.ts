/**
 * Unit tests for the Simulator Worker internal-token middleware
 * (task 7.2: X-Internal-Token enforcement on mutating worker endpoints).
 *
 * Uses Node's built-in test runner to stay consistent with the existing
 * vehicleBlocking.test.ts and planningOptimizer.test.ts suites.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import type { Request, Response, NextFunction } from 'express';
import { makeInternalTokenMiddleware } from './simulatorTokenMiddleware.ts';

// ---------------------------------------------------------------------------
// Minimal mock helpers – no external test framework needed.
// ---------------------------------------------------------------------------

function mockReq(headers: Record<string, string> = {}): Request {
  return { headers } as unknown as Request;
}

function mockRes(): { status: (n: number) => { json: (b: unknown) => void }; calls: { status: number; body: unknown }[] } {
  const calls: { status: number; body: unknown }[] = [];
  return {
    calls,
    status(n: number) {
      return {
        json(body: unknown) {
          calls.push({ status: n, body });
        },
      };
    },
  } as unknown as ReturnType<typeof mockRes>;
}

// ---------------------------------------------------------------------------
// Dev-mode: empty token allows every caller through
// ---------------------------------------------------------------------------

test('dev-mode (empty token): every request is allowed through', () => {
  const middleware = makeInternalTokenMiddleware('');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };

  middleware(mockReq(), mockRes() as unknown as Response, next);
  assert.equal(nextCalled, true);
});

test('dev-mode (undefined token): every request is allowed through', () => {
  const middleware = makeInternalTokenMiddleware(undefined);
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };

  middleware(mockReq(), mockRes() as unknown as Response, next);
  assert.equal(nextCalled, true);
});

test('dev-mode (whitespace-only token): every request is allowed through', () => {
  const middleware = makeInternalTokenMiddleware('   ');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };

  middleware(mockReq(), mockRes() as unknown as Response, next);
  assert.equal(nextCalled, true);
});

// ---------------------------------------------------------------------------
// Enforced mode: request with the correct token is allowed
// ---------------------------------------------------------------------------

test('enforced mode: request carrying the correct token is allowed through', () => {
  const middleware = makeInternalTokenMiddleware('super-secret-token');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };

  middleware(
    mockReq({ 'x-internal-token': 'super-secret-token' }),
    mockRes() as unknown as Response,
    next
  );
  assert.equal(nextCalled, true);
});

// ---------------------------------------------------------------------------
// Enforced mode: request missing the header is rejected 403
// ---------------------------------------------------------------------------

test('enforced mode: missing header returns 403 JSON with error=forbidden', () => {
  const middleware = makeInternalTokenMiddleware('super-secret-token');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };
  const res = mockRes();

  middleware(mockReq(), res as unknown as Response, next);

  assert.equal(nextCalled, false, 'next should not be called on rejection');
  assert.equal(res.calls.length, 1);
  assert.equal(res.calls[0].status, 403);
  assert.equal((res.calls[0].body as Record<string, string>).error, 'forbidden');
});

// ---------------------------------------------------------------------------
// Enforced mode: request with wrong token is rejected 403
// ---------------------------------------------------------------------------

test('enforced mode: wrong token returns 403 JSON with error=forbidden', () => {
  const middleware = makeInternalTokenMiddleware('super-secret-token');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };
  const res = mockRes();

  middleware(
    mockReq({ 'x-internal-token': 'wrong-token' }),
    res as unknown as Response,
    next
  );

  assert.equal(nextCalled, false, 'next should not be called on rejection');
  assert.equal(res.calls.length, 1);
  assert.equal(res.calls[0].status, 403);
  assert.equal((res.calls[0].body as Record<string, string>).error, 'forbidden');
});

// ---------------------------------------------------------------------------
// Enforced mode: empty-string header value is treated as missing
// ---------------------------------------------------------------------------

test('enforced mode: empty header value is rejected 403', () => {
  const middleware = makeInternalTokenMiddleware('super-secret-token');
  let nextCalled = false;
  const next: NextFunction = () => { nextCalled = true; };
  const res = mockRes();

  middleware(
    mockReq({ 'x-internal-token': '' }),
    res as unknown as Response,
    next
  );

  assert.equal(nextCalled, false);
  assert.equal(res.calls[0].status, 403);
});
