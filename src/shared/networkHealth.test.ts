/**
 * Property tests for the Network Health Dashboard derivation.
 *
 * **Validates: Requirements 9.2, 9.3, 9.4, 9.5**
 * Feature: ui-ux-hardening, Property 11
 */
import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import { deriveNetworkHealth, type NetworkHealthInput } from './networkHealth.ts';

const busIdArb = fc.integer({ min: 0, max: 6 }).map((n) => `CAS-BUS-${n}`);
const routeIdArb = fc.integer({ min: 1, max: 8 }).map((n) => `CAS_L0${n}`);
const statusArb = fc.constantFrom('ACTIVE', 'RESOLVED', 'ACKNOWLEDGED');
const bunchingArb = fc.constantFrom('NORMAL', 'BUNCHED', 'GAP', 'OUT_OF_SERVICE', 'DEPOT', '');

const snapshotArb = fc.record({
  buses: fc.array(
    fc.record({ bunchingStatus: bunchingArb }),
    { maxLength: 10 },
  ),
  kpis: fc.record({
    bunchedPairsCount: fc.nat({ max: 50 }),
    headwayCV: fc.double({ min: 0, max: 1, noNaN: true }),
    activeHoldsCount: fc.nat({ max: 20 }),
  }),
  config: fc.record({
    sourceMode: fc.constantFrom('INTERNAL_PHYSICS', 'EXTERNAL_TRACI'),
    running: fc.boolean(),
  }),
});

const incidentsArb = fc.array(
  fc.record({
    status: statusArb,
    affectedRouteIds: fc.array(fc.option(routeIdArb, { nil: '' }), { maxLength: 6 }),
  }),
  { maxLength: 8 },
);

const sumoStatusArb = fc.record({
  sourceMode: fc.option(fc.constantFrom('INTERNAL_PHYSICS', 'EXTERNAL_TRACI'), { nil: undefined }),
  traciStatus: fc.record({
    connected: fc.boolean(),
    mappedVehicles: fc.nat({ max: 200 }),
  }),
});

const telemetryStatusArb = fc.record({
  springConnected: fc.boolean(),
  lastSnapshotAt: fc.option(fc.string({ minLength: 8, maxLength: 30 }), { nil: null }),
  relationalStore: fc.record({
    connected: fc.boolean(),
    runsCount: fc.nat({ max: 500 }),
  }),
  telemetryStore: fc.record({
    connected: fc.boolean(),
    collectionCounts: fc.dictionary(
      fc.constantFrom('telemetry_events', 'snapshots', 'runs'),
      fc.nat({ max: 1000 }),
    ),
  }),
});

const inputArb: fc.Arbitrary<NetworkHealthInput> = fc.record({
  snapshot: fc.option(snapshotArb, { nil: null }),
  incidents: incidentsArb,
  sumoStatus: fc.option(sumoStatusArb, { nil: null }),
  telemetryStatus: fc.option(telemetryStatusArb, { nil: null }),
});

function expectedAffectedRouteCount(input: NetworkHealthInput): number {
  const routes = new Set<string>();
  for (const incident of input.incidents) {
    if (incident.status !== 'ACTIVE') continue;
    for (const routeId of incident.affectedRouteIds ?? []) {
      if (routeId !== '') routes.add(routeId);
    }
  }
  return routes.size;
}

describe('deriveNetworkHealth (ui-ux-hardening property 11)', () => {
  it('nulls absent payload fields and zeroes absent snapshot counts', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const summary = deriveNetworkHealth(input);
        if (input.snapshot === null) {
          expect(summary.activeBusCount).toBe(0);
          expect(summary.bunchedPairCount).toBe(0);
        }
        if (input.sumoStatus === null) {
          expect(summary.sumoConnected).toBeNull();
          expect(summary.sumoVehicleCount).toBeNull();
        }
        if (input.telemetryStatus === null) {
          expect(summary.springConnected).toBeNull();
          expect(summary.postgresConnected).toBeNull();
          expect(summary.mongoConnected).toBeNull();
        }
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('counts active buses exactly and distinct affected routes across ACTIVE incidents', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const summary = deriveNetworkHealth(input);
        const outOfService = new Set(['', 'OUT_OF_SERVICE', 'DEPOT']);
        const expectedActiveBuses =
          input.snapshot === null
            ? 0
            : input.snapshot.buses.filter(
                (bus) => bus.bunchingStatus !== null && !outOfService.has(bus.bunchingStatus),
              ).length;
        expect(summary.activeBusCount).toBe(expectedActiveBuses);
        expect(summary.affectedRouteCount).toBe(expectedAffectedRouteCount(input));
        expect(summary.activeIncidentCount).toBe(
          input.incidents.filter((incident) => incident.status === 'ACTIVE').length,
        );
        return true;
      }),
      { numRuns: 150 },
    );
  });

  it('prefers the SUMO status payload for source mode over snapshot config', () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const summary = deriveNetworkHealth(input);
        const expected =
          input.sumoStatus?.sourceMode ??
          input.snapshot?.config.sourceMode ??
          null;
        expect(summary.sourceMode).toBe(expected);
        return true;
      }),
      { numRuns: 150 },
    );

    const input: NetworkHealthInput = {
      snapshot: {
        buses: [],
        kpis: { bunchedPairsCount: 0, headwayCV: 0, activeHoldsCount: 0 },
        config: { sourceMode: 'INTERNAL_PHYSICS', running: true },
      },
      incidents: [],
      sumoStatus: {
        sourceMode: 'EXTERNAL_TRACI',
        traciStatus: { connected: true, mappedVehicles: 42 },
      },
      telemetryStatus: null,
    };
    const summary = deriveNetworkHealth(input);
    expect(summary.sourceMode).toBe('EXTERNAL_TRACI');
    expect(summary.sumoConnected).toBe(true);
    expect(summary.sumoVehicleCount).toBe(42);
    expect(summary.lastSnapshotAt).toBeNull();
    expect(summary.runCount).toBeNull();
  });

  it('carries snapshot KPI figures and telemetry store figures through unchanged', () => {
    const input: NetworkHealthInput = {
      snapshot: {
        buses: [{ bunchingStatus: 'NORMAL' }, { bunchingStatus: 'OUT_OF_SERVICE' }, { bunchingStatus: 'BUNCHED' }],
        kpis: { bunchedPairsCount: 4, headwayCV: 0.21, activeHoldsCount: 2 },
        config: { sourceMode: 'EXTERNAL_TRACI', running: true },
      },
      incidents: [
        { status: 'ACTIVE', affectedRouteIds: ['CAS_L01', 'CAS_L02'] },
        { status: 'ACTIVE', affectedRouteIds: ['CAS_L02', ''] },
        { status: 'RESOLVED', affectedRouteIds: ['CAS_L03'] },
      ],
      sumoStatus: null,
      telemetryStatus: {
        springConnected: true,
        lastSnapshotAt: '2026-02-03T10:00:00Z',
        relationalStore: { connected: true, runsCount: 17 },
        telemetryStore: {
          connected: true,
          collectionCounts: { telemetry_events: 10, snapshots: 5, runs: 2 },
        },
      },
    };
    const summary = deriveNetworkHealth(input);
    expect(summary.activeBusCount).toBe(2);
    expect(summary.bunchedPairCount).toBe(4);
    expect(summary.headwayCvPct).toBe(0.21);
    expect(summary.activeHoldsCount).toBe(2);
    expect(summary.activeIncidentCount).toBe(2);
    expect(summary.affectedRouteCount).toBe(2);
    expect(summary.sourceMode).toBe('EXTERNAL_TRACI');
    expect(summary.springConnected).toBe(true);
    expect(summary.postgresConnected).toBe(true);
    expect(summary.mongoConnected).toBe(true);
    expect(summary.telemetryDocCount).toBe(17);
    expect(summary.lastSnapshotAt).toBe('2026-02-03T10:00:00Z');
    expect(summary.runCount).toBe(17);
  });
});
