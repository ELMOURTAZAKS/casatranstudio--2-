export interface PlanningOptimizationInput {
  routeId: string;
  oneWayCycleTimeMin: number;
  currentHeadwayMin: number;
  currentLayoverMin: number;
  currentFleetCount: number;
  availableFleetCount: number;
  demandMultiplier?: number;
  historicalDelayMeanSec?: number;
  historicalHeadwayCvPct?: number;
  targetHeadwayMin?: number;
  serviceStart?: string;
  serviceEnd?: string;
}

export interface PlanningOptimizationResult {
  status: 'OPTIMAL' | 'FEASIBLE';
  solver: 'OR_TOOLS_CP_SAT' | 'DISCRETE_PLANNING_SOLVER';
  routeId: string;
  suggestedHeadwayMin: number;
  suggestedHeadwaySec: number;
  suggestedLayoverMin: number;
  suggestedFleetCount: number;
  suggestedBlocksCount: number;
  roundTripCycleMin: number;
  utilizationPct: number;
  expectedWaitMin: number;
  estimatedDailyTrips: number;
  historicalDelayAppliedSec: number;
  rationale: string;
}

function parseMinutes(hhmm: string, fallback: number): number {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallback;
  return Number(match[1]) * 60 + Number(match[2]);
}

/**
 * Discrete constrained planning optimizer used when FastAPI OR-Tools CP-SAT is offline.
 * Chooses (headwayMin, layoverMin, fleetCount) minimizing a weighted objective of:
 *   - passenger expected waiting time (headway / 2)
 *   - deviation from requested target headway
 *   - operating fleet cost
 *   - insufficient recovery buffer vs observed corridor delay
 * Subject to: fleet * headway >= 2 * (oneWayCycle + layover) and fleet <= availableFleet.
 */
export function solvePlanningOptimization(
  input: PlanningOptimizationInput
): PlanningOptimizationResult {
  const oneWay = Math.max(12, Math.round(input.oneWayCycleTimeMin));
  const maxFleet = Math.max(2, Math.floor(input.availableFleetCount || input.currentFleetCount || 6));
  const demand = Math.max(0.6, Math.min(2.0, input.demandMultiplier ?? 1.0));
  const delaySec = Math.max(0, Math.round(input.historicalDelayMeanSec ?? 90));
  const cvPct = Math.max(0, Math.min(120, input.historicalHeadwayCvPct ?? 24));

  // Minimum layover per terminus covers observed average delay plus a 10% cycle reliability buffer
  const delayBufferMin = Math.ceil(delaySec / 60);
  const cvBufferMin = cvPct > 30 ? 2 : cvPct > 20 ? 1 : 0;
  const minLayover = Math.max(4, Math.min(15, Math.ceil(oneWay * 0.1) + delayBufferMin + cvBufferMin));
  const targetH = Math.max(4, Math.min(30, Math.round(input.targetHeadwayMin ?? input.currentHeadwayMin)));

  const startMin = parseMinutes(input.serviceStart ?? '05:30', 330);
  const endMin = parseMinutes(input.serviceEnd ?? '22:30', 1350);
  const spanMin = Math.max(120, endMin > startMin ? endMin - startMin : 1020);

  let bestScore = Number.POSITIVE_INFINITY;
  let best = {
    headwayMin: targetH,
    layoverMin: minLayover,
    fleetCount: Math.max(2, Math.min(maxFleet, input.currentFleetCount || 4)),
    roundTripCycleMin: oneWay * 2 + minLayover * 2,
  };

  for (let layover = minLayover; layover <= Math.min(18, minLayover + 6); layover++) {
    const roundTrip = oneWay * 2 + layover * 2;
    for (let headway = 4; headway <= 25; headway++) {
      const minRequiredFleet = Math.ceil(roundTrip / headway);
      if (minRequiredFleet > maxFleet) continue;

      const fleet = minRequiredFleet;
      const slack = fleet * headway - roundTrip;
      const avgWait = headway / 2;
      const score =
        avgWait * 14 * demand +
        Math.abs(headway - targetH) * 9 +
        fleet * 11 +
        (layover - minLayover) * 4 +
        slack * 0.8;

      if (score < bestScore) {
        bestScore = score;
        best = { headwayMin: headway, layoverMin: layover, fleetCount: fleet, roundTripCycleMin: roundTrip };
      }
    }
  }

  // Fallback if even headway=25 exceeds maxFleet on a very long line
  if (!Number.isFinite(bestScore)) {
    const roundTrip = oneWay * 2 + minLayover * 2;
    const headway = Math.max(5, Math.ceil(roundTrip / maxFleet));
    best = { headwayMin: headway, layoverMin: minLayover, fleetCount: maxFleet, roundTripCycleMin: roundTrip };
  }

  const utilizationPct = Number(
    Math.min(100, (best.roundTripCycleMin / Math.max(1, best.fleetCount * best.headwayMin)) * 100).toFixed(1)
  );
  const estimatedDailyTrips = Math.floor(spanMin / best.headwayMin) * 2;
  const rationale =
    `Balanced ${best.headwayMin}m headway with ${best.layoverMin}m terminus recovery ` +
    `(covers ~${delaySec}s avg delay & ${cvPct.toFixed(0)}% CV) requiring ${best.fleetCount} vehicle blocks ` +
    `(${utilizationPct}% fleet utilization).`;

  return {
    status: Number.isFinite(bestScore) ? 'OPTIMAL' : 'FEASIBLE',
    solver: 'DISCRETE_PLANNING_SOLVER',
    routeId: input.routeId,
    suggestedHeadwayMin: best.headwayMin,
    suggestedHeadwaySec: best.headwayMin * 60,
    suggestedLayoverMin: best.layoverMin,
    suggestedFleetCount: best.fleetCount,
    suggestedBlocksCount: best.fleetCount,
    roundTripCycleMin: best.roundTripCycleMin,
    utilizationPct,
    expectedWaitMin: Number((best.headwayMin / 2).toFixed(1)),
    estimatedDailyTrips,
    historicalDelayAppliedSec: delaySec,
    rationale,
  };
}
