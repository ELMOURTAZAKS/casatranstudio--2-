import { asc, count, desc, eq, isNull, and, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  busAssignmentHistory,
  buses,
  depots,
  holdingEvents,
  routes as routesTable,
  simulationRuns,
} from './schema.ts';
import type { HoldingEvent, SimulatedBus, TransitRoute } from '../shared/types.ts';

export type FleetBusStatus = 'IN_SERVICE' | 'MAINTENANCE' | 'OUT_OF_SERVICE' | 'DEPOT_RESERVE';

const MODELS = [
  { model: 'Citaro G Hybrid', manufacturer: 'Mercedes-Benz', capacity: 110 },
  { model: '7900 Electric Articulated', manufacturer: 'Volvo', capacity: 105 },
  { model: 'Citywide LF 12m', manufacturer: 'Scania', capacity: 85 },
  { model: 'Urbanway 12 Hybrid', manufacturer: 'Iveco Bus', capacity: 88 },
];

const DEPOT_SEED = [
  { depotId: 'DEPOT_BERNOUSSI', name: 'Sidi Bernoussi Depot', lat: 33.6062, lng: -7.4981, capacity: 45 },
  { depotId: 'DEPOT_HASSANI', name: 'Hay Hassani Depot', lat: 33.5518, lng: -7.6789, capacity: 40 },
  { depotId: 'DEPOT_MAARIF', name: 'Maarif Central Depot', lat: 33.5784, lng: -7.6382, capacity: 35 },
  { depotId: 'DEPOT_AIN_SEBAA', name: 'Ain Sebaa Depot', lat: 33.6119, lng: -7.5415, capacity: 40 },
];

const DRIVERS = [
  'Y. El Mansouri',
  'K. Benjelloun',
  'M. Chraibi',
  'A. Berrada',
  'S. Tazi',
  'H. Alaoui',
  'R. Filali',
  'O. Kettani',
  'N. Bennani',
  'T. Idrissi',
];

export async function syncRoutesToPg(routes: TransitRoute[]): Promise<void> {
  if (routes.length === 0) return;
  await db
    .insert(routesTable)
    .values(
      routes.map((r) => ({
        routeId: r.routeId,
        shortName: r.shortName,
        longName: r.longName,
        color: r.color,
        scheduledHeadwaySec: r.scheduledHeadwaySec,
        baseSpeedKmh: r.baseSpeedKmh,
        totalLengthMeters: r.totalLengthMeters,
        stopsCount: r.stops.length,
      }))
    )
    .onConflictDoUpdate({
      target: routesTable.routeId,
      set: {
        shortName: sql`excluded.short_name`,
        longName: sql`excluded.long_name`,
        color: sql`excluded.color`,
        scheduledHeadwaySec: sql`excluded.scheduled_headway_sec`,
        baseSpeedKmh: sql`excluded.base_speed_kmh`,
        totalLengthMeters: sql`excluded.total_length_meters`,
        stopsCount: sql`excluded.stops_count`,
      },
    });
}

export async function seedOrSyncPgFleet(
  routes: TransitRoute[],
  simBuses: SimulatedBus[]
): Promise<void> {
  const [busCountRes, depotCountRes, routeCountRes] = await Promise.all([
    db.select({ cnt: count() }).from(buses),
    db.select({ cnt: count() }).from(depots),
    db.select({ cnt: count() }).from(routesTable),
  ]);

  if (
    Number(busCountRes[0]?.cnt ?? 0) > 0 &&
    Number(depotCountRes[0]?.cnt ?? 0) >= DEPOT_SEED.length &&
    Number(routeCountRes[0]?.cnt ?? 0) >= routes.length
  ) {
    return;
  }

  await db
    .insert(depots)
    .values(DEPOT_SEED)
    .onConflictDoUpdate({
      target: depots.depotId,
      set: {
        name: sql`excluded.name`,
        lat: sql`excluded.lat`,
        lng: sql`excluded.lng`,
        capacity: sql`excluded.capacity`,
      },
    });

  await syncRoutesToPg(routes);

  if (Number(busCountRes[0]?.cnt ?? 0) > 0) {
    return;
  }

  const now = Date.now();
  const routeIds = routes.map((r) => r.routeId);

  const busRowsToInsert: (typeof buses.$inferInsert)[] = [];
  const historyRowsToInsert: (typeof busAssignmentHistory.$inferInsert)[] = [];

  for (let idx = 0; idx < simBuses.length; idx++) {
    const b = simBuses[idx];
    const spec = MODELS[idx % MODELS.length];
    const depot = DEPOT_SEED[idx % DEPOT_SEED.length];
    const driver = DRIVERS[idx % DRIVERS.length];
    const plate = `${24100 + idx * 17}-B-${6 + (idx % 3)}`;
    const mileage = 18500 + ((idx * 1347) % 62000);
    const trips = 240 + ((idx * 19) % 850);
    const year = 2020 + (idx % 5);
    const prevRoute = routeIds.length > 1 ? routeIds[(idx + 3) % routeIds.length] : b.routeId;

    busRowsToInsert.push({
      busId: b.busId,
      fleetCode: b.fleetCode,
      plateNumber: plate,
      routeId: b.routeId,
      depotId: depot.depotId,
      status: 'IN_SERVICE',
      model: spec.model,
      manufacturer: spec.manufacturer,
      capacity: b.capacity || spec.capacity,
      year,
      mileageKm: mileage,
      totalTrips: trips,
      driverName: driver,
      depotName: depot.name,
      lastUpdated: new Date(now - 3600000 * (2 + (idx % 6))),
    });

    if (prevRoute && prevRoute !== b.routeId) {
      historyRowsToInsert.push({
        busId: b.busId,
        previousRouteId: null,
        routeId: prevRoute,
        previousStatus: 'DEPOT_RESERVE',
        status: 'IN_SERVICE',
        eventType: 'HISTORICAL_SHIFT',
        details: `Operated peak schedule on corridor ${prevRoute} (${42 + (idx % 18)} trips completed)`,
        startedAt: new Date(now - (14 + (idx % 10)) * 86400000),
        endedAt: new Date(now - (4 + (idx % 5)) * 86400000),
      });
    }

    historyRowsToInsert.push({
      busId: b.busId,
      previousRouteId: prevRoute !== b.routeId ? prevRoute : null,
      routeId: b.routeId,
      previousStatus: prevRoute !== b.routeId ? 'IN_SERVICE' : 'DEPOT_RESERVE',
      status: 'IN_SERVICE',
      eventType: 'DISPATCH_ASSIGNMENT',
      details: `Dispatched from ${depot.name} to active line ${b.routeId} (${b.routeShortName})`,
      startedAt: new Date(now - 3600000 * (2 + (idx % 6))),
      endedAt: null,
    });
  }

  const unavailableUnits: {
    code: string;
    status: FleetBusStatus;
    lastRoute: string;
    reason: string;
    depot: (typeof DEPOT_SEED)[number];
  }[] = [
    { code: 'RES-901', status: 'MAINTENANCE', lastRoute: routeIds[0] ?? 'L05', reason: 'Scheduled brake & suspension inspection at workshop', depot: DEPOT_SEED[0] },
    { code: 'RES-902', status: 'MAINTENANCE', lastRoute: routeIds[1] ?? 'L07', reason: 'HVAC compressor servicing & passenger door calibration', depot: DEPOT_SEED[1] },
    { code: 'RES-903', status: 'MAINTENANCE', lastRoute: routeIds[2] ?? 'L09', reason: 'Hybrid battery thermal pack diagnostics', depot: DEPOT_SEED[2] },
    { code: 'RES-904', status: 'MAINTENANCE', lastRoute: routeIds[3] ?? 'L11', reason: 'Transmission fluid & retarder overhaul', depot: DEPOT_SEED[3] },
    { code: 'RES-905', status: 'OUT_OF_SERVICE', lastRoute: routeIds[4] ?? 'L19', reason: 'Windshield replacement pending glass delivery', depot: DEPOT_SEED[0] },
    { code: 'RES-906', status: 'OUT_OF_SERVICE', lastRoute: routeIds[5] ?? 'L20', reason: 'AVL onboard telemetry module replacement', depot: DEPOT_SEED[2] },
    { code: 'RES-907', status: 'DEPOT_RESERVE', lastRoute: routeIds[6] ?? 'L33', reason: 'Hot standby reserve for downtown peak headways', depot: DEPOT_SEED[2] },
    { code: 'RES-908', status: 'DEPOT_RESERVE', lastRoute: routeIds[7] ?? 'L38', reason: 'Standby unit ready for immediate dispatch', depot: DEPOT_SEED[1] },
    { code: 'RES-909', status: 'DEPOT_RESERVE', lastRoute: routeIds[8] ?? 'L55', reason: 'Standby unit assigned to evening surge coverage', depot: DEPOT_SEED[3] },
    { code: 'RES-910', status: 'DEPOT_RESERVE', lastRoute: routeIds[9] ?? 'L56', reason: 'Cleared post-inspection reserve vehicle', depot: DEPOT_SEED[0] },
  ];

  for (let i = 0; i < unavailableUnits.length; i++) {
    const u = unavailableUnits[i];
    const busId = `BUS_${u.code}`;
    const spec = MODELS[(i + 1) % MODELS.length];
    const plate = `${88400 + i * 23}-D-6`;
    const curDate = new Date(now - (2 + i) * 3600000);

    busRowsToInsert.push({
      busId,
      fleetCode: u.code,
      plateNumber: plate,
      routeId: u.lastRoute,
      depotId: u.depot.depotId,
      status: u.status,
      model: spec.model,
      manufacturer: spec.manufacturer,
      capacity: spec.capacity,
      year: 2019 + (i % 4),
      mileageKm: 54200 + i * 3180,
      totalTrips: 910 + i * 45,
      driverName: DRIVERS[(i + 4) % DRIVERS.length],
      depotName: u.depot.name,
      lastUpdated: curDate,
    });

    historyRowsToInsert.push({
      busId,
      previousRouteId: u.lastRoute,
      routeId: u.lastRoute,
      previousStatus: 'IN_SERVICE',
      status: u.status,
      eventType: u.status === 'DEPOT_RESERVE' ? 'STANDBY_HOLD' : 'MAINTENANCE_HOLD',
      details: u.reason,
      startedAt: curDate,
      endedAt: null,
    });
  }

  if (busRowsToInsert.length > 0) {
    await db.insert(buses).values(busRowsToInsert).onConflictDoNothing();
  }
  if (historyRowsToInsert.length > 0) {
    await db.insert(busAssignmentHistory).values(historyRowsToInsert);
  }
}

export async function getAllDepots() {
  return db.select().from(depots).orderBy(asc(depots.name));
}

export async function getAllBuses() {
  return db.select().from(buses).orderBy(asc(buses.status), asc(buses.fleetCode));
}

export async function getBusById(busId: string) {
  const rows = await db.select().from(buses).where(eq(buses.busId, busId)).limit(1);
  return rows[0] ?? null;
}

export async function createNewBus(input: {
  fleetCode: string;
  plateNumber: string;
  routeId: string | null;
  depotId: string;
  status: FleetBusStatus;
  model: string;
  manufacturer: string;
  capacity: number;
  driverName: string;
  actorUid?: string;
}) {
  const depotRow = (await db.select().from(depots).where(eq(depots.depotId, input.depotId)).limit(1))[0];
  const busId = `BUS_${input.fleetCode.replace(/[^a-zA-Z0-9_-]/g, '_').toUpperCase()}`;
  const now = new Date();

  const [created] = await db
    .insert(buses)
    .values({
      busId,
      fleetCode: input.fleetCode.toUpperCase(),
      plateNumber: input.plateNumber,
      routeId: input.routeId,
      depotId: depotRow?.depotId ?? DEPOT_SEED[0].depotId,
      status: input.status,
      model: input.model || MODELS[0].model,
      manufacturer: input.manufacturer || MODELS[0].manufacturer,
      capacity: Math.max(40, Math.min(160, Number(input.capacity) || 85)),
      year: now.getFullYear(),
      mileageKm: 0,
      totalTrips: 0,
      driverName: input.driverName || DRIVERS[0],
      depotName: depotRow?.name ?? DEPOT_SEED[0].name,
      lastUpdated: now,
    })
    .returning();

  await db.insert(busAssignmentHistory).values({
    busId: created.busId,
    previousRouteId: null,
    routeId: created.routeId,
    previousStatus: null,
    status: created.status,
    eventType: 'FLEET_COMMISSIONED',
    details: `Commissioned new vehicle ${created.fleetCode} (${created.plateNumber}) at ${created.depotName}`,
    changedByUid: input.actorUid ?? null,
    startedAt: now,
    endedAt: null,
  });

  return created;
}

export async function updateBusAssignment(
  busId: string,
  routeId: string | null,
  status: FleetBusStatus,
  reason?: string,
  actorUid?: string,
  blockId?: string | null
) {
  const current = await getBusById(busId);
  if (!current) return null;

  const now = new Date();
  const nextRouteId = routeId ?? current.routeId;

  return db.transaction(async (tx) => {
    await tx
      .update(busAssignmentHistory)
      .set({ endedAt: now })
      .where(and(eq(busAssignmentHistory.busId, busId), isNull(busAssignmentHistory.endedAt)));

    const [updated] = await tx
      .update(buses)
      .set({
        routeId: nextRouteId,
        status,
        lastUpdated: now,
      })
      .where(eq(buses.busId, busId))
      .returning();

    const eventType =
      current.status !== status && status !== 'IN_SERVICE'
        ? status === 'MAINTENANCE'
          ? 'MAINTENANCE_HOLD'
          : status === 'OUT_OF_SERVICE'
          ? 'OUT_OF_SERVICE'
          : 'DEPOT_RETURN'
        : current.routeId !== nextRouteId
        ? 'LINE_REASSIGNMENT'
        : 'STATUS_UPDATE';

    const detailText =
      reason?.trim() ||
      (current.routeId !== nextRouteId
        ? `Reassigned from ${current.routeId ?? 'Unassigned'} to line ${nextRouteId} (status: ${status})`
        : `Operational status changed from ${current.status} to ${status} on line ${
            nextRouteId ?? 'Depot'
          }`);

    await tx.insert(busAssignmentHistory).values({
      busId,
      blockId: blockId ?? null,
      previousRouteId: current.routeId,
      routeId: nextRouteId,
      previousStatus: current.status,
      status,
      eventType,
      details: detailText,
      changedByUid: actorUid ?? null,
      startedAt: now,
      endedAt: null,
    });

    return updated;
  });
}

export async function getBusHistory(busId: string) {
  return db
    .select()
    .from(busAssignmentHistory)
    .where(eq(busAssignmentHistory.busId, busId))
    .orderBy(desc(busAssignmentHistory.id))
    .limit(100);
}

export async function insertSimulationRun(run: {
  id: string;
  simClockBaseSec: number;
  elapsedSimSec: number;
  scenario: string;
  demandRegime: string;
  trafficIntensity: number;
  sourceMode: string;
  totalBuses: number;
  bunchedCount: number;
  headwayCv: number;
  avgExcessWaitSec: number;
  onTimePct: number;
}) {
  await db
    .insert(simulationRuns)
    .values({
      ...run,
      createdAt: new Date(),
    })
    .onConflictDoNothing();
}

export async function getSimulationRuns() {
  return db.select().from(simulationRuns).orderBy(desc(simulationRuns.createdAt)).limit(50);
}

export async function clearSimulationRuns() {
  await db.delete(simulationRuns);
}

export async function insertHoldingEvent(event: HoldingEvent, routeId: string, actorUid?: string) {
  await db
    .insert(holdingEvents)
    .values({
      id: event.id,
      simTimeSec: event.simTimeSec,
      busId: event.busId,
      fleetCode: event.fleetCode,
      routeId,
      stopName: event.stopName,
      holdDurationSec: event.holdDurationSec,
      policyMode: event.mode,
      reason: event.reason,
      actorUid: actorUid ?? null,
      appliedAt: new Date(),
    })
    .onConflictDoNothing();
}
