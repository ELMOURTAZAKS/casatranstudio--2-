# Implementation Plan: ui-ux-hardening

## Overview

Harden the Casatran Studio operator console in nine increments: session/auth resilience, WebSocket broadcast serialization, SUMO header badge, Fleet page enrichment plus depot seeding, incident dispatch feedback, the notification stack redesign, scenario visual feedback, planning contract/workflow fixes, and the two missing screens (Network Health Dashboard, Alert History), finishing with design-system consistency passes. Every input-varying behavior is first extracted into a pure module under `src/shared/` and covered by fast-check property tests; UI wiring then consumes those modules. All UI uses existing Tailwind design tokens and adds no dependencies.

## Tasks

- [x] 1. Session and auth error-state fixes (Bugs 1–3)
  - [x] 1.1 Create `src/shared/sessionState.ts` with `SessionOutcome`, `SessionState`, and the pure `classifySession` classifier including the 401/403 verification message and the network/5xx backend-unreachable message
    - Write the module with exported types and classifier; no React imports
    - _Requirements: 1.3, 1.4, 1.5, 1.6_
  - [x] 1.2 Write property test for session classification
    - **Property 1: Session state classification is total and session-preserving**
    - **Validates: Requirements 1.2, 1.3, 1.4, 1.5, 1.6**
    - fast-check over all outcome kinds; ≥100 examples; tag `Feature: ui-ux-hardening, Property 1`
  - [x] 1.3 Add `sessionState` to `AuthContext` and map profile-load results (ok / HTTP status / thrown error) into the classifier without ever clearing `firebaseUser` on backend failures
    - Modify `src/context/AuthContext.tsx`; keep `refreshProfile` semantics; retain profile/permissions state behavior
    - _Requirements: 1.3, 1.4, 1.6_
  - [x] 1.4 Fix the two quoted JSX labels in `src/components/layout/AppShell.tsx` so buttons render `Sign In` and `Sign in with Google`
    - Remove quote-wrapped children at the connecting-state card button (~line 167) and the header sign-in button (~line 73)
    - _Requirements: 1.1_
  - [x] 1.5 Render the backend-error card with Retry in AppShell when `sessionState` is `backend_error`
    - White `rounded-xl` card on `bg-slate-50`; message from the classifier reason; blue-600 Retry button calling `void refreshProfile()`; keep the distinct SUMO connection-error text; also push a `system`-category error notification once per failure transition
    - _Requirements: 1.2_
  - [x] 1.6 Write unit/component examples for the auth error surface
    - Assert exact button labels without apostrophes, the backend-error card text, and that Retry invokes `refreshProfile`; assert `RequireAuth` gates on `firebaseUser` presence only
    - **Property 2: RequireAuth gate depends only on the Firebase user**
    - **Validates: Requirements 1.1, 1.2, 1.7**

- [x] 2. WebSocket broadcast serialization (Bug 4)
  - [x] 2.1 Add per-session send locks and failure eviction to `TransitDashboardWebSocketHandler`
    - Add `ConcurrentHashMap`-backed lock map plus dead-session set; route `broadcastSnapshot` sends and the cached-envelope delivery in `afterConnectionEstablished` through one `sendLocked` helper; catch IOException and IllegalStateException per session, remove the failed session, continue the loop; clean lock/dead entries on close/transport error; keep `getActiveSessionCount` excluding dead sessions and keep raw snapshot/corridor accessors unchanged
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 2.2 Write JUnit concurrency and eviction tests for the handler
    - Fire concurrent `broadcastSnapshot` calls against fake sessions that record in-flight send windows; assert max one concurrent send per session, all healthy sessions receive every frame, a throwing session is evicted while others still receive frames, and a newly connected session receives the cached envelope first
    - **Property 3: WebSocket sends are serialized per session and survive session failures**
    - **Validates: Requirements 2.1, 2.2, 2.3**

- [x] 3. SUMO source-mode header badge (Bug 5)
  - [x] 3.1 Create `src/shared/sourceModeBadge.ts` with the pure `resolveSourceBadge(traciConnected, sourceMode)` resolver
    - Return `'SUMO'` iff TraCI connected and mode `EXTERNAL_TRACI`, otherwise `'SIM'`
    - _Requirements: 3.1, 3.2_
  - [x] 3.2 Write property test for badge resolution
    - Table/property coverage over all `(connected, sourceMode)` pairs; ≥100 examples; tag `Feature: ui-ux-hardening, Property 4`
    - **Property 4: Source-mode badge resolution is a total two-valued function**
    - **Validates: Requirements 3.1, 3.2**
  - [x] 3.3 Render the badge in AppShell header Zone 3 next to the Auto-Equalize button and navigate to `/studio` on activation
    - Green (`emerald`) token styling for SUMO, slate token styling for SIM; `text-[11px]` badge; `title` tooltip explains the mode
    - _Requirements: 3.1, 3.2, 3.3_

- [x] 4. Notification stack and alert history redesign
  - [x] 4.1 Create `src/shared/notificationStack.ts` with `NotificationItem`, `StackState`, the pure `reduceStack` reducer (`push`, `dismiss`, `tick`, `clearHistory`), `MAX_VISIBLE = 5`, `AUTO_DISMISS_MS = 8000`, and `autoExpires(level)`
    - Reducer is clock-injected and side-effect free; push evicts the oldest visible beyond five, appends history deduplicated by id newest-first; tick removes only expired info/warning items
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5_
  - [x] 4.2 Write property tests for the notification reducer
    - Cover cap/ordering, expiry iff-level-and-age, error/critical persistence across ticks, dismissal precision, and history completeness/dedup/ordering
    - **Property 6: Notification stack invariants hold for every push/dismiss/tick sequence**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 10.1**
  - [x] 4.3 Add the pure category classifier `classifyNoticeCategory(source)` to `src/shared/notificationStack.ts` and cover it with a property test
    - Sources: bunching escalation, hold applied/released, scenario change → `operational`; SUMO connection change, backend/command failure, role denial → `system`
    - **Property 7: Notification category assignment is total and disjoint**
    - **Validates: Requirements 6.7**
  - [x] 4.4 Replace `notice`/`pushNotice`/`dismissNotice` in `src/hooks/useTransitStream.ts` with the reducer-backed stack, a 1-second tick effect, and compatibility wrappers `pushNotice(level, message)` defaulting category to `system`
    - Expose `notifications`, `pushNotice(level, message, category?)`, `dismissNotice(id)`, `alertHistory`, `clearAlertHistory()`; route WS notice frames and HTTP error paths through pushes; add operational pushes for bunching escalation to `SEVERE` and hold applied/released acknowledgments
    - _Requirements: 6.1, 6.2, 6.4, 6.5, 6.7_
  - [x] 4.5 Create `src/lib/alertCue.ts` with `playCriticalCue()` using a module-singleton Web Audio oscillator (~180 ms) and `navigator.vibrate?.([120])`, swallowing all failures
    - No new dependencies; called only on `critical` pushes from the stack wiring
    - _Requirements: 6.6_
  - [x] 4.6 Render the notification stack and the Alert History panel in AppShell
    - Fixed bottom-right stack of white `rounded-xl` cards with level-colored accents, category tag, per-item dismiss `X`, and alert semantics; header bell button with session alert count toggling a right-side history drawer listing items newest-first with timestamps, category, level icon, message, a Clear control dispatching `clearAlertHistory()`, and an empty state; add mocked-cue unit examples asserting one cue call on critical push and none for info
    - _Requirements: 6.3, 6.4, 6.6, 10.1, 10.2, 10.3, 10.4_

- [x] 5. Fleet page enrichment and depot seeding
  - [x] 5.1 Create `src/shared/fleetLiveMerge.ts` with `mergeFleetLiveFields(rows, snapshotBuses)` and `isPendingLiveSync(busId, snapshotBusIds)`
    - Pure functions; snapshot bus field access limited to `busId`, `speedKmh`, `load`, `bunchingStatus`, `nextStopName`; unmatched rows get null live fields
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 5.2 Write property tests for the fleet merge and pending-sync predicate
    - fast-check rows/buses with overlapping and disjoint id sets; assert length/order preservation, identity-based live field equality, null-fill on absence, and pending iff absence from the id set
    - **Property 5: Fleet live merge preserves rows and fills live fields exactly on identity**
    - **Validates: Requirements 4.1, 4.2, 4.3**
  - [x] 5.3 Wire snapshot-derived live enrichment, pending-sync chip, empty history/depot states, and the assignment route selector fix into `src/pages/FleetPage.tsx`
    - `useMemo` snapshot bus list/id set, merge rows before render, offline treatment for null live fields; after commission success prepend the returned bus row and show the amber `Pending SUMO sync` chip until the snapshot contains the bus; render explicit empty/unavailable depot and history states with reasons; populate the assignment route dropdown from snapshot routes with `onChange` setting `assignRouteId` directly and no `apiUrl` usage in the handler; push depot/assignment failures as `system` error notifications
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.7_
  - [x] 5.4 Create `DepotSeedingService` in the Orchestrator `service/` package seeding the depots table at startup when empty
    - `@Component implements ApplicationRunner`; idempotent no-op when rows exist; source rows from the bundled Casablanca seed resource / SUMO depot configuration; leave `FleetController.listDepots()` and `SecurityConfig` unchanged
    - _Requirements: 4.6_
  - [x] 5.5 Write JUnit tests for depot seeding idempotence and empty-table startup seeding
    - Empty repository gains seeded rows; pre-populated repository is untouched by the runner
    - _Requirements: 4.6_

- [x] 6. Incident dispatch feedback and visual coverage
  - [x] 6.1 Create `src/shared/incidentEffects.ts` with `INCIDENT_TYPE_SPEED_SCALE`, `SEVERITY_COLOR_CLASS`, and the neutral fallback class
    - Speed scales: BLOCKAGE 0.25, SLOWDOWN 0.48, SURGE 0.62; severity colors: MODERATE amber, HIGH orange, CRITICAL red, fallback slate
    - _Requirements: 5.1, 5.5_
  - [x] 6.2 Write property tests for the incident metadata tables
    - Assert speed scale ∈ (0,1) for every type; exactly one color class per severity with fallback iff unknown; preview derivation yields non-empty affected route lists
    - **Property 12: Incident dispatch metadata tables are total and bounded**
    - **Validates: Requirements 5.1, 5.5, 5.2**
  - [x] 6.3 Add `previewCorridorIncident(corridorId, incidentType)` to `IncidentService`, a `GET /api/v1/incidents/corridors/{corridorId}/preview` endpoint in `IncidentController`, `presets` in the list response, and affected-edge/route/speed-scale echo fields in the trigger response
    - Preview uses the same route/edge resolution as triggering without persisting; preview endpoint stays an authenticated read under existing security rules; trigger response keeps `ok` and `incident` and adds `affectedRouteIds`, `affectedEdgeIds`, `speedScale`
    - _Requirements: 5.1, 5.2_
  - [x] 6.4 Render the pre-trigger preview panel, severity color coding, optimistic resolve updates, and trigger gating in `src/pages/IncidentsPage.tsx`
    - Preview panel shows affected route chips, affected SUMO edge count, and resulting speed-scale percentage from the preview endpoint; while preview data is missing or failed show the unavailable message and disable the Trigger control; severity badges use the shared color table; Resolve updates the row to RESOLVED on success, reloads the list, and pushes an info notification; consume backend `presets` with the built-in list as fallback
    - _Requirements: 5.1, 5.4, 5.5, 5.6_
  - [x] 6.5 Render the active-incident zone overlay on the Live map
    - Add an `incidentZones` prop to the Live map path (`LiveNetworkPage`/`CasablancaMap`) rendering amber/red route-path overlays while incidents are ACTIVE; derive the prop from `GET /api/v1/incidents` via a small hook polled alongside snapshot refresh
    - _Requirements: 5.3_
  - [x] 6.6 Write example tests for incident UI behaviors and controller response shape
    - Component examples: overlay present iff an ACTIVE incident exists, resolve transitions the row without manual refresh, preview failure disables trigger with the message; JUnit example: trigger response includes the incident plus the three effect keys
    - _Requirements: 5.2, 5.3, 5.4, 5.6_

- [x] 7. SUMO scenario visual feedback
  - [x] 7.1 Create `src/shared/scenarioEffects.ts` with `ScenarioEffect`, `SCENARIO_EFFECTS` (NORMAL_FLOW → null), and `affectedRouteIds(effect, allRouteIds)`
    - Entries: DOWNTOWN_GRIDLOCK, RAIN_SLOWDOWN, HUB_EVENT_SURGE, CORRIDOR_INCIDENT with label, bounded speed reduction and headway impact percentages, and affected route prefixes
    - _Requirements: 7.1, 7.2_
  - [x] 7.2 Write property tests for the scenario effects table
    - Assert totality over the scenario union, `NORMAL_FLOW` yields no indicator, bounded percentages, and affected-route resolution is a subset of available route IDs / all routes when prefixes are empty
    - **Property 8: Scenario effects form a bounded total table**
    - **Validates: Requirements 7.1, 7.2, 7.3**
  - [x] 7.3 Render the scenario-active chip and detail strip on the Live page and emit a scenario-change notification
    - Amber chip with scenario label expandable to affected route chips, `-{speedReductionPct}% edge speed`, `+{headwayImpactPct}% predicted headway`; chip and strip removed when the scenario returns to NORMAL_FLOW; scenario changes from any control surface push a notification describing the new scenario and its headway impact
    - _Requirements: 7.1, 7.2, 7.3, 7.4_

- [x] 8. Planning page contract and workflow fixes
  - [x] 8.1 Implement the optimize payload remap and suggestion response mapping in `PlanningController`
    - Remap camelCase planning keys to the ML snake_case keys (`one_way_cycle_time_min`, `current_headway_min`, `current_layover_min`, `available_fleet_count`, `current_fleet_count`, `demand_multiplier`) with pass-through for already-snake_case/unknown keys; return `{ solver, suggestedHeadwayMin, suggestedLayoverMin, suggestedFleetCount }` mapped from the ML `suggested_*` fields; keep the audit entry unchanged
    - _Requirements: 8.1, 8.2_
  - [x] 8.2 Write property/JUnit tests for the remap and response mapping
    - fast-check or JUnit-generated payloads: remap produces exact snake_case keys with unchanged values, is idempotent, passes unknown keys through; suggestion mapping exposes the four camelCase fields with equal values
    - **Property 9: Optimize payload remap is an idempotent value-preserving translation**
    - **Validates: Requirements 8.1, 8.2**
  - [x] 8.3 Add server-side duplicate-bus validation to the blocks update path (`PUT /api/v1/planning/plans/{planId}/blocks`)
    - Reject with HTTP 400 and an error body naming the duplicated bus ID when any bus ID appears on multiple blocks
    - _Requirements: 8.5_
  - [x] 8.4 Create `src/shared/blockAssignment.ts` with the pure `findDuplicateBusIds(assignments)` validator
    - Returns the sorted set of bus IDs whose multiplicity exceeds one
    - _Requirements: 8.4_
  - [x] 8.5 Write property tests for duplicate detection (frontend predicate and the server rule equivalence)
    - Invalid iff some bus ID occurs on two or more blocks; returned set equals the over-multiplicity set
    - **Property 10: Duplicate bus detection agrees with multiset multiplicity**
    - **Validates: Requirements 8.4, 8.5**
  - [x] 8.6 Wire the duplicate-assignment guard, the Start Planning empty state, and stack-based notices into `src/pages/PlanningPage.tsx`
    - Before blocks submission run `findDuplicateBusIds` and block with an inline message naming duplicates; when the route detail has no plans render the `Start Planning` card whose button triggers the existing draft-creation flow; remove the page-local `notice` state and route all success/error feedback through `pushNotice` as `operational` category
    - _Requirements: 8.3, 8.4, 11.3_

- [x] 9. Network Health Dashboard (/dashboard)
  - [x] 9.1 Create `src/shared/networkHealth.ts` with `NetworkHealthSummary` and the pure `deriveNetworkHealth(input)` derivation
    - Inputs: snapshot, incident list, SUMO status payload, telemetry status payload; rules per design §9 for active buses, bunched pair sum, distinct incident routes, health flags (null when a payload is absent), last telemetry timestamp
    - _Requirements: 9.2, 9.3, 9.4, 9.5_
  - [x] 9.2 Write property tests for the health derivation
    - fast-check generated snapshots/incidents/status payloads asserting each derived field equals its reference computation and independence from unrelated inputs
    - **Property 11: Network health derivation matches reference computations**
    - **Validates: Requirements 9.2, 9.3, 9.4, 9.5**
  - [x] 9.3 Create `src/pages/NetworkHealthDashboardPage.tsx` with KPI stat cards grouped as Network, SUMO, and Data
    - White `rounded-xl` cards on `bg-slate-50 p-6` with `max-w-6xl` wrapper, `tabular-nums` values, green/red/slate health coloring with "Unknown" for null flags; poll `/api/v1/incidents`, `/api/v1/telemetry/status`, `/api/v1/sumo/status` every 5 seconds; snapshot figures come from `useTransit()` so WS/poll updates refresh without reload
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_
  - [x] 9.4 Register the `/dashboard` route inside the authenticated AppShell subtree and add Dashboard entries to both navigation lists
    - Add the route in `src/App.tsx` under RequireAuth/AppShell; extend `TOP_HEADER_ROUTES` and `MOBILE_HEADER_ROUTES` in `AppShell.tsx` with `{ to: '/dashboard', label: 'Dashboard' }`
    - _Requirements: 9.1, 9.7_

- [x] 10. Checkpoint - Ensure all tests pass, ask the user if questions arise.
  - Ensure all tests pass, ask the user if questions arise.

- [x] 11. Design-system consistency pass
  - [x] 11.1 Restyle `LoginPage` (and `RegisterPage` for parity) to the operational tokens: `bg-slate-50` root, white `rounded-xl border-slate-200 shadow-sm p-6 max-w-sm` card, gradient classes removed
    - _Requirements: 11.1_
  - [x] 11.2 Normalize operator page-container padding to the shared `p-6` root plus `mx-auto max-w-6xl space-y-5` wrapper across Live, Fleet, Incidents, Planning, Analytics, Time-Space, ML, Studio, Admin, Dashboard, and History surfaces; remove `p-4` page-container usage
    - _Requirements: 11.2_
  - [x] 11.3 Add consistency smoke tests
    - Route smoke asserting `/dashboard` renders under RequireAuth/AppShell; navigation constants include Dashboard in both lists; LoginPage render asserts slate-50 root, white rounded-xl card, and no gradient class; dependency guard asserting `package.json` dependency keys equal the pre-feature baseline
    - _Requirements: 9.1, 9.7, 11.1, 11.4_

- [x] 12. Final checkpoint - Ensure all tests pass, ask the user if questions arise.
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional test tasks and can be skipped for a faster pass; core behavior tasks (1.1–11.2) must be implemented.
- Property sub-tasks reference the numbered Correctness Properties in `design.md` and pin requirements traceability; each property test runs ≥100 fast-check examples with the tag `Feature: ui-ux-hardening, Property N: <text>`.
- Frontend tests use the existing vitest + fast-check stack (`src/shared/*.test.ts` pattern); backend tests extend the existing JUnit suite under `backend-spring/src/test`; no new dependencies may be added (`package.json`, `pom.xml`).
- Implementation order follows waves: pure modules and property tests first, then context/hook wiring, then page wiring, backend changes interleaved with their tests, and the style pass last.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "3.1", "4.1", "5.1", "6.1", "7.1", "8.4", "9.1"] },
    { "id": 1, "tasks": ["1.2", "3.2", "4.2", "5.2", "6.2", "7.2", "8.2", "8.5", "9.2", "2.1", "5.4", "8.1", "8.3", "6.3"] },
    { "id": 2, "tasks": ["1.3", "4.3", "2.2", "5.5", "4.4", "4.5"] },
    { "id": 3, "tasks": ["1.4", "1.5", "1.6", "3.3", "4.6", "5.3", "6.4", "7.3", "8.6", "9.3"] },
    { "id": 4, "tasks": ["6.5", "6.6", "9.4"] },
    { "id": 5, "tasks": ["10"] },
    { "id": 6, "tasks": ["11.1", "11.2"] },
    { "id": 7, "tasks": ["11.3"] },
    { "id": 8, "tasks": ["12"] }
  ]
}
```
