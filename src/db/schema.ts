import { relations } from 'drizzle-orm';
import {
  boolean,
  doublePrecision,
  integer,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').notNull().default(''),
  role: text('role').notNull().default('DISPATCHER'), // 'ADMIN' | 'PLANNER' | 'DISPATCHER'
  assignedDepotId: text('assigned_depot_id'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  lastLoginAt: timestamp('last_login_at').defaultNow().notNull(),
});

export const depots = pgTable('depots', {
  depotId: text('depot_id').primaryKey(),
  name: text('name').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  capacity: integer('capacity').notNull().default(40),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const routes = pgTable('routes', {
  routeId: text('route_id').primaryKey(),
  shortName: text('short_name').notNull(),
  longName: text('long_name').notNull(),
  color: text('color').notNull(),
  scheduledHeadwaySec: integer('scheduled_headway_sec').notNull(),
  baseSpeedKmh: doublePrecision('base_speed_kmh').notNull().default(22),
  totalLengthMeters: doublePrecision('total_length_meters').notNull(),
  stopsCount: integer('stops_count').notNull(),
});

export const stops = pgTable('stops', {
  stopId: text('stop_id').primaryKey(),
  stopName: text('stop_name').notNull(),
  lat: doublePrecision('lat').notNull(),
  lng: doublePrecision('lng').notNull(),
  isControlPoint: boolean('is_control_point').notNull().default(false),
  arrivalRatePaxPerMin: doublePrecision('arrival_rate_pax_per_min').notNull().default(1.0),
});

export const routeDirections = pgTable('route_directions', {
  id: text('id').primaryKey(),
  routeId: text('route_id')
    .notNull()
    .references(() => routes.routeId, { onDelete: 'cascade' }),
  direction: text('direction').notNull(), // 'OUTBOUND' | 'INBOUND'
  headsign: text('headsign').notNull(),
  originStopName: text('origin_stop_name').notNull(),
  destinationStopName: text('destination_stop_name').notNull(),
  firstDeparture: text('first_departure').notNull(),
  lastDeparture: text('last_departure').notNull(),
  cycleTimeMin: integer('cycle_time_min').notNull(),
  layoverMin: integer('layover_min').notNull(),
  stopsCount: integer('stops_count').notNull(),
});

export const routeStops = pgTable(
  'route_stops',
  {
    routeId: text('route_id')
      .notNull()
      .references(() => routes.routeId, { onDelete: 'cascade' }),
    direction: text('direction').notNull(),
    stopSequence: integer('stop_sequence').notNull(),
    stopId: text('stop_id')
      .notNull()
      .references(() => stops.stopId, { onDelete: 'cascade' }),
    distanceAlongRouteMeters: doublePrecision('distance_along_route_meters').notNull(),
  },
  (table) => [primaryKey({ columns: [table.routeId, table.direction, table.stopSequence] })]
);

export const buses = pgTable('buses', {
  busId: text('bus_id').primaryKey(),
  fleetCode: text('fleet_code').notNull().unique(),
  plateNumber: text('plate_number').notNull(),
  routeId: text('route_id').references(() => routes.routeId, { onDelete: 'set null' }),
  depotId: text('depot_id').references(() => depots.depotId, { onDelete: 'set null' }),
  status: text('status').notNull().default('IN_SERVICE'), // 'IN_SERVICE' | 'DEPOT_RESERVE' | 'MAINTENANCE' | 'OUT_OF_SERVICE'
  model: text('model').notNull(),
  manufacturer: text('manufacturer').notNull(),
  capacity: integer('capacity').notNull().default(85),
  year: integer('year').notNull().default(2022),
  mileageKm: doublePrecision('mileage_km').notNull().default(24000),
  totalTrips: integer('total_trips').notNull().default(320),
  driverName: text('driver_name').notNull(),
  depotName: text('depot_name').notNull(),
  lastUpdated: timestamp('last_updated').defaultNow().notNull(),
});

export const dispatchPlans = pgTable('dispatch_plans', {
  planId: text('plan_id').primaryKey(),
  routeId: text('route_id')
    .notNull()
    .references(() => routes.routeId, { onDelete: 'cascade' }),
  version: integer('version').notNull().default(1),
  status: text('status').notNull().default('PUBLISHED'), // 'DRAFT' | 'VALIDATED' | 'APPROVED' | 'PUBLISHED' | 'ARCHIVED'
  defaultHeadwaySec: integer('default_headway_sec').notNull(),
  scheduledHeadwaySec: integer('scheduled_headway_sec').notNull(),
  peakHeadwaySec: integer('peak_headway_sec').notNull(),
  offpeakHeadwaySec: integer('offpeak_headway_sec').notNull(),
  serviceStart: text('service_start').notNull(),
  serviceEnd: text('service_end').notNull(),
  layoverMin: integer('layover_min').notNull(),
  targetFleetCount: integer('target_fleet_count').notNull(),
  minRequiredFleet: integer('min_required_fleet').notNull().default(2),
  roundTripCycleMin: integer('round_trip_cycle_min').notNull().default(60),
  isDefaultGtfs: boolean('is_default_gtfs').notNull().default(true),
  notes: text('notes').notNull().default(''),
  createdByUid: text('created_by_uid'),
  approvedByUid: text('approved_by_uid'),
  publishedAt: timestamp('published_at'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const vehicleBlocks = pgTable('vehicle_blocks', {
  blockId: text('block_id').primaryKey(),
  planId: text('plan_id')
    .notNull()
    .references(() => dispatchPlans.planId, { onDelete: 'cascade' }),
  routeId: text('route_id')
    .notNull()
    .references(() => routes.routeId, { onDelete: 'cascade' }),
  blockCode: text('block_code').notNull(),
  assignedBusId: text('assigned_bus_id').references(() => buses.busId, { onDelete: 'set null' }),
  assignedFleetCode: text('assigned_fleet_code'),
  depotId: text('depot_id').references(() => depots.depotId, { onDelete: 'set null' }),
  pullOutTime: text('pull_out_time').notNull(),
  pullInTime: text('pull_in_time').notNull(),
  tripsCount: integer('trips_count').notNull().default(0),
  status: text('status').notNull().default('ASSIGNED'), // 'UNASSIGNED' | 'ASSIGNED' | 'ACTIVE' | 'RETIRED'
});

export const gtfsTrips = pgTable('gtfs_trips', {
  tripId: text('trip_id').primaryKey(),
  planId: text('plan_id').references(() => dispatchPlans.planId, { onDelete: 'cascade' }),
  routeId: text('route_id')
    .notNull()
    .references(() => routes.routeId, { onDelete: 'cascade' }),
  direction: text('direction').notNull(),
  serviceId: text('service_id').notNull(),
  headsign: text('headsign').notNull(),
  departureTime: text('departure_time').notNull(),
  arrivalTime: text('arrival_time').notNull(),
  durationMin: integer('duration_min').notNull(),
  blockId: text('block_id').notNull(),
  isDefaultGtfs: boolean('is_default_gtfs').notNull().default(true),
});

export const gtfsStopTimes = pgTable(
  'gtfs_stop_times',
  {
    tripId: text('trip_id')
      .notNull()
      .references(() => gtfsTrips.tripId, { onDelete: 'cascade' }),
    stopSequence: integer('stop_sequence').notNull(),
    stopId: text('stop_id')
      .notNull()
      .references(() => stops.stopId, { onDelete: 'cascade' }),
    arrivalTime: text('arrival_time').notNull(),
    departureTime: text('departure_time').notNull(),
    distanceMeters: doublePrecision('distance_meters').notNull(),
  },
  (table) => [primaryKey({ columns: [table.tripId, table.stopSequence] })]
);

export const busAssignmentHistory = pgTable('bus_assignment_history', {
  id: serial('id').primaryKey(),
  busId: text('bus_id')
    .notNull()
    .references(() => buses.busId, { onDelete: 'cascade' }),
  blockId: text('block_id'),
  previousRouteId: text('previous_route_id'),
  routeId: text('route_id'),
  previousStatus: text('previous_status'),
  status: text('status').notNull(),
  eventType: text('event_type').notNull(),
  details: text('details').notNull(),
  changedByUid: text('changed_by_uid'),
  startedAt: timestamp('started_at').defaultNow().notNull(),
  endedAt: timestamp('ended_at'),
});

export const incidents = pgTable('incidents', {
  incidentId: text('incident_id').primaryKey(),
  corridorId: text('corridor_id').notNull(),
  corridorName: text('corridor_name').notNull(),
  incidentType: text('incident_type').notNull(), // 'BLOCKAGE' | 'SLOWDOWN' | 'SURGE'
  severity: text('severity').notNull(), // 'MODERATE' | 'HIGH' | 'CRITICAL'
  speedScale: doublePrecision('speed_scale').notNull().default(0.35),
  affectedRouteIds: text('affected_route_ids').notNull().default('[]'), // JSON array
  affectedEdgeIds: text('affected_edge_ids').notNull().default('[]'), // JSON array
  detourEdgeIds: text('detour_edge_ids').notNull().default('[]'), // JSON array
  reroutedBusIds: text('rerouted_bus_ids').notNull().default('[]'), // JSON array
  status: text('status').notNull().default('ACTIVE'), // 'ACTIVE' | 'RESOLVED'
  triggeredByUid: text('triggered_by_uid'),
  triggeredAt: timestamp('triggered_at').defaultNow().notNull(),
  resolvedAt: timestamp('resolved_at'),
});

export const simulationRuns = pgTable('simulation_runs', {
  id: text('id').primaryKey(),
  simClockBaseSec: integer('sim_clock_base_sec').notNull(),
  elapsedSimSec: integer('elapsed_sim_sec').notNull(),
  scenario: text('scenario').notNull(),
  demandRegime: text('demand_regime').notNull(),
  trafficIntensity: doublePrecision('traffic_intensity').notNull(),
  sourceMode: text('source_mode').notNull(),
  totalBuses: integer('total_buses').notNull(),
  bunchedCount: integer('bunched_count').notNull(),
  headwayCv: doublePrecision('headway_cv').notNull(),
  avgExcessWaitSec: integer('avg_excess_wait_sec').notNull(),
  onTimePct: doublePrecision('on_time_pct').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
});

export const holdingEvents = pgTable('holding_events', {
  id: text('id').primaryKey(),
  simTimeSec: integer('sim_time_sec').notNull(),
  busId: text('bus_id').notNull(),
  fleetCode: text('fleet_code').notNull(),
  routeId: text('route_id').notNull(),
  stopName: text('stop_name').notNull(),
  holdDurationSec: integer('hold_duration_sec').notNull(),
  policyMode: text('policy_mode').notNull(),
  reason: text('reason').notNull(),
  actorUid: text('actor_uid'),
  appliedAt: timestamp('applied_at').defaultNow().notNull(),
});

// Drizzle Relations
export const usersRelations = relations(users, ({ one }) => ({
  depot: one(depots, {
    fields: [users.assignedDepotId],
    references: [depots.depotId],
  }),
}));

export const routesRelations = relations(routes, ({ many }) => ({
  directions: many(routeDirections),
  plans: many(dispatchPlans),
  blocks: many(vehicleBlocks),
  buses: many(buses),
}));

export const dispatchPlansRelations = relations(dispatchPlans, ({ one, many }) => ({
  route: one(routes, {
    fields: [dispatchPlans.routeId],
    references: [routes.routeId],
  }),
  blocks: many(vehicleBlocks),
  trips: many(gtfsTrips),
}));

export const vehicleBlocksRelations = relations(vehicleBlocks, ({ one }) => ({
  plan: one(dispatchPlans, {
    fields: [vehicleBlocks.planId],
    references: [dispatchPlans.planId],
  }),
  route: one(routes, {
    fields: [vehicleBlocks.routeId],
    references: [routes.routeId],
  }),
  bus: one(buses, {
    fields: [vehicleBlocks.assignedBusId],
    references: [buses.busId],
  }),
}));

export const busesRelations = relations(buses, ({ one, many }) => ({
  route: one(routes, {
    fields: [buses.routeId],
    references: [routes.routeId],
  }),
  depot: one(depots, {
    fields: [buses.depotId],
    references: [depots.depotId],
  }),
  history: many(busAssignmentHistory),
}));

export const busAssignmentHistoryRelations = relations(busAssignmentHistory, ({ one }) => ({
  bus: one(buses, {
    fields: [busAssignmentHistory.busId],
    references: [buses.busId],
  }),
}));
