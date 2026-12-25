import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeScheduleFeasibility,
  generateVehicleBlocksAndTrips,
} from './vehicleBlocking.ts';
import { buildPreloadedCasablancaRoutes } from './gtfsData.ts';

test('computeScheduleFeasibility calculates required fleet from cycle time and headway', () => {
  const result = computeScheduleFeasibility({
    totalLengthMeters: 12000,
    baseSpeedKmh: 22,
    stopsCount: 14,
    headwaySec: 600, // 10 min headway
    layoverMin: 6,
    serviceStart: '05:30',
    serviceEnd: '22:30',
    targetFleetCount: 8,
    availableDepotFleetCount: 10,
  });

  assert.equal(result.roundTripCycleMin > 50, true);
  assert.equal(result.minRequiredFleet, Math.ceil(result.roundTripCycleMin / 10));
  assert.equal(result.fleetSufficientForHeadway, result.minRequiredFleet <= 8);
  assert.equal(result.depotPoolSufficient, true);
});

test('computeScheduleFeasibility flags deficit when target fleet is below required fleet', () => {
  const result = computeScheduleFeasibility({
    totalLengthMeters: 18000,
    baseSpeedKmh: 20,
    stopsCount: 16,
    headwaySec: 360, // 6 min headway
    layoverMin: 6,
    serviceStart: '05:30',
    serviceEnd: '22:30',
    targetFleetCount: 4,
    availableDepotFleetCount: 6,
  });

  assert.equal(result.fleetSufficientForHeadway, false);
  assert.equal(result.feasible, false);
  assert.equal(result.minRequiredFleet > 4, true);
});

test('generateVehicleBlocksAndTrips builds blocks and assigned trips deterministically', () => {
  const route = buildPreloadedCasablancaRoutes()[0];
  const candidateBuses = [
    { busId: 'BUS_01', fleetCode: 'L05-01', depotId: 'DEPOT_BERNOUSSI' },
    { busId: 'BUS_02', fleetCode: 'L05-02', depotId: 'DEPOT_BERNOUSSI' },
    { busId: 'BUS_03', fleetCode: 'L05-03', depotId: 'DEPOT_BERNOUSSI' },
  ];

  const generated = generateVehicleBlocksAndTrips({
    route,
    planId: 'PLAN_TEST_V1',
    headwaySec: 600,
    layoverMin: 6,
    serviceStart: '06:00',
    serviceEnd: '12:00',
    targetFleetCount: 4,
    candidateBuses,
    isDefaultGtfs: false,
  });

  assert.equal(generated.blocks.length, 4);
  assert.equal(generated.blocks[0].assignedBusId, 'BUS_01');
  assert.equal(generated.blocks[3].assignedBusId, null);
  assert.equal(generated.trips.length > 10, true);
  assert.equal(generated.trips[0].stopTimes.length, route.stops.length);
});
