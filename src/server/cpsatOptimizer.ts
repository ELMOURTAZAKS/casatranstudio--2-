import type {
  BunchingStatus,
  BusDirection,
  SimulatedBus,
  SimulationSnapshot,
  TransitRoute,
} from '../shared/types.ts';

export interface CpSatBusDecision {
  busId: string;
  fleetCode: string;
  routeId: string;
  routeShortName: string;
  routeColor: string;
  direction: BusDirection;
  nextStopName: string;
  bunchingStatus: BunchingStatus;
  passengerLoad: number;
  currentForwardHeadwaySec: number;
  projectedForwardHeadwaySec: number;
  scheduledHeadwaySec: number;
  currentSpacingMeters: number;
  projectedSpacingMeters: number;
  recommendedHoldSec: number;
  reason: string;
}

export interface CpSatOptimizationResult {
  status: 'OPTIMAL' | 'NO_ACTION_NEEDED';
  solver: string;
  solveTimeMs: number;
  applied: boolean;
  corridorsSolved: number;
  holdsRecommendedCount: number;
  totalHoldAddedSec: number;
  before: {
    bunchedCount: number;
    convergingCount: number;
    headwayCV: number;
  };
  afterProjected: {
    bunchedCount: number;
    convergingCount: number;
    headwayCV: number;
  };
  decisions: CpSatBusDecision[];
}

const DISCRETE_HOLD_GRID = [0, 15, 25, 35, 45, 60, 75, 90];

function computeHeadwayCv(
  items: { forwardHeadwaySec: number; scheduledHeadwaySec: number }[]
): number {
  if (items.length === 0) return 0;
  const norm = items.map((x) => x.forwardHeadwaySec / Math.max(60, x.scheduledHeadwaySec));
  const mean = norm.reduce((s, v) => s + v, 0) / norm.length;
  const variance = norm.reduce((s, v) => s + (v - mean) ** 2, 0) / norm.length;
  return mean > 0 ? Number(((Math.sqrt(variance) / mean) * 100).toFixed(1)) : 0;
}

export function optimizeNetworkHoldings(
  snapshot: SimulationSnapshot,
  options?: { routeId?: string; maxHoldSec?: number }
): Omit<CpSatOptimizationResult, 'applied'> {
  const startNs = performance.now();
  const maxHold = Math.max(30, Math.min(90, options?.maxHoldSec ?? snapshot.config.maxHoldSec ?? 90));
  const holdChoices = DISCRETE_HOLD_GRID.filter((v) => v <= maxHold);

  const routeMap = new Map<string, TransitRoute>(
    snapshot.routes.map((r) => [r.routeId, r])
  );

  const candidateBuses = options?.routeId
    ? snapshot.buses.filter((b) => b.routeId === options.routeId)
    : snapshot.buses;

  const grouped = new Map<string, SimulatedBus[]>();
  for (const bus of candidateBuses) {
    const key = `${bus.routeId}::${bus.direction}`;
    const list = grouped.get(key) ?? [];
    list.push(bus);
    grouped.set(key, list);
  }

  const decisions: CpSatBusDecision[] = [];
  const projectedByBusId = new Map<
    string,
    { forwardHeadwaySec: number; scheduledHeadwaySec: number; status: BunchingStatus }
  >();

  let corridorsSolved = 0;

  for (const [key, fleet] of grouped.entries()) {
    const [routeId, dir] = key.split('::') as [string, BusDirection];
    const route = routeMap.get(routeId);
    if (!route || fleet.length === 0) continue;

    const totalLen = Math.max(100, route.totalLengthMeters);
    const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
    const targetH = Math.max(180, route.scheduledHeadwaySec);

    const dirFleet = [...fleet].sort((a, b) => {
      const da = dir === 'INBOUND' ? totalLen - a.distanceAlongRouteMeters : a.distanceAlongRouteMeters;
      const db = dir === 'INBOUND' ? totalLen - b.distanceAlongRouteMeters : b.distanceAlongRouteMeters;
      return da - db;
    });

    corridorsSolved += 1;

    const domains: number[][] = dirFleet.map((bus, idx) => {
      const hasLead = idx < dirFleet.length - 1;
      if (!hasLead) return [0];
      if (bus.state === 'LAYOVER' || bus.activeHoldRemainingSec >= 10) return [0];

      const needsHelp =
        bus.isSpacingBunched ||
        bus.bunchingStatus === 'BUNCHED' ||
        bus.bunchingStatus === 'CONVERGING' ||
        bus.forwardHeadwaySec < targetH * 0.85 ||
        bus.physicalSpacingMeters < Math.round(targetH * baseSpeedMps * 0.8);

      if (!needsHelp) return [0];
      return holdChoices;
    });

    const followerHws = dirFleet
      .slice(0, Math.max(0, dirFleet.length - 1))
      .map((b) => b.forwardHeadwaySec);
    const chainMeanHw =
      followerHws.length > 0
        ? followerHws.reduce((s, v) => s + v, 0) / followerHws.length
        : targetH;
    const eqTargetH = Math.min(targetH, Math.max(targetH * 0.65, chainMeanHw));

    let bestHolds = new Array<number>(dirFleet.length).fill(0);
    let bestCost = Number.POSITIVE_INFINITY;
    const currentHolds = new Array<number>(dirFleet.length).fill(0);

    const evaluateSolution = () => {
      let cost = 0;
      for (let i = 0; i < dirFleet.length; i++) {
        const bus = dirFleet[i];
        const hSelf = currentHolds[i];
        const hasLead = i < dirFleet.length - 1;
        const hLead = hasLead ? currentHolds[i + 1] : 0;

        if (hasLead) {
          const projH = Math.max(15, bus.forwardHeadwaySec + hSelf - hLead);
          const projSpace = Math.max(10, Math.round(projH * baseSpeedMps));
          const dev = Math.abs(projH - eqTargetH);
          cost += dev * 1.4;

          if (projH < targetH * 0.45 || projSpace < 320) {
            const deficit = Math.max(targetH * 0.45 - projH, (320 - projSpace) / baseSpeedMps);
            cost += deficit * deficit * 0.35 + 140;
          } else if (projH < targetH * 0.72) {
            cost += (targetH * 0.72 - projH) * 1.8;
          }
        }

        if (hSelf > 0) {
          const stopWait = route.stops[bus.nextStopIndex]?.waitingPassengers ?? 6;
          const paxWeight = 0.012 * (bus.passengerLoad + 0.5 * stopWait);
          cost += hSelf * (0.35 + paxWeight);
        }
      }
      return cost;
    };

    const search = (idx: number) => {
      if (idx === dirFleet.length) {
        const cost = evaluateSolution();
        if (cost < bestCost) {
          bestCost = cost;
          bestHolds = [...currentHolds];
        }
        return;
      }
      for (const candidateHold of domains[idx]) {
        currentHolds[idx] = candidateHold;
        search(idx + 1);
      }
    };

    search(0);

    for (let i = 0; i < dirFleet.length; i++) {
      const bus = dirFleet[i];
      const hSelf = bestHolds[i];
      const hasLead = i < dirFleet.length - 1;
      const hLead = hasLead ? bestHolds[i + 1] : 0;
      const projH = hasLead
        ? Math.max(15, Math.round(bus.forwardHeadwaySec + hSelf - hLead))
        : bus.forwardHeadwaySec;
      const projSpace = hasLead
        ? Math.max(10, Math.round(bus.physicalSpacingMeters + (hSelf - hLead) * baseSpeedMps))
        : bus.physicalSpacingMeters;

      const projRatio = projH / targetH;
      let projStatus: BunchingStatus = 'NOMINAL';
      if (hasLead && (projRatio < 0.42 || projSpace < 300)) projStatus = 'BUNCHED';
      else if (hasLead && projRatio < 0.72) projStatus = 'CONVERGING';

      projectedByBusId.set(bus.busId, {
        forwardHeadwaySec: projH,
        scheduledHeadwaySec: bus.scheduledHeadwaySec,
        status: projStatus,
      });

      if (hSelf >= 10 || bus.bunchingStatus !== 'NOMINAL' || bus.isSpacingBunched) {
        let reason = 'Spacing balanced; no hold needed.';
        if (hSelf >= 10) {
          reason =
            bus.physicalSpacingMeters < 300
              ? `Hold ${hSelf}s at ${bus.nextStopName} to separate <300m convoy (${bus.physicalSpacingMeters}m → ${projSpace}m).`
              : `Hold ${hSelf}s to recover forward gap (${bus.forwardHeadwaySec}s → ${projH}s vs ${targetH}s target).`;
        } else if (!hasLead) {
          reason = 'Direction leader — kept moving so trailing bus can restore spacing.';
        }

        decisions.push({
          busId: bus.busId,
          fleetCode: bus.fleetCode,
          routeId: bus.routeId,
          routeShortName: bus.routeShortName,
          routeColor: bus.routeColor,
          direction: bus.direction,
          nextStopName: bus.nextStopName,
          bunchingStatus: bus.bunchingStatus,
          passengerLoad: bus.passengerLoad,
          currentForwardHeadwaySec: bus.forwardHeadwaySec,
          projectedForwardHeadwaySec: projH,
          scheduledHeadwaySec: bus.scheduledHeadwaySec,
          currentSpacingMeters: bus.physicalSpacingMeters,
          projectedSpacingMeters: projSpace,
          recommendedHoldSec: hSelf,
          reason,
        });
      }
    }
  }

  decisions.sort((a, b) => {
    if (b.recommendedHoldSec !== a.recommendedHoldSec) {
      return b.recommendedHoldSec - a.recommendedHoldSec;
    }
    return a.currentForwardHeadwaySec - b.currentForwardHeadwaySec;
  });

  const beforeBunched = candidateBuses.filter((b) => b.bunchingStatus === 'BUNCHED').length;
  const beforeConv = candidateBuses.filter((b) => b.bunchingStatus === 'CONVERGING').length;
  const beforeCv = computeHeadwayCv(candidateBuses);

  const projValues = candidateBuses.map(
    (b) =>
      projectedByBusId.get(b.busId) ?? {
        forwardHeadwaySec: b.forwardHeadwaySec,
        scheduledHeadwaySec: b.scheduledHeadwaySec,
        status: b.bunchingStatus,
      }
  );
  const afterBunched = projValues.filter((v) => v.status === 'BUNCHED').length;
  const afterConv = projValues.filter((v) => v.status === 'CONVERGING').length;
  const afterCv = computeHeadwayCv(projValues);

  const activeHolds = decisions.filter((d) => d.recommendedHoldSec >= 10);
  const solveTimeMs = Number((performance.now() - startNs).toFixed(2));

  return {
    status: activeHolds.length > 0 ? 'OPTIMAL' : 'NO_ACTION_NEEDED',
    solver: 'DISCRETE_CP_SAT (Branch & Bound)',
    solveTimeMs,
    corridorsSolved,
    holdsRecommendedCount: activeHolds.length,
    totalHoldAddedSec: activeHolds.reduce((s, d) => s + d.recommendedHoldSec, 0),
    before: {
      bunchedCount: beforeBunched,
      convergingCount: beforeConv,
      headwayCV: beforeCv,
    },
    afterProjected: {
      bunchedCount: afterBunched,
      convergingCount: afterConv,
      headwayCV: afterCv,
    },
    decisions,
  };
}
