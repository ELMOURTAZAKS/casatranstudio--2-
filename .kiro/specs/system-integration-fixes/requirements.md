# Requirements Document

## Introduction

Five concrete bugs were confirmed by reading every relevant source file — no assumptions. Each bug has a specific location and a specific fix. This spec covers all five together because they interact: fixing the publish gate (Finding 2) requires knowing the correct status word, which comes from reading the same Spring Boot service that Finding 1's endpoint change targets.

**Files changed:**
- Spring Boot: `PlanningController.java` (Finding 1 — new enriched route list endpoint)
- Frontend: `PlanningPage.tsx` (Findings 1, 2, 5)
- Frontend: `FleetPage.tsx` (Finding 3)
- Frontend: `LiveNetworkPage.tsx` (Finding 4 — CP-SAT apply body)

**What each finding is:**

- **Finding 1**: `GET /api/v1/planning/routes` returns `RouteEntity[]` with no plan data. Front-end route list always shows null plans. Spring must be changed to return `{ route, latestPlan }[]` per route in one query.
- **Finding 2**: Publish gate checks `activePlan?.status !== 'APPROVED'` but Spring sets Phase 3 plans to `BLOCKED`. Publish is always blocked by the front-end.
- **Finding 3**: `fetchBusesAndDepots` has `snapshotBuses` in its `useCallback` deps. Every 500ms snapshot triggers a full API re-fetch and table re-render — the visible glitch.
- **Finding 4**: CP-SAT apply returns HTTP 200 `{ applied: false, applyBlockedReason: 'solver_fallback_requires_explicit_opt_in' }` when ML service is offline. Front-end doesn't handle this — shows "Orchestrator did not confirm holds." Adding `forceApplyFallback: true` to the apply body tells Spring to allow the fallback solver to apply holds.
- **Finding 5**: Phase stepper checks `'APPROVED'` in 4 places. Spring never produces that status. Steps 2 and 3 never show as done/active correctly.

## Glossary

- **RouteEntity**: Spring JPA entity for the `routes` table. Fields: `routeId`, `shortName`, `longName`, `color`, `scheduledHeadwaySec`, `baseSpeedKmh`, `totalLengthMeters`, `stopsCount`. No plan data.
- **DispatchPlanEntity**: Spring JPA entity for `dispatch_plans`. Key field: `status` — values are `DRAFT`, `VALIDATED`, `BLOCKED`, `PUBLISHED`, `ARCHIVED`. Note: `BLOCKED` is what Phase 3 produces, not `APPROVED`.
- **PlanSeedingService**: Runs at Spring Boot startup. Creates a `PUBLISHED` plan for every route that has no plan. These plans exist in PostgreSQL — the front-end just never fetches them in the route list.
- **forceApplyFallback**: Request body flag for `POST /api/v1/dispatch/optimize`. When `true`, allows Spring's heuristic fallback solver to apply holds even if the ML service is unavailable.
- **applyBlockedReason**: Field in the optimize response when apply is blocked by fallback policy. Value: `'solver_fallback_requires_explicit_opt_in'`.

## Requirements

### Requirement 1: Planning Route List Returns Plan Data

**User Story:** As a planner, when I open the Planning page, each route in the corridor list must show its current published plan status and headway, so I can see at a glance which lines have GTFS baseline plans and which have custom optimized plans.

#### Acceptance Criteria

1. WHEN `GET /api/v1/planning/routes` is called THEN the response SHALL be an array of objects each containing `route` (the full `RouteEntity` fields) and `latestPlan` (the most recent `DispatchPlanEntity` for that route, or `null` if none exists), computed in a single database query without N+1 fetches.
2. WHEN the front-end receives the enriched list THEN each route card in the corridor list SHALL display the plan status badge (PUBLISHED / DRAFT / VALIDATED / BLOCKED) if `latestPlan` is non-null.
3. WHEN `latestPlan` is non-null THEN the route card SHALL display the plan's `scheduledHeadwaySec` as the headway, not the route's default `scheduledHeadwaySec`.
4. WHEN `latestPlan` is non-null and its status is `DRAFT`, `VALIDATED`, or `BLOCKED` THEN the route card SHALL show the plan status in the same amber badge style as the previous `draftPlan` badge.
5. WHEN `latestPlan` is null (no plan seeded or all archived) THEN the route card SHALL show no badge and shall display the route's `scheduledHeadwaySec` as the default headway.

---

### Requirement 2: Publish Phase Gate Uses Correct Status

**User Story:** As a planner, after I complete Phase 3 (Assign Blocks), I want the Publish button to become active so I can send the plan live to SUMO.

#### Acceptance Criteria

1. WHEN a plan's status is `BLOCKED` (Phase 3 complete) THEN the "4. Publish to SUMO" button SHALL be enabled.
2. WHEN a plan's status is `DRAFT` or `VALIDATED` THEN the "4. Publish to SUMO" button SHALL be disabled with tooltip "Complete Phase 3 (Assign Blocks) first."
3. WHEN `handlePublishPlan` is called THEN the front-end SHALL allow publish if `activePlan?.status === 'BLOCKED'` or `activePlan?.status === 'PUBLISHED'` (re-publish a new draft after archiving the old one — handled by Spring). It SHALL block if status is `DRAFT` or `VALIDATED`.
4. WHEN the publish succeeds THEN the route's plan in the corridor list SHALL update to show `PUBLISHED` status.

---

### Requirement 3: Phase Stepper Reflects Actual Spring Status Vocabulary

**User Story:** As a planner, I want the phase stepper to accurately show which phase is complete, active, and pending based on the plan's real status from the database.

#### Acceptance Criteria

1. WHEN a plan has status `DRAFT` THEN Phase 1 circle SHALL be active (blue), Phases 2–4 SHALL be pending (grey).
2. WHEN a plan has status `VALIDATED` THEN Phase 1 SHALL be done (green checkmark), Phase 2 SHALL be active, Phases 3–4 pending.
3. WHEN a plan has status `BLOCKED` THEN Phases 1–2 SHALL be done, Phase 3 SHALL be active, Phase 4 pending.
4. WHEN a plan has status `PUBLISHED` and no active draft THEN all four phases SHALL be done (green).
5. The status word `APPROVED` SHALL NOT appear anywhere in the stepper logic, the publish gate, or any status comparison — it is replaced throughout with `BLOCKED`.

---

### Requirement 4: Fleet Page Does Not Re-Fetch on Every Snapshot

**User Story:** As a dispatcher, when I open the Fleet page, the roster table must not flicker and re-render every half-second while the live simulation is running.

#### Acceptance Criteria

1. WHEN the WebSocket snapshot updates (every 500ms) THEN `fetchBusesAndDepots` SHALL NOT be called — only the live-field enrichment SHALL re-run.
2. WHEN the user explicitly clicks "Refresh Fleet" THEN `fetchBusesAndDepots` SHALL execute and reload from the API.
3. WHEN a bus assignment is saved or a new bus is commissioned THEN `fetchBusesAndDepots` SHALL execute once to reload the roster.
4. WHEN live telemetry fields (speed, load, bunching status) change for a bus that is already in the roster THEN those values SHALL update in the table without triggering an API call.

---

### Requirement 5: CP-SAT Apply Works When ML Service Is Offline

**User Story:** As a dispatcher, when I click "Apply N Optimal Holds", the holds must be applied even if the external ML service is unavailable, using Spring's fallback solver.

#### Acceptance Criteria

1. WHEN `POST /api/v1/dispatch/optimize` returns HTTP 200 with `applied: false` and `applyBlockedReason: 'solver_fallback_requires_explicit_opt_in'` THEN the front-end SHALL automatically retry the request with `forceApplyFallback: true` added to the body.
2. WHEN the retry succeeds (`applied: true`) THEN the modal SHALL close normally.
3. WHEN the retry also returns `applied: false` THEN the modal SHALL show the error: "Solver used fallback mode — holds could not be applied. The ML service may be offline."
4. WHEN the initial apply succeeds without needing the fallback retry THEN the existing success path applies unchanged.
