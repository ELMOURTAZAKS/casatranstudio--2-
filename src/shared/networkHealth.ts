/**
 * Network Health Dashboard derivation — shared pure module
 * (ui-ux-hardening task 9.1).
 *
 * Requirement 9: the dashboard aggregates network figures (active buses,
 * bunched pairs, headway CV, active holds), incident coverage (active
 * incident count, affected route count), SUMO status (TraCI connection,
 * mapped vehicles, source mode), and data-plane health (Spring,
 * PostgreSQL, MongoDB, telemetry document count, run count, last snapshot
 * timestamp). Every field is derived purely from the four input payloads;
 * any field whose source payload is absent is `null` where the summary
 * type is nullable, and `0` for count fields.
 *
 * Pure TypeScript only: no React, no network, no clock access.
 */

export interface NetworkHealthInput {
  snapshot: {
    buses: { bunchingStatus: string }[];
    kpis: { bunchedPairsCount: number; headwayCV: number; activeHoldsCount: number };
    config: { sourceMode: string; running: boolean };
  } | null;
  incidents: { status: string; affectedRouteIds?: string[] }[];
  sumoStatus: {
    sourceMode?: string;
    traciStatus?: { connected: boolean; mappedVehicles: number };
  } | null;
  telemetryStatus: {
    springConnected: boolean;
    lastSnapshotAt: string | null;
    relationalStore: { connected: boolean; runsCount: number };
    telemetryStore: { connected: boolean; collectionCounts: Record<string, number> };
  } | null;
}

export interface NetworkHealthSummary {
  activeBusCount: number;
  bunchedPairCount: number;
  headwayCvPct: number;
  activeHoldsCount: number;
  activeIncidentCount: number;
  affectedRouteCount: number;
  sumoConnected: boolean | null;
  sumoVehicleCount: number | null;
  sourceMode: string | null;
  springConnected: boolean | null;
  postgresConnected: boolean | null;
  mongoConnected: boolean | null;
  telemetryDocCount: number | null;
  lastSnapshotAt: string | null;
  runCount: number | null;
}

/** Bus bunching statuses that mark a bus as out of active service. */
const OUT_OF_SERVICE_STATUSES = new Set(['', 'OUT_OF_SERVICE', 'DEPOT']);

function isActiveBus(bus: { bunchingStatus: string }): boolean {
  return bus.bunchingStatus !== null && !OUT_OF_SERVICE_STATUSES.has(bus.bunchingStatus);
}

function sumCollectionCounts(counts: Record<string, number> | undefined): number {
  if (!counts) return 0;
  let total = 0;
  for (const value of Object.values(counts)) {
    if (typeof value === 'number' && Number.isFinite(value)) total += value;
  }
  return total;
}

export function deriveNetworkHealth(input: NetworkHealthInput): NetworkHealthSummary {
  const snapshot = input.snapshot ?? null;
  const sumoStatus = input.sumoStatus ?? null;
  const telemetryStatus = input.telemetryStatus ?? null;
  const incidents = Array.isArray(input.incidents) ? input.incidents : [];

  const activeIncidents = incidents.filter((incident) => incident.status === 'ACTIVE');
  const affectedRoutes = new Set<string>();
  for (const incident of activeIncidents) {
    for (const routeId of incident.affectedRouteIds ?? []) {
      if (routeId !== '') affectedRoutes.add(routeId);
    }
  }

  const sumoSourceMode = sumoStatus?.sourceMode ?? snapshot?.config.sourceMode ?? null;
  const telemetryDocCount = telemetryStatus
    ? sumCollectionCounts(telemetryStatus.telemetryStore?.collectionCounts)
    : null;

  return {
    // Network figures — counts default to 0 when the snapshot payload is absent.
    activeBusCount: snapshot ? snapshot.buses.filter(isActiveBus).length : 0,
    bunchedPairCount: snapshot?.kpis.bunchedPairsCount ?? 0,
    headwayCvPct: snapshot?.kpis.headwayCV ?? 0,
    activeHoldsCount: snapshot?.kpis.activeHoldsCount ?? 0,

    // Incident coverage.
    activeIncidentCount: activeIncidents.length,
    affectedRouteCount: affectedRoutes.size,

    // SUMO status — null when the SUMO status payload is absent.
    sumoConnected: sumoStatus?.traciStatus?.connected ?? null,
    sumoVehicleCount: sumoStatus?.traciStatus?.mappedVehicles ?? null,
    sourceMode: sumoSourceMode,

    // Data-plane health — null when the telemetry status payload is absent.
    springConnected: telemetryStatus?.springConnected ?? null,
    postgresConnected: telemetryStatus?.relationalStore?.connected ?? null,
    mongoConnected: telemetryStatus?.telemetryStore?.connected ?? null,
    telemetryDocCount,
    lastSnapshotAt: telemetryStatus?.lastSnapshotAt ?? null,
    runCount: telemetryStatus?.relationalStore?.runsCount ?? null,
  };
}
