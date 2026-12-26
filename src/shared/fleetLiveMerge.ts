/**
 * Pure fleet live-field merge (task 5.1, ui-ux-hardening).
 *
 * Combines PostgreSQL fleet rows with snapshot bus telemetry strictly by
 * bus identity. Row set, order, and non-live fields are never altered;
 * unmatched rows carry null live fields so the page can render its offline
 * treatment. Field-name adaptation to the concrete `SimulationSnapshot`
 * bus shape happens at the call site.
 *
 * Requirements: 4.1, 4.2, 4.3.
 */

/** Snapshot bus telemetry consumed by the merge; names match shared types. */
export interface SnapshotBusFields {
  busId: string;
  speedKmh: number;
  passengerLoad: number;
  bunchingStatus: string;
  nextStopName: string;
}

/** Live fields added to every fleet row after the merge. */
export interface LiveFields {
  liveSpeedKmh: number | null;
  liveLoad: number | null;
  liveBunchingStatus: string | null;
  liveNextStopName: string | null;
}

/**
 * Merge live snapshot telemetry into fleet rows by `busId`.
 *
 * Output length and row order equal the input rows; each output row is the
 * input row plus live fields taken from the snapshot bus sharing its bus ID,
 * or all-null live fields when no snapshot bus matches.
 */
export function mergeFleetLiveFields<T extends { busId: string }>(
  rows: T[],
  snapshotBuses: SnapshotBusFields[],
): (T & LiveFields)[] {
  const byId = new Map(snapshotBuses.map((bus) => [bus.busId, bus]));
  return rows.map((row) => {
    const live = byId.get(row.busId);
    if (!live) {
      return {
        ...row,
        liveSpeedKmh: null,
        liveLoad: null,
        liveBunchingStatus: null,
        liveNextStopName: null,
      };
    }
    return {
      ...row,
      liveSpeedKmh: live.speedKmh,
      liveLoad: live.passengerLoad,
      liveBunchingStatus: live.bunchingStatus,
      liveNextStopName: live.nextStopName,
    };
  });
}

/**
 * True while a commissioned bus has not yet appeared in any snapshot, i.e.
 * its live telemetry sync from SUMO is still pending.
 */
export function isPendingLiveSync(busId: string, snapshotBusIds: Set<string>): boolean {
  return !snapshotBusIds.has(busId);
}
