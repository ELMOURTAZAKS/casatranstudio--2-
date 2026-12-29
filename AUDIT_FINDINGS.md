# Casatran Studio — End-to-End Audit Findings
Date: 2026-12-28

## System State
- **Runtime**: Full Docker Compose (all 7 containers healthy)
- **Spring Boot image**: 2026-12-28T07:58 (contains findLatestPerRoute change)
- **Frontend image**: 2026-12-28T13:04 (contains all prior crash fixes)
- **Test baseline**: 231 tests total, 6 test classes failing

---

## Finding 1 — CP-SAT: `nextStopId` is undefined on SimulatedBus [CRITICAL]

**Evidence**: `src/shared/types.ts` line 139 — `SimulatedBus` has `nextStopIndex: number` only. There is no `nextStopId` field. `LiveNetworkPage.tsx` line 303 casts `(b as unknown as Record<string, unknown>).nextStopId as string ?? ''` → always `''`.

**Impact**: Every bus sent to Spring for CP-SAT has `next_stop_id: ""`. Spring's `toBusInput` reads `nextStopId` from the request; if blank, falls back to `nextStopNode.path("stopId")` from the snapshot route. But the live snapshot's `routes[].stops` is **empty** (confirmed: `Stops count: 0` from snapshot). So every BusInput has `nextStopId = ""` and `nextStopName = ""`.

**Fix**: Derive `nextStopId` from the route's ordered stops using `nextStopIndex`. The stop data IS in PostgreSQL (`route_stops` table, 320 rows). The bus `predictions.upcomingStops[0].stopId` is also available in the snapshot.

---

## Finding 2 — CP-SAT: `estimated_arrival_sec` defaults to 0 when Spring's snapshot has no stops [CRITICAL]

**Evidence**: Spring's `busesFromLiveSnapshot()` builds `nextStopNode` from `snapshot.routes[routeId].stops[nextStopIndex]`. But snapshot routes have 0 stops. So `nextStopNode = null`. Then `estimatedArrivalSec = bus.path("predictions").path("nextStopEtaSec").asInt(intOr(..., 0, ...))`. The bus payload from the frontend DOES include `estimated_arrival_sec: 0` (hardcoded in `LiveNetworkPage` line 299-300). 

**BUT**: Spring also reads from `bus.path("predictions").path("nextStopEtaSec")` which is NOT in the buses array sent by the frontend. The snapshot buses DO have `predictions.nextStopEtaSec` (confirmed: `etaSec=848` for a bunched bus). So when Spring falls back to its own `busesFromLiveSnapshot()` (not the frontend-supplied buses), ETAs work. When the frontend sends buses, the ETA is 0.

**Fix**: The frontend must include `estimated_arrival_sec: b.predictions.nextStopEtaSec` and `scheduled_arrival_sec: b.predictions.nextStopScheduledEtaSec` in the buses it sends.

---

## Finding 3 — CP-SAT: OR-Tools label used for heuristic when model returns infeasible [HIGH]

**Evidence**: `ml_service/optimizer.py` lines 155-170 — when `status not in (OPTIMAL, FEASIBLE)`, it sets `has_ortools = False` and falls through to heuristic. But the returned `solver` is `"OR_TOOLS_CP_SAT"` only when `has_ortools=True`. The heuristic returns `"HEURISTIC_FALLBACK"`. This is actually correct.

**HOWEVER**: `solve_holding_optimization` with a single bus skips the OR-Tools block entirely (`if has_ortools and len(sorted_buses) > 1`) and goes directly to heuristic. But the returned `solver` is still `"OR_TOOLS_CP_SAT"` if `has_ortools=True`. This is wrong — a single bus was solved with heuristic but labeled OR_TOOLS_CP_SAT.

**Fix**: The single-bus path that skips the CP-SAT model must return `solver: "HEURISTIC_FALLBACK"`.

---

## Finding 4 — CP-SAT: `dispatchCommand` swallows MQTT failures silently [HIGH]

**Evidence**: `SimulationCommandService.dispatchCommand()` has `catch (Exception e) { log.error(...); }` — exception is logged and swallowed. `DispatchController` calls `dispatchHoldCommand(...)` then immediately sets `decision.put("applied", true)` and increments `appliedCount`. The response `applied: true` is returned even if MQTT delivery failed.

**Fix**: `dispatchCommand` must throw on failure (or return a boolean). The controller must only mark `applied=true` and persist the holding event when dispatch succeeds.

---

## Finding 5 — Planning: `getRoutePlans` does not return stops, trips, directions [HIGH]

**Evidence**: `PlanningController.getRoutePlans()` returns only `{ route, plans, blocks }`. Route stops (320 rows in DB), route directions (0 rows), GTFS trips (0 rows), GTFS stop times (0 rows) are never included. The frontend tries to show timetables and stop schedules but always gets empty arrays.

**Root**: `route_directions` table has 0 rows. `gtfs_trips` has 0 rows. These are populated only by GTFS import. **Route stops DO exist (320 rows)**.

**Fix**: Include route stops in `getRoutePlans` response. Display empty state when trips/stop-times don't exist (no GTFS import done yet). Do not fabricate trip data.

---

## Finding 6 — Planning: Bus candidate pool is empty in Phase 3 [MEDIUM]

**Evidence**: `fetchDetail` now calls `/api/v1/fleet/buses` to get all buses. But `candidatePool` in PlanningPage is derived from `detail.assignedBuses` and `detail.reserveBuses`, which now have all 86 buses. This IS now working from the last fix.

**Remaining issue**: The blocks table is empty for routes with no DRAFT plan (default PUBLISHED plans have 0 blocks in `vehicle_blocks`). Phase 3 "Approve Block Assignments" button is disabled when `detail.blocks.length === 0`. User cannot proceed without first running Phase 2 (Validate).

---

## Finding 7 — Fleet: `liveSpeedKmh` undefined crashes on page load [CRITICAL — already partially fixed]

**Evidence**: `BusEntity` from Spring has no `liveSpeedKmh` field. The `fetchBusesAndDepots` now calls `mergeFleetLiveFields` immediately with `snapshotBusesRef.current`, but the snapshot may have buses with `speedKmh` not matching fleet `busId` format. 

**Confirmed**: Snapshot busIds are `BUS_L05_1`, `BUS_L05_2` etc. Fleet busIds are `BUS_L05_01`, `BUS_L05_02` etc. The `mergeFleetLiveFields` matches by `busId` exactly — these are DIFFERENT. So live enrichment always produces `liveSpeedKmh: null`. This means `.toFixed()` guard of `!= null` is correct and won't crash. ✓

---

## Finding 8 — White screen: React error boundary missing [HIGH]

**Evidence**: `App.tsx` has no `ErrorBoundary` component wrapping operational routes. Any unhandled render error propagates to React root and shows a blank page. The `.toFixed()` and `.map()` on undefined crashes are caught by fixes already applied, but future crashes will still blank the entire app.

**Fix**: Add a React `ErrorBoundary` around `<Outlet />` in `AppShell`.

---

## Finding 9 — Test failures: `SimulatorControllerSliceTest` [MEDIUM]

**Evidence**: All 13 tests fail with `ApplicationContext failure threshold exceeded`. Root cause is a missing `@MockBean` for `SimulatorWorkerClient` added after the test was written. The `SimulatorController` now uses `SimulatorWorkerClient` but the slice test doesn't mock it.

**Fix**: Add `@MockBean SimulatorWorkerClient simulatorWorkerClient;` to the test class.

---

## Finding 10 — Test failures: ML/Telemetry endpoint auth [LOW]

**Evidence**: `MlEndpointProvenanceSliceTest.anonymousMlStatusIsRejectedWith401Json` expects 401 but gets 200. `SecurityConfig` declares `GET /api/v1/ml/status` as `permitAll()`. The test expectation is wrong — public ML status is intentional. Same for `TelemetryHistorySliceTest`.

**Fix**: Update tests to match actual security intent, or update SecurityConfig to require auth on ml/status.

---

## Finding 11 — FirebaseUserResolver NullPointerException [LOW]

**Evidence**: `FirebaseUserResolverTest.rejectsUnknownUidAsUnauthorizedInsteadOfDefaultingARole` fails because `OperatorRole.from(null)` throws NPE instead of `UnresolvedOperatorException`. When `user.getRole()` returns null, `OperatorRole.from(null)` returns `Optional.empty()` which triggers `orElseThrow(UnresolvedOperatorException)` — but actually NPE happens first inside `from()`.

**Fix**: Add null check in `FirebaseUserResolver.resolve()` before calling `OperatorRole.from()`.

---

## Priority Fix Order

1. CP-SAT input data (nextStopId + estimatedArrivalSec) — fixes the core 400 and solver quality
2. CP-SAT single-bus solver label — honest provenance
3. CP-SAT MQTT failure handling — honest applied state
4. React ErrorBoundary — white screen resilience
5. Planning: include route stops in detail response
6. Test fixes: SimulatorControllerSliceTest MockBean
7. Test fixes: auth expectation corrections
8. FirebaseUserResolver NPE
