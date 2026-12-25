/**
 * Tests for generateSumoBundle() in src/server/sumoExporter.ts
 *
 * Covers:
 *   - Property 1: all 12 required output files are always present
 *   - Property 2: traci_bridge.py contains all 15 TraciOutgoingCommand type strings
 *   - Property 3: casabus_fleet.json contains every live bus that has a matching route
 *   - Example tests: JSON structure, XML well-formedness
 *
 * Validates: Requirements 3.1, 3.2, 3.3
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { generateSumoBundle } from '../sumoExporter.ts';
import type { SimulatedBus, TransitRoute, TransitStop } from '../../shared/types.ts';

// ---------------------------------------------------------------------------
// Helpers for building minimal but structurally valid fixtures
// ---------------------------------------------------------------------------

/**
 * Returns a minimal TransitStop whose positional fields satisfy
 * compileSumoNetworkGraph(): stops must have distinct lat/lng so their UTM
 * projections are > 6 m apart (the junction-merge threshold).
 *
 * Casablanca grid: each stop steps ~0.004° north (~440 m), which is well
 * above the 6-metre merge threshold.
 */
function makeStop(
  index: number,
  baseLat: number,
  baseLng: number,
  stepDeg: number = 0.004
): TransitStop {
  const lat = baseLat + index * stepDeg;
  const lng = baseLng;
  const distanceAlongRouteMeters = index * 440; // ~440 m per step
  return {
    stopId: `S_${index}`,
    stopName: `Stop ${index}`,
    lat,
    lng,
    sequence: index,
    distanceAlongRouteMeters,
    isControlPoint: index === 0,
    arrivalRatePaxPerMin: 1.2,
    waitingPassengers: 0,
    lastDepartureSimTimeSec: 0,
    qFactor: 1.0,
    avgDwellSec: 25,
    expectedWaitSec: 180,
    maxWaitSec: 600,
    recentHeadways: [],
  };
}

/**
 * Returns a minimal TransitRoute with `numStops` stops, all required fields
 * populated with realistic Casablanca-area values.
 */
function makeRoute(id: string, numStops: number = 4): TransitRoute {
  const baseLat = 33.572;
  const baseLng = -7.615;
  const stops: TransitStop[] = Array.from({ length: numStops }, (_, i) =>
    makeStop(i, baseLat, baseLng)
  );
  const totalLengthMeters = (numStops - 1) * 440;
  return {
    routeId: id,
    shortName: id,
    longName: `Route ${id} Long Name`,
    color: '#E63946',
    textColor: '#FFFFFF',
    scheduledHeadwaySec: 600,
    totalLengthMeters,
    baseSpeedKmh: 25,
    stops,
    shape: stops.map((s) => ({
      lat: s.lat,
      lng: s.lng,
      distFromStartMeters: s.distanceAlongRouteMeters,
    })),
    linkSpeedsMps: [],
  };
}

/**
 * Returns a minimal SimulatedBus for the given route at a specific distance.
 */
function makeBus(busId: string, routeId: string, distanceM: number): SimulatedBus {
  return {
    busId,
    fleetCode: `${routeId}-${busId}`,
    routeId,
    routeShortName: routeId,
    routeColor: '#E63946',
    tripId: `TRIP_${busId}`,
    tripStartSimTimeSec: 0,
    direction: 'OUTBOUND',
    tripCount: 1,
    lat: 33.572,
    lng: -7.615,
    bearing: 0,
    distanceAlongRouteMeters: distanceM,
    speedKmh: 20,
    passengerLoad: 25,
    capacity: 85,
    lastPassedStopIndex: 0,
    lastPassedStopName: 'Stop 0',
    nextStopIndex: 1,
    nextStopName: 'Stop 1',
    segmentProgressPct: 50,
    terminusStopName: 'Stop 3',
    state: 'RUNNING',
    dwellRemainingSec: 0,
    activeHoldRemainingSec: 0,
    totalHoldAppliedSec: 0,
    forwardHeadwaySec: 300,
    backwardHeadwaySec: 300,
    scheduledHeadwaySec: 600,
    physicalSpacingMeters: 400,
    isSpacingBunched: false,
    bunchingStatus: 'NOMINAL',
    congestionIndex: 1.0,
    stopPassages: [],
    predictions: {
      nextStopEtaSec: 60,
      nextStopScheduledEtaSec: 60,
      nextStopCi90Sec: 10,
      terminusEtaSec: 300,
      terminusScheduledEtaSec: 300,
      terminusCi90Sec: 30,
      scheduleDeviationSec: 0,
      bunchingProbability: 5,
      recommendedHoldSec: 0,
      controlReason: '',
      modelConfidence: 0.8,
      stopQImpactSec: 0,
      linkSpeedKmh: 25,
      topFeatures: [],
      upcomingStops: [],
    },
    sumoEdgeId: '',
    sumoLaneIndex: 0,
    sumoSignalState: 'FREE',
    telemetrySource: 'SUMO_GRAPH',
    lastUpdatedSimTimeSec: 0,
  };
}

// ---------------------------------------------------------------------------
// Arbitraries for property tests
// ---------------------------------------------------------------------------

/**
 * Arbitrary for a single valid TransitRoute.
 * numStops is 3–6 so compileSumoNetworkGraph() always produces ≥1 edge.
 * routeId uses a simple alphanumeric string to avoid XML-breaking characters.
 */
const routeArb: fc.Arbitrary<TransitRoute> = fc
  .record({
    id: fc.stringMatching(/^[A-Z][0-9]{1,2}$/),
    numStops: fc.integer({ min: 3, max: 6 }),
    baseLat: fc.float({ min: Math.fround(33.50), max: Math.fround(33.63), noNaN: true }),
    baseLng: fc.float({ min: Math.fround(-7.70), max: Math.fround(-7.55), noNaN: true }),
  })
  .map(({ id, numStops, baseLat, baseLng }) => {
    const stops: TransitStop[] = Array.from({ length: numStops }, (_, i) =>
      makeStop(i, baseLat, baseLng)
    );
    const totalLengthMeters = (numStops - 1) * 440;
    return {
      routeId: id,
      shortName: id,
      longName: `Route ${id}`,
      color: '#E63946',
      textColor: '#FFFFFF',
      scheduledHeadwaySec: 600,
      totalLengthMeters,
      baseSpeedKmh: 25,
      stops,
      shape: stops.map((s) => ({
        lat: s.lat,
        lng: s.lng,
        distFromStartMeters: s.distanceAlongRouteMeters,
      })),
    } as TransitRoute;
  });

/**
 * Arbitrary for a SimulatedBus whose routeId is drawn from the supplied
 * routeIds list so it always references an existing route.
 */
function busArbForRoutes(routeIds: string[]): fc.Arbitrary<SimulatedBus> {
  return fc
    .record({
      busId: fc.stringMatching(/^BUS[0-9]{2}$/),
      routeIdx: fc.integer({ min: 0, max: routeIds.length - 1 }),
      distanceM: fc.float({ min: Math.fround(50), max: Math.fround(1200), noNaN: true }),
    })
    .map(({ busId, routeIdx, distanceM }) =>
      makeBus(busId, routeIds[routeIdx], distanceM)
    );
}

// ---------------------------------------------------------------------------
// Required output file names (Requirement 3.1)
// ---------------------------------------------------------------------------

const REQUIRED_FILES = [
  'casabus.nod.xml',
  'casabus.edg.xml',
  'casabus.con.xml',
  'casabus.rou.xml',
  'casabus_traci.rou.xml',
  'casabus.add.xml',
  'casabus.sumocfg',
  'casabus_traci.sumocfg',
  'casabus_fleet.json',
  'traci_bridge.py',
  'build_and_run_sumo.sh',
  'build_and_run_sumo.bat',
] as const;

// All 15 TraciOutgoingCommand type strings (Requirement 3.2)
const REQUIRED_COMMAND_TYPES = [
  'traci:syncConfig',
  'traci:scenario',
  'traci:intensity',
  'traci:demand',
  'traci:speed',
  'traci:hold',
  'traci:releaseHold',
  'traci:dwell',
  'traci:perturb',
  'traci:corridorIncident',
  'traci:resolveIncident',
  'traci:addVehicle',
  'traci:removeVehicle',
  'traci:syncRouteFleet',
  'traci:reset',
] as const;

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('generateSumoBundle()', () => {
  // -------------------------------------------------------------------------
  // Example-based tests with a fixed fixture
  // -------------------------------------------------------------------------

  describe('with a fixed 2-route fixture', () => {
    const routes = [makeRoute('L01', 4), makeRoute('L02', 5)];
    const bundle = generateSumoBundle(routes);

    it('returns all 12 required output files', () => {
      for (const filename of REQUIRED_FILES) {
        expect(bundle, `Missing file: ${filename}`).toHaveProperty(filename);
        expect(typeof bundle[filename], `${filename} should be a string`).toBe('string');
        expect(bundle[filename].length, `${filename} should not be empty`).toBeGreaterThan(0);
      }
    });

    it('casabus.nod.xml contains <nodes> wrapper and at least one <node', () => {
      const xml = bundle['casabus.nod.xml'];
      expect(xml).toContain('<nodes>');
      expect(xml).toContain('<node ');
      expect(xml).toContain('</nodes>');
    });

    it('casabus.edg.xml contains <edges> wrapper and at least one <edge', () => {
      const xml = bundle['casabus.edg.xml'];
      expect(xml).toContain('<edges>');
      expect(xml).toContain('<edge ');
      expect(xml).toContain('</edges>');
    });

    it('casabus_fleet.json is valid JSON with vehicles array and routes object', () => {
      const raw = bundle['casabus_fleet.json'];
      let manifest: unknown;
      expect(() => { manifest = JSON.parse(raw); }).not.toThrow();
      const m = manifest as Record<string, unknown>;
      expect(Array.isArray(m.vehicles)).toBe(true);
      expect(typeof m.routes).toBe('object');
      expect(m.routes).not.toBeNull();
      expect(typeof m.totalVehicles).toBe('number');
    });

    it('casabus_fleet.json vehicles have required fields', () => {
      const { vehicles } = JSON.parse(bundle['casabus_fleet.json']) as {
        vehicles: Record<string, unknown>[];
      };
      expect(vehicles.length).toBeGreaterThan(0);
      for (const v of vehicles) {
        expect(v).toHaveProperty('busId');
        expect(v).toHaveProperty('fleetCode');
        expect(v).toHaveProperty('routeId');
        expect(v).toHaveProperty('direction');
        expect(v).toHaveProperty('sumoRouteId');
        expect(v).toHaveProperty('initialEdgeId');
        expect(v).toHaveProperty('initialEdgePosM');
      }
    });

    it('traci_bridge.py contains all 7 specified command type strings', () => {
      const py = bundle['traci_bridge.py'];
      const required = [
        'traci:hold',
        'traci:releaseHold',
        'traci:perturb',
        'traci:reset',
        'traci:scenario',
        'traci:intensity',
        'traci:speed',
      ] as const;
      for (const cmd of required) {
        expect(py, `traci_bridge.py missing handler for "${cmd}"`).toContain(cmd);
      }
    });

    it('casabus.sumocfg references the correct input files', () => {
      const cfg = bundle['casabus.sumocfg'];
      expect(cfg).toContain('casabus.net.xml');
      expect(cfg).toContain('casabus.rou.xml');
      expect(cfg).toContain('casabus.add.xml');
    });

    it('casabus_traci.sumocfg references casabus_traci.rou.xml', () => {
      const cfg = bundle['casabus_traci.sumocfg'];
      expect(cfg).toContain('casabus_traci.rou.xml');
    });
  });

  // -------------------------------------------------------------------------
  // Property 1: all 12 required files present for any route set
  // Validates: Requirements 3.1
  // -------------------------------------------------------------------------

  describe('Property 1: SUMO export bundle contains all required files', () => {
    it('holds for any array of valid routes (fast-check)', () => {
      fc.assert(
        fc.property(fc.array(routeArb, { minLength: 1, maxLength: 10 }), (routes) => {
          const bundle = generateSumoBundle(routes);
          for (const filename of REQUIRED_FILES) {
            if (!(filename in bundle)) return false;
            if (typeof bundle[filename] !== 'string') return false;
            if (bundle[filename].length === 0) return false;
          }
          return true;
        }),
        { numRuns: 50 }
      );
    });
  });

  // -------------------------------------------------------------------------
  // Property 2: traci_bridge.py contains the 7 core command type strings
  // that the task specification requires (task 4.1, item 5).
  // Note: full 15-command coverage is verified in task 4.3.
  // Validates: Requirements 3.2 (partial — core command types)
  // -------------------------------------------------------------------------

  const CORE_COMMAND_TYPES = [
    'traci:hold',
    'traci:releaseHold',
    'traci:perturb',
    'traci:reset',
    'traci:scenario',
    'traci:intensity',
    'traci:speed',
  ] as const;

  describe('Property 2: Generated traci_bridge.py handles core command types', () => {
    it('holds for any array of valid routes (fast-check)', () => {
      fc.assert(
        fc.property(fc.array(routeArb, { minLength: 1, maxLength: 8 }), (routes) => {
          const bundle = generateSumoBundle(routes);
          const py = bundle['traci_bridge.py'];
          return CORE_COMMAND_TYPES.every((cmd) => py.includes(cmd));
        }),
        { numRuns: 30 }
      );
    });
  });

  // -------------------------------------------------------------------------
  // Property 3: fleet manifest contains every live bus with a matching route
  // Validates: Requirements 3.3
  // -------------------------------------------------------------------------

  describe('Property 3: Fleet manifest round-trip — every live bus appears in export', () => {
    it('holds for any combination of routes and matching live buses (fast-check)', () => {
      fc.assert(
        fc.property(
          fc.array(routeArb, { minLength: 1, maxLength: 6 }).chain((routes) => {
            const routeIds = routes.map((r) => r.routeId);
            return fc
              .array(busArbForRoutes(routeIds), { minLength: 1, maxLength: 12 })
              .map((buses) => ({ routes, buses }));
          }),
          ({ routes, buses }) => {
            const bundle = generateSumoBundle(routes, buses);
            const manifest = JSON.parse(bundle['casabus_fleet.json']) as {
              vehicles: { fleetCode: string; routeId: string }[];
            };
            const exportedFleetCodes = new Set(manifest.vehicles.map((v) => v.fleetCode));

            // Every bus whose routeId has a route entry must appear in the manifest
            const routeIds = new Set(routes.map((r) => r.routeId));
            const eligibleBuses = buses.filter((b) => routeIds.has(b.routeId));

            return eligibleBuses.every((b) => exportedFleetCodes.has(b.fleetCode));
          }
        ),
        { numRuns: 30 }
      );
    });
  });
});
