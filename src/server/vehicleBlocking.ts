import type { BusDirection, TransitRoute } from '../shared/types.ts';

export interface FeasibilityInput {
  totalLengthMeters: number;
  baseSpeedKmh: number;
  stopsCount: number;
  headwaySec: number;
  layoverMin: number;
  serviceStart: string;
  serviceEnd: string;
  targetFleetCount: number;
  availableDepotFleetCount?: number;
}

export interface FeasibilityResult {
  oneWayRunMin: number;
  roundTripCycleMin: number;
  minRequiredFleet: number;
  feasible: boolean;
  fleetSufficientForHeadway: boolean;
  depotPoolSufficient: boolean;
  effectiveHeadwaySec: number;
  dailyTripsEstimate: number;
  warnings: string[];
}

export function formatGtfsTimeFromSeconds(totalSeconds: number): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

export function parseHhMmToSeconds(hhmm: string, fallbackSec = 5 * 3600 + 30 * 60): number {
  const parts = String(hhmm || '').split(':').map((n) => Number(n));
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    return fallbackSec;
  }
  const h = Math.max(0, Math.min(27, Math.floor(parts[0])));
  const m = Math.max(0, Math.min(59, Math.floor(parts[1])));
  return h * 3600 + m * 60;
}

export function computeScheduleFeasibility(input: FeasibilityInput): FeasibilityResult {
  const safeHeadway = Math.max(180, Math.min(3600, Math.round(input.headwaySec)));
  const safeLayover = Math.max(2, Math.min(30, Math.round(input.layoverMin)));
  const safeTargetFleet = Math.max(1, Math.round(input.targetFleetCount));
  const baseSpeedMps = Math.max(3.5, (Math.max(8, input.baseSpeedKmh) * 1000) / 3600);
  const dwellEstimateSec = Math.max(0, input.stopsCount - 2) * 14;
  const oneWayRunSec = Math.round(input.totalLengthMeters / baseSpeedMps + dwellEstimateSec);
  const oneWayRunMin = Math.max(12, Math.round(oneWayRunSec / 60));
  const roundTripCycleMin = oneWayRunMin * 2 + safeLayover * 2;
  const minRequiredFleet = Math.max(2, Math.ceil((roundTripCycleMin * 60) / safeHeadway));

  const startSec = parseHhMmToSeconds(input.serviceStart, 5 * 3600 + 30 * 60);
  const rawEndSec = parseHhMmToSeconds(input.serviceEnd, 22 * 3600 + 30 * 60);
  const endSec = Math.max(startSec + 3600, rawEndSec);
  const serviceSpanSec = endSec - startSec;
  const tripsPerDirection = Math.max(1, Math.floor(serviceSpanSec / safeHeadway) + 1);
  const dailyTripsEstimate = tripsPerDirection * 2;

  const fleetSufficientForHeadway = safeTargetFleet >= minRequiredFleet;
  const depotPoolSufficient =
    input.availableDepotFleetCount === undefined
      ? true
      : safeTargetFleet <= input.availableDepotFleetCount;
  const feasible = fleetSufficientForHeadway && depotPoolSufficient;

  const effectiveHeadwaySec = Math.max(
    safeHeadway,
    Math.round((roundTripCycleMin * 60) / safeTargetFleet)
  );

  const warnings: string[] = [];
  if (!fleetSufficientForHeadway) {
    warnings.push(
      `Target fleet (${safeTargetFleet}) is below minimum ${minRequiredFleet} buses needed for ${Math.round(
        safeHeadway / 60
      )} min headway across a ${roundTripCycleMin} min cycle (effective headway degrades to ${Math.round(
        effectiveHeadwaySec / 60
      )} min).`
    );
  }
  if (!depotPoolSufficient && input.availableDepotFleetCount !== undefined) {
    warnings.push(
      `Requested ${safeTargetFleet} buses exceeds available route + reserve pool (${input.availableDepotFleetCount} operational units).`
    );
  }

  return {
    oneWayRunMin,
    roundTripCycleMin,
    minRequiredFleet,
    feasible,
    fleetSufficientForHeadway,
    depotPoolSufficient,
    effectiveHeadwaySec,
    dailyTripsEstimate,
    warnings,
  };
}

export interface GeneratedBlock {
  blockId: string;
  planId: string;
  routeId: string;
  blockCode: string;
  assignedBusId: string | null;
  assignedFleetCode: string | null;
  depotId: string | null;
  pullOutTime: string;
  pullInTime: string;
  tripsCount: number;
  status: 'ASSIGNED' | 'UNASSIGNED';
}

export interface GeneratedTripRow {
  tripId: string;
  planId: string;
  routeId: string;
  direction: BusDirection;
  serviceId: string;
  headsign: string;
  departureTime: string;
  arrivalTime: string;
  durationMin: number;
  blockId: string;
  isDefaultGtfs: boolean;
  stopTimes: {
    tripId: string;
    stopSequence: number;
    stopId: string;
    arrivalTime: string;
    departureTime: string;
    distanceMeters: number;
  }[];
}

export function generateVehicleBlocksAndTrips(params: {
  route: TransitRoute;
  planId: string;
  headwaySec: number;
  layoverMin: number;
  serviceStart: string;
  serviceEnd: string;
  targetFleetCount: number;
  candidateBuses: { busId: string; fleetCode: string; depotId: string | null }[];
  isDefaultGtfs: boolean;
}): {
  feasibility: FeasibilityResult;
  blocks: GeneratedBlock[];
  trips: GeneratedTripRow[];
} {
  const {
    route,
    planId,
    headwaySec,
    layoverMin,
    serviceStart,
    serviceEnd,
    targetFleetCount,
    candidateBuses,
    isDefaultGtfs,
  } = params;

  const feasibility = computeScheduleFeasibility({
    totalLengthMeters: route.totalLengthMeters,
    baseSpeedKmh: route.baseSpeedKmh,
    stopsCount: route.stops.length,
    headwaySec,
    layoverMin,
    serviceStart,
    serviceEnd,
    targetFleetCount,
  });

  const startSec = parseHhMmToSeconds(serviceStart, 5 * 3600 + 30 * 60);
  const endSec = Math.max(startSec + 3600, parseHhMmToSeconds(serviceEnd, 22 * 3600 + 30 * 60));
  const safeFleet = Math.max(1, Math.round(targetFleetCount));
  const baseSpeedMps = Math.max(3.5, (route.baseSpeedKmh * 1000) / 3600);
  const oneWayRunSec = Math.round(
    route.totalLengthMeters / baseSpeedMps + Math.max(0, route.stops.length - 2) * 14
  );

  const blocks: GeneratedBlock[] = [];
  for (let i = 0; i < safeFleet; i++) {
    const bus = candidateBuses[i] ?? null;
    const blockNum = String(i + 1).padStart(2, '0');
    const blockCode = `BLK_${route.shortName}_${blockNum}`;
    const pullOutSec = Math.max(0, startSec - 15 * 60 + i * Math.round(headwaySec / 2));
    const pullInSec = endSec + feasibility.oneWayRunMin * 60 + layoverMin * 60;
    blocks.push({
      blockId: `${planId}_${blockCode}`,
      planId,
      routeId: route.routeId,
      blockCode,
      assignedBusId: bus?.busId ?? null,
      assignedFleetCode: bus?.fleetCode ?? null,
      depotId: bus?.depotId ?? null,
      pullOutTime: formatGtfsTimeFromSeconds(pullOutSec),
      pullInTime: formatGtfsTimeFromSeconds(pullInSec),
      tripsCount: 0,
      status: bus ? 'ASSIGNED' : 'UNASSIGNED',
    });
  }

  const originName = route.stops[0]?.stopName ?? 'Origin';
  const destName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
  const inboundStops = [...route.stops].reverse();
  const directions: {
    dir: BusDirection;
    stops: typeof route.stops;
    offsetSec: number;
    headsign: string;
  }[] = [
    { dir: 'OUTBOUND', stops: route.stops, offsetSec: 0, headsign: destName },
    {
      dir: 'INBOUND',
      stops: inboundStops,
      offsetSec: Math.round(headwaySec / 2),
      headsign: originName,
    },
  ];

  const trips: GeneratedTripRow[] = [];
  const stepSec = Math.max(180, headwaySec);

  for (const d of directions) {
    let tripIdx = 1;
    for (let dep = startSec + d.offsetSec; dep <= endSec && tripIdx <= 48; dep += stepSec) {
      const hour = Math.floor(dep / 3600);
      const isPeak = (hour >= 7 && hour <= 9) || (hour >= 17 && hour <= 19);
      const speedFactor = isPeak ? 0.86 : 1.0;
      const tripRunSec = Math.round(oneWayRunSec / speedFactor);
      const arr = dep + tripRunSec;
      const block = blocks[(tripIdx - 1) % blocks.length];
      block.tripsCount += 1;

      const tripId = `${planId}_${d.dir === 'OUTBOUND' ? 'OUT' : 'IN'}_${String(tripIdx).padStart(
        2,
        '0'
      )}`;
      const stopTimes = d.stops.map((st, idx) => {
        const directedDist =
          d.dir === 'OUTBOUND'
            ? st.distanceAlongRouteMeters
            : Math.max(0, route.totalLengthMeters - st.distanceAlongRouteMeters);
        const ratio = route.totalLengthMeters > 0 ? directedDist / route.totalLengthMeters : 0;
        const stopArrSec = dep + Math.round(ratio * tripRunSec);
        const stopDepSec = idx === 0 || idx === d.stops.length - 1 ? stopArrSec : stopArrSec + 15;
        return {
          tripId,
          stopSequence: idx + 1,
          stopId: st.stopId,
          arrivalTime: formatGtfsTimeFromSeconds(stopArrSec),
          departureTime: formatGtfsTimeFromSeconds(stopDepSec),
          distanceMeters: Math.round(directedDist),
        };
      });

      trips.push({
        tripId,
        planId,
        routeId: route.routeId,
        direction: d.dir,
        serviceId: 'WEEKDAY_DEFAULT',
        headsign: d.headsign,
        departureTime: formatGtfsTimeFromSeconds(dep),
        arrivalTime: formatGtfsTimeFromSeconds(arr),
        durationMin: Math.round(tripRunSec / 60),
        blockId: block.blockCode,
        isDefaultGtfs,
        stopTimes,
      });

      tripIdx += 1;
    }
  }

  return { feasibility, blocks, trips };
}
