import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAliasEntries,
  deriveSimulatorScopedExceptions,
  deriveNonCanonicalV1Denylist,
  isAllowedPath,
  matchesTemplate,
  stripComments,
  findViolations,
} from './check-api-paths.mjs';

const CONTRACT_SNIPPET = `
export const ABSENT_LEGACY_ALIASES = [
  { path: '/api/health', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/health', expectedStatus: 404 },
  { path: '/api/gtfs/import', method: 'POST', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/gtfs/import', expectedStatus: 404 },
  { path: '/api/sumo/export', method: 'GET', kind: 'UNVERSIONED_ALIAS', canonicalPath: '/api/v1/sumo/export', expectedStatus: 404 },
  {
    path: '/api/v1/dispatch/health',
    method: 'GET',
    kind: 'NON_CANONICAL_V1_PATH',
    canonicalPath: '/api/v1/health',
    expectedStatus: 404,
  },
];
`;

test('parses fixture alias entries including multi-line objects', () => {
  const entries = parseAliasEntries(CONTRACT_SNIPPET);
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries.map((e) => e.path).sort(),
    ['/api/gtfs/import', '/api/health', '/api/sumo/export', '/api/v1/dispatch/health'].sort()
  );
});

test('derives simulator-scoped exceptions and non-canonical denylist', () => {
  const entries = parseAliasEntries(CONTRACT_SNIPPET);
  const exceptions = deriveSimulatorScopedExceptions(entries);
  assert.ok(exceptions.prefixes.includes('/api/gtfs/'));
  assert.ok(exceptions.exact.includes('/api/sumo/export'));
  assert.deepEqual(deriveNonCanonicalV1Denylist(entries), ['/api/v1/dispatch/health']);
});

test('template matcher treats {param} segments as wildcards', () => {
  assert.ok(matchesTemplate('/api/v1/planning/routes/{p}/optimize', '/api/v1/planning/routes/{routeId}/optimize'));
  assert.ok(!matchesTemplate('/api/v1/planning/routes/{p}/draft', '/api/v1/planning/routes/{routeId}/optimize'));
});

test('path classification allows v1 and simulator-scoped, rejects legacy aliases', () => {
  const entries = parseAliasEntries(CONTRACT_SNIPPET);
  const exceptions = deriveSimulatorScopedExceptions(entries);
  const denylist = deriveNonCanonicalV1Denylist(entries);
  assert.ok(isAllowedPath('/api/v1/health', exceptions, denylist));
  assert.ok(isAllowedPath('/api/v1/telemetry/runs?limit=5', exceptions, denylist));
  assert.ok(isAllowedPath('/api/gtfs/export', exceptions, denylist));
  assert.ok(isAllowedPath('/api/gtfs/import', exceptions, denylist));
  assert.ok(isAllowedPath('/api/sumo/export', exceptions, denylist));
  assert.ok(!isAllowedPath('/api/health', exceptions, denylist));
  assert.ok(!isAllowedPath('/api/ml/retrain', exceptions, denylist));
  assert.ok(!isAllowedPath('/api/v1/dispatch/health', exceptions, denylist));
});

test('comment stripping removes docs but keeps string literals and newlines', () => {
  const src = [
    "// legacy example: '/api/snapshot' must not trip the guard",
    '/* block doc with /api/command */',
    "const url = '/api/v1/fleet/buses';",
    "const ws = 'wss://example/ws';",
  ].join('\n');
  const code = stripComments(src);
  assert.ok(!code.includes('/api/snapshot'));
  assert.ok(!code.includes('/api/command'));
  assert.ok(code.includes("'/api/v1/fleet/buses'"));
  assert.equal(code.split('\n').length, 4);
});

test('findViolations reports legacy aliases with line numbers, tolerates template interpolation', () => {
  const entries = parseAliasEntries(CONTRACT_SNIPPET);
  const exceptions = deriveSimulatorScopedExceptions(entries);
  const denylist = deriveNonCanonicalV1Denylist(entries);
  const code = [
    "const a = apiUrl('/api/v1/simulation/snapshot');",
    "const b = authFetch(`/api/v1/planning/routes/${routeId}/optimize`, { method: 'POST' });",
    "const c = authFetch('/api/ml/retrain', { method: 'POST' });",
    "const d = fetch(apiUrl('/api/history/status'));",
  ].join('\n');
  const violations = findViolations(code, exceptions, denylist);
  assert.deepEqual(violations.map((v) => v.path).sort(), ['/api/history/status', '/api/ml/retrain']);
  assert.deepEqual(violations.map((v) => v.line).sort(), [3, 4]);
});
