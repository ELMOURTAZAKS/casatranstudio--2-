import test from 'node:test';
import assert from 'node:assert/strict';
import { solvePlanningOptimization } from './planningOptimizer.ts';

test('solvePlanningOptimization satisfies fleet feasibility constraint', () => {
  const result = solvePlanningOptimization({
    routeId: 'L05',
    oneWayCycleTimeMin: 30,
    currentHeadwayMin: 8,
    currentLayoverMin: 5,
    currentFleetCount: 6,
    availableFleetCount: 14,
    demandMultiplier: 1.2,
    historicalDelayMeanSec: 120,
    historicalHeadwayCvPct: 28,
    serviceStart: '05:30',
    serviceEnd: '22:30',
  });

  assert.equal(result.solver, 'DISCRETE_PLANNING_SOLVER');
  assert.ok(result.suggestedFleetCount >= Math.ceil(result.roundTripCycleMin / result.suggestedHeadwayMin));
  assert.ok(result.suggestedFleetCount <= 14);
  assert.ok(result.suggestedLayoverMin >= 5);
  assert.equal(result.suggestedHeadwaySec, result.suggestedHeadwayMin * 60);
  assert.ok(result.estimatedDailyTrips > 0);
});

test('solvePlanningOptimization widens headway cleanly when available fleet is tight', () => {
  const result = solvePlanningOptimization({
    routeId: 'L900',
    oneWayCycleTimeMin: 40,
    currentHeadwayMin: 6,
    currentLayoverMin: 4,
    currentFleetCount: 5,
    availableFleetCount: 5,
    historicalDelayMeanSec: 60,
  });

  assert.ok(result.suggestedFleetCount <= 5);
  assert.ok(result.suggestedHeadwayMin >= Math.ceil(result.roundTripCycleMin / 5));
});
