import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  busAssignmentHistory,
  buses,
  dispatchPlans,
  gtfsStopTimes,
  gtfsTrips,
  routeDirections,
  routeStops,
  routes as routesTable,
  stops as stopsTable,
  vehicleBlocks,
} from './schema.ts';
import {
  computeScheduleFeasibility,
  formatGtfsTimeFromSeconds,
  generateVehicleBlocksAndTrips,
  parseHhMmToSeconds,
} from '../server/vehicleBlocking.ts';
import type { BusDirection, DispatchPlanRecord, TransitRoute } from '../shared/types.ts';

async function insertInChunks<T>(rows: T[], chunkSize: number, fn: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += chunkSize) {
    await fn(rows.slice(i, i + chunkSize));
  }
}

export async function seedOrSyncPgPlanning(
  routes: TransitRoute[],
  forceRebuild = false
): Promise<void> {
  if (routes.length === 0) return;

  if (!forceRebuild) {
    const existingPlansRes = await db.select({ cnt: count() }).from(dispatchPlans);
    if (Number(existingPlansRes[0]?.cnt ?? 0) > 0) {
      return;
    }
  }

  // Deduplicate and bulk upsert all stops across routes
  const uniqueStopsMap = new Map<string, typeof stopsTable.$inferInsert>();
  for (const route of routes) {
    for (const st of route.stops) {
      if (!uniqueStopsMap.has(st.stopId)) {
        uniqueStopsMap.set(st.stopId, {
          stopId: st.stopId,
          stopName: st.stopName,
          lat: st.lat,
          lng: st.lng,
          isControlPoint: st.isControlPoint,
          arrivalRatePaxPerMin: st.arrivalRatePaxPerMin,
        });
      }
    }
  }
  const stopRowsToUpsert = Array.from(uniqueStopsMap.values());
  await insertInChunks(stopRowsToUpsert, 300, (chunk) =>
    db
      .insert(stopsTable)
      .values(chunk)
      .onConflictDoUpdate({
        target: stopsTable.stopId,
        set: {
          stopName: sql`excluded.stop_name`,
          lat: sql`excluded.lat`,
          lng: sql`excluded.lng`,
          isControlPoint: sql`excluded.is_control_point`,
          arrivalRatePaxPerMin: sql`excluded.arrival_rate_pax_per_min`,
        },
      })
  );

  if (forceRebuild) {
    await db.delete(gtfsStopTimes);
    await db.delete(gtfsTrips);
    await db.delete(vehicleBlocks);
    await db.delete(dispatchPlans);
  }

  const allBuses = await db.select().from(buses);
  const allDirectionRows: (typeof routeDirections.$inferInsert)[] = [];
  const allRouteStopRows: (typeof routeStops.$inferInsert)[] = [];
  const allPlanRows: (typeof dispatchPlans.$inferInsert)[] = [];
  const allBlockRows: (typeof vehicleBlocks.$inferInsert)[] = [];
  const allTripRows: (typeof gtfsTrips.$inferInsert)[] = [];
  const allStopTimeRows: (typeof gtfsStopTimes.$inferInsert)[] = [];

  for (const route of routes) {
    const routeBuses = allBuses.filter(
      (b) => b.routeId === route.routeId && b.status === 'IN_SERVICE'
    );
    const defaultFleetCount = Math.max(
      2,
      routeBuses.length || (route.totalLengthMeters > 16000 ? 5 : 4)
    );
    const planId = `PLAN_${route.routeId}_V1`;

    const generated = generateVehicleBlocksAndTrips({
      route,
      planId,
      headwaySec: route.scheduledHeadwaySec,
      layoverMin: 6,
      serviceStart: '05:30',
      serviceEnd: '22:30',
      targetFleetCount: defaultFleetCount,
      candidateBuses: routeBuses.map((b) => ({
        busId: b.busId,
        fleetCode: b.fleetCode,
        depotId: b.depotId,
      })),
      isDefaultGtfs: true,
    });

    const originName = route.stops[0]?.stopName ?? 'Origin';
    const destName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
    const startSec = parseHhMmToSeconds('05:30');
    allDirectionRows.push(
      {
        id: `${route.routeId}_OUTBOUND`,
        routeId: route.routeId,
        direction: 'OUTBOUND',
        headsign: `${route.shortName} → ${destName}`,
        originStopName: originName,
        destinationStopName: destName,
        firstDeparture: '05:30:00',
        lastDeparture: '22:30:00',
        cycleTimeMin: generated.feasibility.oneWayRunMin,
        layoverMin: 6,
        stopsCount: route.stops.length,
      },
      {
        id: `${route.routeId}_INBOUND`,
        routeId: route.routeId,
        direction: 'INBOUND',
        headsign: `${route.shortName} → ${originName}`,
        originStopName: destName,
        destinationStopName: originName,
        firstDeparture: formatGtfsTimeFromSeconds(startSec + Math.round(route.scheduledHeadwaySec / 2)),
        lastDeparture: '22:30:00',
        cycleTimeMin: generated.feasibility.oneWayRunMin,
        layoverMin: 6,
        stopsCount: route.stops.length,
      }
    );

    route.stops.forEach((st, idx) => {
      allRouteStopRows.push({
        routeId: route.routeId,
        direction: 'OUTBOUND',
        stopSequence: idx + 1,
        stopId: st.stopId,
        distanceAlongRouteMeters: Math.round(st.distanceAlongRouteMeters),
      });
    });
    [...route.stops].reverse().forEach((st, idx) => {
      allRouteStopRows.push({
        routeId: route.routeId,
        direction: 'INBOUND',
        stopSequence: idx + 1,
        stopId: st.stopId,
        distanceAlongRouteMeters: Math.round(
          Math.max(0, route.totalLengthMeters - st.distanceAlongRouteMeters)
        ),
      });
    });

    allPlanRows.push({
      planId,
      routeId: route.routeId,
      version: 1,
      status: 'PUBLISHED',
      defaultHeadwaySec: route.scheduledHeadwaySec,
      scheduledHeadwaySec: route.scheduledHeadwaySec,
      peakHeadwaySec: Math.max(240, Math.round(route.scheduledHeadwaySec * 0.85)),
      offpeakHeadwaySec: Math.round(route.scheduledHeadwaySec * 1.25),
      serviceStart: '05:30',
      serviceEnd: '22:30',
      layoverMin: 6,
      targetFleetCount: defaultFleetCount,
      minRequiredFleet: generated.feasibility.minRequiredFleet,
      roundTripCycleMin: generated.feasibility.roundTripCycleMin,
      isDefaultGtfs: true,
      notes: 'Initial GTFS baseline schedule',
      publishedAt: new Date(),
      updatedAt: new Date(),
    });

    for (const blk of generated.blocks) {
      allBlockRows.push({
        ...blk,
        status: blk.assignedBusId ? 'ACTIVE' : 'UNASSIGNED',
      });
    }

    for (const tr of generated.trips) {
      allTripRows.push({
        tripId: tr.tripId,
        planId: tr.planId,
        routeId: tr.routeId,
        direction: tr.direction,
        serviceId: tr.serviceId,
        headsign: tr.headsign,
        departureTime: tr.departureTime,
        arrivalTime: tr.arrivalTime,
        durationMin: tr.durationMin,
        blockId: tr.blockId,
        isDefaultGtfs: tr.isDefaultGtfs,
      });
      for (const st of tr.stopTimes) {
        allStopTimeRows.push(st);
      }
    }
  }

  await insertInChunks(allDirectionRows, 200, (chunk) =>
    db
      .insert(routeDirections)
      .values(chunk)
      .onConflictDoUpdate({
        target: routeDirections.id,
        set: {
          headsign: sql`excluded.headsign`,
          firstDeparture: sql`excluded.first_departure`,
          lastDeparture: sql`excluded.last_departure`,
          cycleTimeMin: sql`excluded.cycle_time_min`,
          layoverMin: sql`excluded.layover_min`,
          stopsCount: sql`excluded.stops_count`,
        },
      })
  );

  const routeIds = routes.map((r) => r.routeId);
  await db.delete(routeStops).where(inArray(routeStops.routeId, routeIds));
  await insertInChunks(allRouteStopRows, 400, (chunk) =>
    db.insert(routeStops).values(chunk).onConflictDoNothing()
  );

  await insertInChunks(allPlanRows, 100, (chunk) =>
    db.insert(dispatchPlans).values(chunk).onConflictDoNothing()
  );
  await insertInChunks(allBlockRows, 200, (chunk) =>
    db.insert(vehicleBlocks).values(chunk).onConflictDoNothing()
  );
  await insertInChunks(allTripRows, 400, (chunk) =>
    db.insert(gtfsTrips).values(chunk).onConflictDoNothing()
  );
  await insertInChunks(allStopTimeRows, 1000, (chunk) =>
    db.insert(gtfsStopTimes).values(chunk).onConflictDoNothing()
  );
}

async function upsertRouteDirectionsAndStops(
  route: TransitRoute,
  serviceStart: string,
  serviceEnd: string,
  headwaySec: number,
  layoverMin: number,
  oneWayRunMin: number
) {
  const originName = route.stops[0]?.stopName ?? 'Origin';
  const destName = route.stops[route.stops.length - 1]?.stopName ?? 'Terminus';
  const startSec = parseHhMmToSeconds(serviceStart);

  await db
    .insert(routeDirections)
    .values({
      id: `${route.routeId}_OUTBOUND`,
      routeId: route.routeId,
      direction: 'OUTBOUND',
      headsign: `${route.shortName} → ${destName}`,
      originStopName: originName,
      destinationStopName: destName,
      firstDeparture: `${serviceStart}:00`,
      lastDeparture: `${serviceEnd}:00`,
      cycleTimeMin: oneWayRunMin,
      layoverMin,
      stopsCount: route.stops.length,
    })
    .onConflictDoUpdate({
      target: routeDirections.id,
      set: {
        headsign: `${route.shortName} → ${destName}`,
        firstDeparture: `${serviceStart}:00`,
        lastDeparture: `${serviceEnd}:00`,
        cycleTimeMin: oneWayRunMin,
        layoverMin,
        stopsCount: route.stops.length,
      },
    });

  await db
    .insert(routeDirections)
    .values({
      id: `${route.routeId}_INBOUND`,
      routeId: route.routeId,
      direction: 'INBOUND',
      headsign: `${route.shortName} → ${originName}`,
      originStopName: destName,
      destinationStopName: originName,
      firstDeparture: formatGtfsTimeFromSeconds(startSec + Math.round(headwaySec / 2)),
      lastDeparture: `${serviceEnd}:00`,
      cycleTimeMin: oneWayRunMin,
      layoverMin,
      stopsCount: route.stops.length,
    })
    .onConflictDoUpdate({
      target: routeDirections.id,
      set: {
        headsign: `${route.shortName} → ${originName}`,
        firstDeparture: formatGtfsTimeFromSeconds(startSec + Math.round(headwaySec / 2)),
        lastDeparture: `${serviceEnd}:00`,
        cycleTimeMin: oneWayRunMin,
        layoverMin,
        stopsCount: route.stops.length,
      },
    });

  await db.delete(routeStops).where(eq(routeStops.routeId, route.routeId));
  const routeStopRows = [
    ...route.stops.map((st, idx) => ({
      routeId: route.routeId,
      direction: 'OUTBOUND',
      stopSequence: idx + 1,
      stopId: st.stopId,
      distanceAlongRouteMeters: Math.round(st.distanceAlongRouteMeters),
    })),
    ...[...route.stops].reverse().map((st, idx) => ({
      routeId: route.routeId,
      direction: 'INBOUND',
      stopSequence: idx + 1,
      stopId: st.stopId,
      distanceAlongRouteMeters: Math.round(
        Math.max(0, route.totalLengthMeters - st.distanceAlongRouteMeters)
      ),
    })),
  ];
  if (routeStopRows.length > 0) {
    await db.insert(routeStops).values(routeStopRows).onConflictDoNothing();
  }
}

function mapPlanRow(p: typeof dispatchPlans.$inferSelect): DispatchPlanRecord & {
  planId: string;
  version: number;
  status: string;
  minRequiredFleet: number;
  roundTripCycleMin: number;
  notes: string;
} {
  return {
    planId: p.planId,
    routeId: p.routeId,
    version: p.version,
    status: p.status,
    scheduledHeadwaySec: p.scheduledHeadwaySec,
    peakHeadwaySec: p.peakHeadwaySec,
    offpeakHeadwaySec: p.offpeakHeadwaySec,
    serviceStart: p.serviceStart,
    serviceEnd: p.serviceEnd,
    layoverMin: p.layoverMin,
    targetFleetCount: p.targetFleetCount,
    minRequiredFleet: p.minRequiredFleet,
    roundTripCycleMin: p.roundTripCycleMin,
    isDefaultGtfs: p.isDefaultGtfs,
    notes: p.notes,
    updatedAt: p.updatedAt.toISOString(),
  };
}

export async function getPlanningOverview() {
  const [routeRows, planRows, dirRows, busRows, tripCounts] = await Promise.all([
    db.select().from(routesTable).orderBy(asc(routesTable.shortName)),
    db.select().from(dispatchPlans).orderBy(desc(dispatchPlans.version)),
    db.select().from(routeDirections),
    db.select().from(buses).where(eq(buses.status, 'IN_SERVICE')),
    db
      .select({
        routeId: gtfsTrips.routeId,
        planId: gtfsTrips.planId,
        cnt: count(),
      })
      .from(gtfsTrips)
      .groupBy(gtfsTrips.routeId, gtfsTrips.planId),
  ]);

  return routeRows.map((r) => {
    const routePlans = planRows.filter((p) => p.routeId === r.routeId);
    const published = routePlans.find((p) => p.status === 'PUBLISHED') ?? routePlans[0] ?? null;
    const activeDraft =
      routePlans.find((p) => p.status === 'DRAFT' || p.status === 'VALIDATED' || p.status === 'APPROVED') ??
      null;
    const dirs = dirRows.filter((d) => d.routeId === r.routeId);
    const activeBusesCount = busRows.filter((b) => b.routeId === r.routeId).length;
    const tripsCount = published
      ? tripCounts
          .filter((t) => t.planId === published.planId)
          .reduce((sum, t) => sum + Number(t.cnt), 0)
      : tripCounts
          .filter((t) => t.routeId === r.routeId)
          .reduce((sum, t) => sum + Number(t.cnt), 0);

    return {
      routeId: r.routeId,
      shortName: r.shortName,
      longName: r.longName,
      color: r.color,
      baseSpeedKmh: r.baseSpeedKmh,
      totalLengthMeters: r.totalLengthMeters,
      stopsCount: r.stopsCount,
      activeBusesCount,
      tripsCount,
      plan: published ? mapPlanRow(published) : null,
      draftPlan: activeDraft ? mapPlanRow(activeDraft) : null,
      directions: dirs.map((d) => ({
        routeId: d.routeId,
        direction: d.direction as BusDirection,
        headsign: d.headsign,
        originStopName: d.originStopName,
        destinationStopName: d.destinationStopName,
        firstDeparture: d.firstDeparture,
        lastDeparture: d.lastDeparture,
        cycleTimeMin: d.cycleTimeMin,
        layoverMin: d.layoverMin,
        stopsCount: d.stopsCount,
      })),
    };
  });
}

export async function getRoutePlanningDetail(routeId: string, direction: BusDirection) {
  const [dirRows, planRows, stopRows, allBuses] = await Promise.all([
    db
      .select()
      .from(routeDirections)
      .where(and(eq(routeDirections.routeId, routeId), eq(routeDirections.direction, direction)))
      .limit(1),
    db
      .select()
      .from(dispatchPlans)
      .where(eq(dispatchPlans.routeId, routeId))
      .orderBy(desc(dispatchPlans.version)),
    db
      .select({
        stopSequence: routeStops.stopSequence,
        stopId: routeStops.stopId,
        stopName: stopsTable.stopName,
        distanceMeters: routeStops.distanceAlongRouteMeters,
        isControlPoint: stopsTable.isControlPoint,
        arrivalRatePaxPerMin: stopsTable.arrivalRatePaxPerMin,
      })
      .from(routeStops)
      .innerJoin(stopsTable, eq(routeStops.stopId, stopsTable.stopId))
      .where(and(eq(routeStops.routeId, routeId), eq(routeStops.direction, direction)))
      .orderBy(asc(routeStops.stopSequence)),
    db.select().from(buses).orderBy(asc(buses.fleetCode)),
  ]);

  const publishedPlan = planRows.find((p) => p.status === 'PUBLISHED') ?? planRows[0] ?? null;
  const draftPlan =
    planRows.find((p) => p.status === 'DRAFT' || p.status === 'VALIDATED' || p.status === 'APPROVED') ??
    null;

  const inspectPlan = draftPlan ?? publishedPlan;

  const [blocks, trips] = inspectPlan
    ? await Promise.all([
        db
          .select()
          .from(vehicleBlocks)
          .where(eq(vehicleBlocks.planId, inspectPlan.planId))
          .orderBy(asc(vehicleBlocks.blockCode)),
        db
          .select()
          .from(gtfsTrips)
          .where(
            and(
              eq(gtfsTrips.routeId, routeId),
              eq(gtfsTrips.direction, direction),
              eq(gtfsTrips.planId, publishedPlan?.planId ?? inspectPlan.planId)
            )
          )
          .orderBy(asc(gtfsTrips.departureTime)),
      ])
    : [[], []];

  const assignedBuses = allBuses.filter(
    (b) => b.routeId === routeId && b.status === 'IN_SERVICE'
  );
  const reserveBuses = allBuses.filter((b) => b.status === 'DEPOT_RESERVE');

  return {
    directionPlan: dirRows[0]
      ? {
          routeId: dirRows[0].routeId,
          direction: dirRows[0].direction as BusDirection,
          headsign: dirRows[0].headsign,
          originStopName: dirRows[0].originStopName,
          destinationStopName: dirRows[0].destinationStopName,
          firstDeparture: dirRows[0].firstDeparture,
          lastDeparture: dirRows[0].lastDeparture,
          cycleTimeMin: dirRows[0].cycleTimeMin,
          layoverMin: dirRows[0].layoverMin,
          stopsCount: dirRows[0].stopsCount,
        }
      : null,
    dispatchPlan: publishedPlan ? mapPlanRow(publishedPlan) : null,
    draftPlan: draftPlan ? mapPlanRow(draftPlan) : null,
    stops: stopRows,
    blocks,
    trips: trips.map((t) => ({
      tripId: t.tripId,
      routeId: t.routeId,
      direction: t.direction as BusDirection,
      serviceId: t.serviceId,
      headsign: t.headsign,
      departureTime: t.departureTime,
      arrivalTime: t.arrivalTime,
      durationMin: t.durationMin,
      blockId: t.blockId,
    })),
    assignedBuses,
    reserveBuses,
  };
}

export async function getTripStopTimes(tripId: string) {
  return db
    .select({
      tripId: gtfsStopTimes.tripId,
      stopSequence: gtfsStopTimes.stopSequence,
      stopId: gtfsStopTimes.stopId,
      stopName: stopsTable.stopName,
      arrivalTime: gtfsStopTimes.arrivalTime,
      departureTime: gtfsStopTimes.departureTime,
      distanceMeters: gtfsStopTimes.distanceMeters,
      isControlPoint: stopsTable.isControlPoint,
    })
    .from(gtfsStopTimes)
    .innerJoin(stopsTable, eq(gtfsStopTimes.stopId, stopsTable.stopId))
    .where(eq(gtfsStopTimes.tripId, tripId))
    .orderBy(asc(gtfsStopTimes.stopSequence));
}

export async function createOrUpdateScheduleDraft(
  route: TransitRoute,
  payload: {
    scheduledHeadwaySec: number;
    layoverMin: number;
    serviceStart: string;
    serviceEnd: string;
    targetFleetCount: number;
    notes?: string;
  },
  actorUid?: string
) {
  const existingPlans = await db
    .select()
    .from(dispatchPlans)
    .where(eq(dispatchPlans.routeId, route.routeId))
    .orderBy(desc(dispatchPlans.version));

  const maxVer = existingPlans.reduce((m, p) => Math.max(m, p.version), 0);
  const existingDraft = existingPlans.find(
    (p) => p.status === 'DRAFT' || p.status === 'VALIDATED' || p.status === 'APPROVED'
  );
  const published = existingPlans.find((p) => p.status === 'PUBLISHED');

  const safeHeadway = Math.max(180, Math.min(2400, Math.round(payload.scheduledHeadwaySec)));
  const safeLayover = Math.max(2, Math.min(25, Math.round(payload.layoverMin)));
  const safeFleet = Math.max(1, Math.min(24, Math.round(payload.targetFleetCount)));

  const allBuses = await db.select().from(buses);
  const routeAndReservePool = allBuses.filter(
    (b) => (b.routeId === route.routeId && b.status === 'IN_SERVICE') || b.status === 'DEPOT_RESERVE'
  );

  const feasibility = computeScheduleFeasibility({
    totalLengthMeters: route.totalLengthMeters,
    baseSpeedKmh: route.baseSpeedKmh,
    stopsCount: route.stops.length,
    headwaySec: safeHeadway,
    layoverMin: safeLayover,
    serviceStart: payload.serviceStart,
    serviceEnd: payload.serviceEnd,
    targetFleetCount: safeFleet,
    availableDepotFleetCount: routeAndReservePool.length,
  });

  const planId = existingDraft?.planId ?? `PLAN_${route.routeId}_V${maxVer + 1}`;
  const version = existingDraft?.version ?? maxVer + 1;

  const [savedPlan] = await db
    .insert(dispatchPlans)
    .values({
      planId,
      routeId: route.routeId,
      version,
      status: 'DRAFT',
      defaultHeadwaySec: published?.defaultHeadwaySec ?? route.scheduledHeadwaySec,
      scheduledHeadwaySec: safeHeadway,
      peakHeadwaySec: Math.max(180, Math.round(safeHeadway * 0.85)),
      offpeakHeadwaySec: Math.round(safeHeadway * 1.25),
      serviceStart: payload.serviceStart || '05:30',
      serviceEnd: payload.serviceEnd || '22:30',
      layoverMin: safeLayover,
      targetFleetCount: safeFleet,
      minRequiredFleet: feasibility.minRequiredFleet,
      roundTripCycleMin: feasibility.roundTripCycleMin,
      isDefaultGtfs: false,
      notes: payload.notes ?? '',
      createdByUid: actorUid ?? null,
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: dispatchPlans.planId,
      set: {
        status: 'DRAFT',
        scheduledHeadwaySec: safeHeadway,
        peakHeadwaySec: Math.max(180, Math.round(safeHeadway * 0.85)),
        offpeakHeadwaySec: Math.round(safeHeadway * 1.25),
        serviceStart: payload.serviceStart || '05:30',
        serviceEnd: payload.serviceEnd || '22:30',
        layoverMin: safeLayover,
        targetFleetCount: safeFleet,
        minRequiredFleet: feasibility.minRequiredFleet,
        roundTripCycleMin: feasibility.roundTripCycleMin,
        isDefaultGtfs: false,
        notes: payload.notes ?? '',
        updatedAt: new Date(),
      },
    })
    .returning();

  return {
    plan: mapPlanRow(savedPlan),
    feasibility,
  };
}

export async function validateDraftAndBuildBlocks(
  planId: string,
  route: TransitRoute,
  explicitBusIds?: string[]
) {
  const planRows = await db
    .select()
    .from(dispatchPlans)
    .where(eq(dispatchPlans.planId, planId))
    .limit(1);
  const plan = planRows[0];
  if (!plan) throw new Error('Draft plan not found.');

  const allBuses = await db.select().from(buses).orderBy(asc(buses.fleetCode));
  const currentOnRoute = allBuses.filter(
    (b) => b.routeId === route.routeId && b.status === 'IN_SERVICE'
  );
  const reserves = allBuses.filter((b) => b.status === 'DEPOT_RESERVE');

  const candidatePool =
    explicitBusIds && explicitBusIds.length > 0
      ? explicitBusIds
          .map((id) => allBuses.find((b) => b.busId === id))
          .filter((b): b is NonNullable<typeof b> => Boolean(b))
      : [...currentOnRoute, ...reserves];

  const availablePoolCount = currentOnRoute.length + reserves.length;
  const feasibility = computeScheduleFeasibility({
    totalLengthMeters: route.totalLengthMeters,
    baseSpeedKmh: route.baseSpeedKmh,
    stopsCount: route.stops.length,
    headwaySec: plan.scheduledHeadwaySec,
    layoverMin: plan.layoverMin,
    serviceStart: plan.serviceStart,
    serviceEnd: plan.serviceEnd,
    targetFleetCount: plan.targetFleetCount,
    availableDepotFleetCount: availablePoolCount,
  });

  const generated = generateVehicleBlocksAndTrips({
    route,
    planId: plan.planId,
    headwaySec: plan.scheduledHeadwaySec,
    layoverMin: plan.layoverMin,
    serviceStart: plan.serviceStart,
    serviceEnd: plan.serviceEnd,
    targetFleetCount: plan.targetFleetCount,
    candidateBuses: candidatePool.map((b) => ({
      busId: b.busId,
      fleetCode: b.fleetCode,
      depotId: b.depotId,
    })),
    isDefaultGtfs: false,
  });

  const nextStatus =
    explicitBusIds && explicitBusIds.length > 0 && generated.blocks.every((b) => b.assignedBusId)
      ? 'APPROVED'
      : 'VALIDATED';

  await db.transaction(async (tx) => {
    await tx.delete(vehicleBlocks).where(eq(vehicleBlocks.planId, plan.planId));
    if (generated.blocks.length > 0) {
      await tx.insert(vehicleBlocks).values(generated.blocks);
    }

    await tx.delete(gtfsTrips).where(eq(gtfsTrips.planId, plan.planId));
    if (generated.trips.length > 0) {
      await tx.insert(gtfsTrips).values(
        generated.trips.map((tr) => ({
          tripId: tr.tripId,
          planId: tr.planId,
          routeId: tr.routeId,
          direction: tr.direction,
          serviceId: tr.serviceId,
          headsign: tr.headsign,
          departureTime: tr.departureTime,
          arrivalTime: tr.arrivalTime,
          durationMin: tr.durationMin,
          blockId: tr.blockId,
          isDefaultGtfs: false,
        }))
      );
      const stopTimeRows = generated.trips.flatMap((tr) => tr.stopTimes);
      for (let i = 0; i < stopTimeRows.length; i += 1000) {
        await tx.insert(gtfsStopTimes).values(stopTimeRows.slice(i, i + 1000));
      }
    }

    await tx
      .update(dispatchPlans)
      .set({
        status: nextStatus,
        minRequiredFleet: feasibility.minRequiredFleet,
        roundTripCycleMin: feasibility.roundTripCycleMin,
        updatedAt: new Date(),
      })
      .where(eq(dispatchPlans.planId, plan.planId));
  });

  return {
    planStatus: nextStatus,
    feasibility,
    blocks: generated.blocks,
    tripsCount: generated.trips.length,
  };
}

export async function publishDispatchPlanToLiveOps(
  planId: string,
  route: TransitRoute,
  actorUid?: string
) {
  const planRows = await db
    .select()
    .from(dispatchPlans)
    .where(eq(dispatchPlans.planId, planId))
    .limit(1);
  const plan = planRows[0];
  if (!plan) throw new Error('Plan not found.');

  let blocks = await db
    .select()
    .from(vehicleBlocks)
    .where(eq(vehicleBlocks.planId, plan.planId))
    .orderBy(asc(vehicleBlocks.blockCode));

  if (blocks.length === 0) {
    await validateDraftAndBuildBlocks(plan.planId, route);
    blocks = await db
      .select()
      .from(vehicleBlocks)
      .where(eq(vehicleBlocks.planId, plan.planId))
      .orderBy(asc(vehicleBlocks.blockCode));
  }

  const allBuses = await db.select().from(buses);
  const previouslyOnRoute = allBuses.filter(
    (b) => b.routeId === route.routeId && b.status === 'IN_SERVICE'
  );
  const desiredBusIds = blocks
    .map((b) => b.assignedBusId)
    .filter((id): id is string => Boolean(id));
  const retiredBusIds = previouslyOnRoute
    .filter((b) => !desiredBusIds.includes(b.busId))
    .map((b) => b.busId);

  const now = new Date();

  await db.transaction(async (tx) => {
    await tx
      .update(dispatchPlans)
      .set({ status: 'ARCHIVED', updatedAt: now })
      .where(
        and(eq(dispatchPlans.routeId, route.routeId), eq(dispatchPlans.status, 'PUBLISHED'))
      );

    await tx
      .update(dispatchPlans)
      .set({
        status: 'PUBLISHED',
        approvedByUid: actorUid ?? null,
        publishedAt: now,
        updatedAt: now,
      })
      .where(eq(dispatchPlans.planId, plan.planId));

    await tx
      .update(routesTable)
      .set({ scheduledHeadwaySec: plan.scheduledHeadwaySec })
      .where(eq(routesTable.routeId, route.routeId));

    await tx
      .update(vehicleBlocks)
      .set({ status: 'ACTIVE' })
      .where(eq(vehicleBlocks.planId, plan.planId));

    if (desiredBusIds.length > 0) {
      await tx
        .update(buses)
        .set({ routeId: route.routeId, status: 'IN_SERVICE', lastUpdated: now })
        .where(inArray(buses.busId, desiredBusIds));
    }

    for (const blk of blocks) {
      if (!blk.assignedBusId) continue;
      await tx.insert(busAssignmentHistory).values({
        busId: blk.assignedBusId,
        blockId: blk.blockId,
        previousRouteId: null,
        routeId: route.routeId,
        previousStatus: 'BLOCK_ASSIGNED',
        status: 'IN_SERVICE',
        eventType: 'PLAN_PUBLISH_DISPATCH',
        details: `Assigned to block ${blk.blockCode} on ${route.shortName} (Plan v${plan.version}, headway ${Math.round(
          plan.scheduledHeadwaySec / 60
        )} min)`,
        changedByUid: actorUid ?? null,
        startedAt: now,
        endedAt: null,
      });
    }

    if (retiredBusIds.length > 0) {
      await tx
        .update(buses)
        .set({ status: 'DEPOT_RESERVE', lastUpdated: now })
        .where(inArray(buses.busId, retiredBusIds));
      for (const rId of retiredBusIds) {
        await tx.insert(busAssignmentHistory).values({
          busId: rId,
          previousRouteId: route.routeId,
          routeId: route.routeId,
          previousStatus: 'IN_SERVICE',
          status: 'DEPOT_RESERVE',
          eventType: 'PLAN_FLEET_REDUCTION',
          details: `Returned to depot reserve after publishing Plan v${plan.version} on ${route.shortName}`,
          changedByUid: actorUid ?? null,
          startedAt: now,
          endedAt: null,
        });
      }
    }
  });

  const feasibility = computeScheduleFeasibility({
    totalLengthMeters: route.totalLengthMeters,
    baseSpeedKmh: route.baseSpeedKmh,
    stopsCount: route.stops.length,
    headwaySec: plan.scheduledHeadwaySec,
    layoverMin: plan.layoverMin,
    serviceStart: plan.serviceStart,
    serviceEnd: plan.serviceEnd,
    targetFleetCount: plan.targetFleetCount,
  });
  await upsertRouteDirectionsAndStops(
    route,
    plan.serviceStart,
    plan.serviceEnd,
    plan.scheduledHeadwaySec,
    plan.layoverMin,
    feasibility.oneWayRunMin
  );

  const updatedFleet = await db.select().from(buses).where(inArray(buses.busId, desiredBusIds.length ? desiredBusIds : ['__NONE__']));
  return {
    planId: plan.planId,
    scheduledHeadwaySec: plan.scheduledHeadwaySec,
    targetFleetCount: plan.targetFleetCount,
    assignedBuses: updatedFleet,
    retiredBusIds,
    blocks,
  };
}

export async function resetRoutePlanToDefault(route: TransitRoute) {
  await db.delete(gtfsTrips).where(eq(gtfsTrips.routeId, route.routeId));
  await db.delete(vehicleBlocks).where(eq(vehicleBlocks.routeId, route.routeId));
  await db.delete(dispatchPlans).where(eq(dispatchPlans.routeId, route.routeId));
  await seedOrSyncPgPlanning([route], false);
}
