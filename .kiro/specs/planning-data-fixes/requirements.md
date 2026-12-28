# Requirements Document

## Introduction

The Planning page and the Fleet page both call Spring Boot Orchestrator endpoints, but neither page correctly maps the actual JSON responses those endpoints return. The result: the Planning page always shows empty route plans, blocks never load, the publish action returns 400, and the fleet history spinner never stops.

This spec covers three concrete fix areas, each traceable to a specific response-shape mismatch or missing request field:

1. **Planning route list** — `GET /api/v1/planning/routes` returns `RouteEntity` objects. The front-end tries to read `plan`, `draftPlan`, `activeBusesCount`, and `tripsCount` from them — fields that don't exist on `RouteEntity`. The route cards always look empty.

2. **Planning detail panel** — `GET /api/v1/planning/routes/:id` returns `{ route, plans, blocks }`. The front-end maps it to `{ directionPlan, dispatchPlan, draftPlan, stops, blocks, trips, assignedBuses, reserveBuses }`. The mapping is wrong — it reads a field called `plans[0]` correctly but misses `blocks` entirely on some code paths, and `stops`, `trips`, and `assignedBuses` always come back empty because the endpoint never sends them.

3. **Planning publish 400** — `POST /api/v1/planning/plans/:planId/publish` requires the plan to exist and be in APPROVED state. The front-end sends `{ routeId }` but the controller ignores the body and reads only the `planId` from the path — so the 400 comes from the state machine (plan not in APPROVED state, because Validate was never called, because the phase stepper logic and button gating were broken in the previous state). Additionally, the publish action now needs the same live-bus body fix as the CP-SAT modal.

4. **Fleet history spinner** — `GET /api/v1/fleet/history/:busId` returns `BusAssignmentHistoryEntity` objects with `startedAt` as a Jackson-serialized `Instant` (ISO-8601 string). The front-end `BusHistoryRow` interface already declares `startedAt: string` — it should work. The spinner never stops because `fetchBusHistory` is called but the history response might be an error (e.g., 503 degraded from preview runtime) that never sets `setLoadingHistory(false)` correctly due to a missing `finally` block guard.

## Glossary

- **RouteEntity**: Spring Boot JPA entity for the `routes` table. Fields: `routeId`, `shortName`, `longName`, `color`, `scheduledHeadwaySec`, `baseSpeedKmh`, `totalLengthMeters`, `stopsCount`. Does NOT have `plan`, `draftPlan`, `activeBusesCount`.
- **DispatchPlanEntity**: Spring Boot JPA entity for `dispatch_plans` table. Fields: `planId`, `routeId`, `version`, `status`, `scheduledHeadwaySec`, `layoverMin`, `serviceStart`, `serviceEnd`, `targetFleetCount`, `minRequiredFleet`, `roundTripCycleMin`, `notes`.
- **VehicleBlockEntity**: Spring Boot JPA entity for `vehicle_blocks` table. Fields: `blockId`, `planId`, `routeId`, `blockCode`, `assignedBusId`, `assignedFleetCode`, `pullOutTime`, `pullInTime`, `tripsCount`, `status`.
- **Route detail endpoint**: `GET /api/v1/planning/routes/:id` returns `{ route: RouteEntity, plans: DispatchPlanEntity[], blocks: VehicleBlockEntity[] }`.
- **Route list endpoint**: `GET /api/v1/planning/routes` returns `RouteEntity[]`.
- **Phase stepper**: The 4-step workflow (Draft → Validate → Assign Blocks → Publish) in the Planning page that gates each action button.
- **APPROVED state**: The plan status after blocks are assigned (Phase 3). Publish only succeeds from APPROVED state.

## Requirements

### Requirement 1: Planning Route List — Enrich with Plan Data

**User Story:** As a planner, when I open the Planning page, I want each route in the left-hand corridor list to show its current plan status, headway, and fleet count, so I can see at a glance which lines have published plans and which need attention.

#### Acceptance Criteria

1. WHEN `GET /api/v1/planning/routes` returns a `RouteEntity[]` THEN the Planning page SHALL fetch the most recent plan for each route by calling `GET /api/v1/planning/routes/:id` for the first selected route immediately, and load remaining route plans lazily (only when selected).
2. WHEN a `RouteEntity` is loaded from the list endpoint THEN the route card SHALL display `shortName`, `longName`, `color`, and `totalLengthMeters` from the entity directly (these fields exist on `RouteEntity`).
3. WHEN a route's plan has been fetched THEN the route card SHALL show the plan status badge (`DRAFT`, `VALIDATED`, `APPROVED`, or `PUBLISHED`) next to the route name.
4. WHEN no plan has been fetched yet for a route THEN the status badge SHALL be absent and the headway SHALL display the route's `scheduledHeadwaySec` from `RouteEntity` as a default.
5. IF `GET /api/v1/planning/routes` returns HTTP 503 with `degraded: true` THEN the page SHALL show the existing "Orchestrator Offline" banner (already implemented).

---

### Requirement 2: Planning Detail Panel — Correct Response Mapping

**User Story:** As a planner, when I select a route, I want the detail panel to show the actual schedule parameters from the saved plan, the blocks table with real data, and the correct feasibility equation so I can make informed edits.

#### Acceptance Criteria

1. WHEN `GET /api/v1/planning/routes/:id` returns `{ route, plans, blocks }` THEN the Planning page SHALL map `plans[0]` (highest version) as the active plan and find the DRAFT entry separately for `draftPlan`.
2. WHEN the response includes `blocks` THEN the blocks table SHALL render all returned `VehicleBlockEntity` rows including `blockCode`, `pullOutTime`, `pullInTime`, `tripsCount`, and `status`.
3. WHEN the active plan exists THEN the schedule parameter inputs SHALL pre-populate from the plan's `scheduledHeadwaySec`, `layoverMin`, `serviceStart`, `serviceEnd`, `targetFleetCount`, and `notes` fields.
4. WHEN `stops`, `trips`, `assignedBuses`, and `reserveBuses` are absent from the response (they are not returned by the current endpoint) THEN those sections SHALL show a "Not available in this view" placeholder instead of an infinite loading state.
5. IF `GET /api/v1/planning/routes/:id` returns HTTP 503 with `degraded: true` THEN the detail panel SHALL show the inline `planError` banner (already implemented).

---

### Requirement 3: Planning Publish — Correct Phase Pre-Condition and Body

**User Story:** As a planner, when I click "Publish to SUMO" after completing all phases, I want the publish to succeed without a 400 error, and I want to see confirmation that the plan is now live.

#### Acceptance Criteria

1. WHEN the user clicks "4. Publish to SUMO" THEN the Planning page SHALL verify that `activeDraft` is non-null and its status is `APPROVED` before sending the request; if the plan is not in APPROVED state THEN the button SHALL be disabled with tooltip "Complete Phase 3 (Assign Blocks) first."
2. WHEN publishing THEN `POST /api/v1/planning/plans/:planId/publish` SHALL be called with only the path parameter — no body fields are required by the Spring controller (it reads only `planId` from the path).
3. WHEN the publish succeeds THEN the Planning page SHALL call `fetchOverview()` and `fetchDetail()` to reload the updated plan status, and SHALL call `refreshSnapshot()` to reflect any SUMO changes.
4. WHEN the publish returns HTTP 409 (plan already published) THEN the inline `planError` banner SHALL show "A published plan already exists for this route."
5. WHEN the publish returns HTTP 400 THEN the inline `planError` banner SHALL show the `error` field from the response body verbatim.

---

### Requirement 4: Fleet History — Stop the Infinite Spinner

**User Story:** As a dispatcher, when I select a bus in the Fleet page, I want the history panel to either show the assignment events or tell me clearly that there is no history — not spin forever.

#### Acceptance Criteria

1. WHEN `GET /api/v1/fleet/history/:busId` succeeds THEN `loadingHistory` SHALL be set to `false` and the history rows SHALL render.
2. WHEN `GET /api/v1/fleet/history/:busId` returns HTTP 503 with `degraded: true` THEN `loadingHistory` SHALL be set to `false` and the history panel SHALL show "Orchestrator offline — history unavailable."
3. WHEN `GET /api/v1/fleet/history/:busId` throws a network error THEN `loadingHistory` SHALL be set to `false` and the history panel SHALL show "Could not load history."
4. WHEN `fetchBusHistory` is called, `setLoadingHistory(false)` SHALL execute in every exit path — success, 503, non-ok response, and thrown exception.
5. WHEN the history endpoint returns an empty array THEN the existing "No assignment history for this bus yet" placeholder SHALL render immediately (not a spinner).

---

### Requirement 5: Fleet List and Add Bus — Degraded Mode Detection

**User Story:** As a dispatcher, when the Spring Boot backend is offline, I want the Fleet page to tell me clearly instead of showing an empty roster or a spinning add-bus button.

#### Acceptance Criteria

1. WHEN `GET /api/v1/fleet/buses` returns HTTP 503 with `degraded: true` THEN the fleet roster SHALL show a full-width amber "Orchestrator Offline — fleet data requires the Spring Boot backend" banner instead of an empty table.
2. WHEN `POST /api/v1/fleet/buses` returns HTTP 503 with `degraded: true` THEN the Commission modal SHALL close and show a toast notification: "Orchestrator offline — commissioning requires the full backend stack."
3. WHEN `POST /api/v1/fleet/assign` returns HTTP 503 with `degraded: true` THEN the assignment form SHALL show the inline `feedback` banner: "Orchestrator offline — assignment requires the full backend stack."
4. WHEN the backend comes back online and `fetchBusesAndDepots` succeeds THEN the offline banner SHALL be cleared.

---

### Requirement 6: Planning Optimizer Suggestion Card — Human-Readable Redesign

**User Story:** As a planner, when the CP-SAT optimizer returns a schedule suggestion, I want to see a clear, human-readable card that explains what will change and why — not raw equations and solver internals.

#### Acceptance Criteria

1. WHEN a plan suggestion is returned THEN the suggestion card SHALL show: a headline summary ("Reduce headway from Xm to Ym — saves ~Z min wait per passenger"), the change deltas (headway change, fleet change, layover change) as simple labeled rows with colored up/down indicators.
2. WHEN the suggestion would require more buses THEN that delta SHALL be displayed in amber with a warning icon; WHEN it would require fewer THEN in emerald with a checkmark icon.
3. THE suggestion card SHALL NOT display any mathematical equations, solver variable names, or internal solver state (e.g., "N×H ≥ 2T+2L" SHALL be removed).
4. WHEN the suggestion includes a `rationale` text THEN it SHALL be shown as a plain-language paragraph below the deltas.
5. THE suggestion card SHALL include two action buttons: "Apply This Plan" (pre-fills the schedule parameters and immediately calls Save Draft) and "Discard" (clears the suggestion without changing inputs).
