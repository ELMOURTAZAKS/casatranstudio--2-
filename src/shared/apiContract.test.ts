import test from 'node:test';
import assert from 'node:assert/strict';
import {
  API_V1_ENDPOINTS,
  ABSENT_LEGACY_ALIASES,
  UNKNOWN_PATH_404_CASES,
  canonicalPaths,
  contractToJson,
  isCanonicalRoute,
  isRolePermitted,
  matchEndpoint,
  type FieldSpec,
  type ScalarFieldType,
} from './apiContract.ts';

const SCALAR_TYPES: readonly ScalarFieldType[] = [
  'string',
  'number',
  'boolean',
  'null',
  'string|null',
  'number|null',
  'boolean|null',
];

function assertValidFieldSpec(spec: FieldSpec, seenPath: string): void {
  if (typeof spec === 'string') {
    assert.ok(
      (SCALAR_TYPES as readonly string[]).includes(spec),
      `${seenPath} has invalid scalar type ${spec}`
    );
    return;
  }
  if (spec.kind === 'binary') {
    assert.ok(typeof spec.contentType === 'string' && spec.contentType.length > 0);
    return;
  }
  assert.ok(spec.kind === 'object' || spec.kind === 'array', `${seenPath} has invalid descriptor`);
  if (spec.kind === 'object') {
    for (const [field, nested] of Object.entries(spec.fields)) {
      assert.ok(/^[A-Za-z0-9_]+(\?)?$/.test(field), `${seenPath}.${field} is not a plain field name`);
      assertValidFieldSpec(nested as FieldSpec, `${seenPath}.${field}`);
    }
    return;
  }
  assertValidFieldSpec(spec.items, `${seenPath}[]`);
}

test('matrix covers every capability named in the design contract table', () => {
  const expectedIds = [
    'health',
    'client-config',
    'auth-me',
    'admin-users-list',
    'admin-user-role-update',
    'depots-list',
    'fleet-buses-list',
    'fleet-bus-detail',
    'fleet-bus-history',
    'fleet-bus-create',
    'fleet-bus-assign',
    'planning-routes-list',
    'planning-route-detail',
    'planning-trip-stop-times',
    'planning-plan-draft',
    'planning-plan-validate',
    'planning-plan-blocks',
    'planning-plan-publish',
    'planning-optimize',
    'predict-batch',
    'dispatch-optimize',
    'incidents-list',
    'incident-create',
    'incident-resolve',
    'simulation-snapshot',
    'simulation-commands',
    'sumo-status',
    'sumo-start',
    'sumo-stop',
    'sumo-export',
    'gtfs-import',
    'gtfs-reset-casablanca',
    'gtfs-export',
    'telemetry-status',
    'telemetry-runs-list',
    'telemetry-run-frames',
    'telemetry-bus-frames',
    'telemetry-holdings',
    'telemetry-audit-logs',
    'telemetry-runs-delete',
    'ml-status',
    'ml-retrain',
  ];
  const actualIds = new Set(API_V1_ENDPOINTS.map((endpoint) => endpoint.id));
  for (const id of expectedIds) {
    assert.ok(actualIds.has(id), `canonical matrix is missing capability ${id}`);
  }
  assert.equal(API_V1_ENDPOINTS.length, expectedIds.length, 'matrix contains unexpected extra endpoints');
});

test('every canonical path lives exclusively under /api/v1 with unique method+path', () => {
  const seen = new Set<string>();
  for (const endpoint of API_V1_ENDPOINTS) {
    assert.ok(
      endpoint.path.startsWith('/api/v1/') && endpoint.path !== '/api/v1',
      `${endpoint.id} path ${endpoint.path} is not strictly under /api/v1`
    );
    const key = `${endpoint.method} ${endpoint.path}`;
    assert.ok(!seen.has(key), `duplicate canonical route ${key}`);
    seen.add(key);
  }
});

test('guards are well-formed and happy-path statuses are 200 or 201', () => {
  const roles = ['ADMIN', 'PLANNER', 'DISPATCHER'] as const;
  for (const endpoint of API_V1_ENDPOINTS) {
    const { guard } = endpoint;
    if (typeof guard === 'string') {
      assert.ok(guard === 'PUBLIC' || guard === 'AUTHENTICATED');
    } else {
      assert.ok(guard.length > 0, `${endpoint.id} has an empty role guard`);
      for (const role of guard) assert.ok((roles as readonly string[]).includes(role));
    }
    assert.ok(
      endpoint.expectedStatus === 200 || endpoint.expectedStatus === 201,
      `${endpoint.id} has unexpected happy-path status ${endpoint.expectedStatus}`
    );
    assert.ok(endpoint.requirements.length > 0, `${endpoint.id} lacks requirement anchors`);
    assertValidFieldSpec(
      endpoint.responseShape as FieldSpec,
      `${endpoint.method} ${endpoint.path}`
    );
  }
});

test('ML and optimization endpoints are marked with provenance requirements', () => {
  const provenanceIds = new Set(
    API_V1_ENDPOINTS.filter((endpoint) => endpoint.engineProvenance).map((endpoint) => endpoint.id)
  );
  for (const required of ['predict-batch', 'dispatch-optimize', 'planning-optimize', 'ml-status', 'ml-retrain']) {
    assert.ok(provenanceIds.has(required), `${required} must declare engine provenance`);
  }
  const trainingSourceIds = new Set(
    API_V1_ENDPOINTS.filter((endpoint) => endpoint.trainingSourceProvenance).map((endpoint) => endpoint.id)
  );
  for (const required of ['planning-optimize', 'ml-status', 'ml-retrain']) {
    assert.ok(trainingSourceIds.has(required), `${required} must declare training source provenance`);
  }
});

test('unknown paths are fixtures for the 404 JSON contract', () => {
  assert.ok(UNKNOWN_PATH_404_CASES.length >= 2);
  for (const unknownCase of UNKNOWN_PATH_404_CASES) {
    assert.equal(unknownCase.expectedStatus, 404);
    assert.equal(unknownCase.responseBodyNamesPath, true);
    assert.ok(unknownCase.path.startsWith('/api/v1/'));
    const fields = unknownCase.responseShape.fields;
    assert.ok('error' in fields && 'path' in fields, '404 body must expose error and path fields');
    assert.ok(unknownCase.requirements.includes('1.5'));
    assert.equal(isCanonicalRoute(unknownCase.method, unknownCase.path), false);
  }
});

test('absent legacy alias fixtures never collide with canonical routes', () => {
  assert.ok(ABSENT_LEGACY_ALIASES.length >= 20, 'legacy alias list must enumerate the removed aliases');
  const canonical = new Set(canonicalPaths().map((path) => path.replace(/\{\w+\}/g, '*')));
  for (const alias of ABSENT_LEGACY_ALIASES) {
    assert.equal(alias.expectedStatus, 404);
    assert.ok(
      alias.kind === 'UNVERSIONED_ALIAS' || alias.kind === 'NON_CANONICAL_V1_PATH',
      'alias kind must be explicit'
    );
    const normalized = alias.path.replace(/\{\w+\}/g, '*');
    assert.ok(!canonical.has(normalized), `alias ${alias.path} must not equal a canonical path`);
    assert.ok(
      alias.path.startsWith('/api/') && !/^\/api\/v1\//.test(alias.path) === (alias.kind === 'UNVERSIONED_ALIAS'),
      `alias ${alias.path} kind ${alias.kind} is inconsistent with its path shape`
    );
    if (alias.path.startsWith('/api/v1/')) {
      assert.equal(alias.kind, 'NON_CANONICAL_V1_PATH');
      assert.equal(isCanonicalRoute(alias.method, alias.path), false);
    }
    if (alias.canonicalPath !== null) {
      assert.ok(
        canonicalPaths().includes(alias.canonicalPath),
        `alias ${alias.path} points at unknown canonical path ${alias.canonicalPath}`
      );
    }
  }
});

test('guard semantics resolve roles the way the Orchestrator must', () => {
  assert.equal(isRolePermitted('PUBLIC', null), true);
  assert.equal(isRolePermitted('AUTHENTICATED', null), false);
  assert.equal(isRolePermitted('AUTHENTICATED', 'DISPATCHER'), true);
  assert.equal(isRolePermitted(['ADMIN', 'PLANNER'], 'DISPATCHER'), false);
  assert.equal(isRolePermitted(['ADMIN', 'PLANNER'], 'PLANNER'), true);
});

test('path-template matcher resolves concrete requests and parameters', () => {
  const resolved = matchEndpoint('GET', '/api/v1/fleet/buses/BUS-042');
  assert.ok(resolved, 'fleet bus detail route must match');
  assert.equal(resolved!.spec.id, 'fleet-bus-detail');
  assert.deepEqual(resolved!.pathParams, { busId: 'BUS-042' });
  assert.equal(isCanonicalRoute('get', '/api/v1/health'), true);
  assert.equal(isCanonicalRoute('POST', '/api/v1/health'), false);
  assert.equal(isCanonicalRoute('GET', '/api/health'), false);
});

test('matrix is JSON-serializable and round-trips losslessly', () => {
  const parsed = JSON.parse(contractToJson());
  assert.equal(parsed.apiPrefix, '/api/v1');
  assert.equal(parsed.endpoints.length, API_V1_ENDPOINTS.length);
  assert.equal(parsed.negative.absentLegacyAliases.length, ABSENT_LEGACY_ALIASES.length);
  assert.equal(parsed.negative.unknownPath404.length, UNKNOWN_PATH_404_CASES.length);
});
