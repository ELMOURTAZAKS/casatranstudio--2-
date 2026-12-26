# Requirements Document

## Introduction

Casatran Studio is the operator console for the Casablanca ALSA/Casabus network: a Spring Boot 3.2 Orchestrator (:8080) with REST `/api/v1/*`, Firebase JWT auth and RBAC (ADMIN/PLANNER/DISPATCHER); a FastAPI ML Service (:8000) with XGBoost ETA and CP-SAT optimizers; a Node.js Simulator Worker (:3001) driving Eclipse SUMO 1.29 over TraCI (86 vehicles, 20 lines); and a React 19 frontend (:3000) with nine operator pages.

This feature, **ui-ux-hardening**, fixes confirmed session, transport, and operator-facing defects and closes UX gaps: quoted button labels, white-screen error states after backend hiccups, WebSocket partial-write failures, missing SUMO source-mode visibility, Fleet/Incidents/Planning page gaps, a single-slot notice banner, missing scenario feedback, and two missing operator screens (Network Health Dashboard, Alert History). All UI work must reuse the existing design system: white cards on a slate-50 background, blue-600 primary actions, `text-xs` sizing, `rounded-xl`/`rounded-lg` borders, DM Sans typography, Tailwind CSS classes, and lucide-react icons. No new frontend libraries may be added.

## Glossary

- **Studio_Frontend**: The React 19 + Vite application served at :3000, rooted at `src/` (pages in `src/pages`, shared components in `src/components`, contexts in `src/context`, shared types in `src/shared/types.ts`).
- **Orchestrator**: The Spring Boot 3.2 service at :8080 exposing `/api/v1/*`, Firebase JWT authentication, RBAC, and the `/ws` WebSocket broadcast.
- **ML_Service**: The FastAPI service at :8000 hosting `/optimize/planning` and holding optimizers (snake_case request/response fields).
- **Simulator_Worker**: The Node.js TypeScript service at :3001 hosting the BusNetworkSimulator and the SUMO TraCI bridge.
- **Snapshot**: The `SimulationSnapshot` payload (`src/shared/types.ts`) broadcast over `/ws` and served at `GET /api/v1/simulation/snapshot`, containing `config`, `kpis`, `routes`, `buses`, `traciStatus`, `corridorKpis`.
- **Source_Mode**: `snapshot.config.sourceMode`, either `EXTERNAL_TRACI` (real SUMO data) or `INTERNAL_PHYSICS` (fallback simulator).
- **Traci_Status**: `snapshot.traciStatus`, whose `connected` flag reports whether the Simulator Worker is attached to a live SUMO instance.
- **AuthContext**: `src/context/AuthContext.tsx`, which owns `firebaseUser`, `profile`, `permissions`, and profile loading via `GET /api/v1/auth/me`.
- **Session_State**: The AuthContext-level classification of the operator session: `unauthenticated` (Firebase user absent), `authenticated` (Firebase user and profile present), or `backend_error` (Firebase user present, profile load failed).
- **AppShell**: `src/components/layout/AppShell.tsx`, the persistent header/sidebar/banner chrome wrapping every operator page.
- **Fleet_Page**: `src/pages/FleetPage.tsx`, the fleet commission/assignment/history console backed by `/api/v1/fleet/*` and `/api/v1/depots`.
- **Incidents_Page**: `src/pages/IncidentsPage.tsx`, the corridor disruption console backed by `/api/v1/incidents`.
- **Planning_Page**: `src/pages/PlanningPage.tsx`, the schedule planning console backed by `/api/v1/planning/*`.
- **Live_Page**: `src/pages/LiveNetworkPage.tsx` plus `src/components/CasablancaMap.tsx`, the real-time network map.
- **Notice**: A single transient banner currently held in `useTransitStream` state (`pushNotice`/`dismissNotice`), to be replaced by a stacked notification model.
- **Notification_Item**: One entry in the new notification stack: `{ id, level (info|warning|error|critical), category (system|operational), message, createdAt }`.
- **Alert_History**: The session-scoped, timestamped log of every Notification_Item shown, surfaced in the Alert History panel.
- **Traffic_Scenario**: `snapshot.config.trafficScenario`, one of NORMAL_FLOW, DOWNTOWN_GRIDLOCK, RAIN_SLOWDOWN, HUB_EVENT_SURGE, CORRIDOR_INCIDENT.
- **Corridor_Preset**: A named Casablanca arterial corridor (id, name, default severity, affected route prefixes) used by incident triggering.
- **Block_Assignment**: The mapping from a validated plan's vehicle blocks to physical bus IDs submitted via `PUT /api/v1/planning/plans/{planId}/blocks`.

## Requirements

### Requirement 1: Authenticated session resilience and error surfacing

**User Story:** As a signed-in operator, I want the console to keep my session alive and explain failures when the backend is briefly unreachable, so that a transient Orchestrator hiccup never strands me on a confusing screen.

#### Acceptance Criteria

1. THE AppShell SHALL render the header sign-in button with the label `Sign In` and the connecting-state card button with the label `Sign in with Google`, each without any surrounding quote characters in the rendered output.
2. WHEN the Session_State is `backend_error`, THE AppShell SHALL render an error-state card stating that the session is active but the backend cannot be reached, with a Retry control that invokes `refreshProfile()`.
3. WHEN a profile load of `GET /api/v1/auth/me` fails with a network error or an HTTP 5xx response while the Firebase user is present, THE AuthContext SHALL set Session_State to `backend_error` and SHALL retain the Firebase user object.
4. WHEN `GET /api/v1/auth/me` returns HTTP 401 or 403 while the Firebase user is present, THE AuthContext SHALL set Session_State to `backend_error` with a message stating that the session could not be verified against the backend, and SHALL retain the Firebase user object.
5. WHEN the Firebase user is null, THE AuthContext SHALL set Session_State to `unauthenticated` with `profile` null and guest permissions.
6. WHEN the profile load succeeds, THE AuthContext SHALL set Session_State to `authenticated` with the returned profile and permissions.
7. THE RequireAuth route guard SHALL gate operator routes on the presence of the Firebase user only, so that a `backend_error` session does not redirect the operator to `/login`.

### Requirement 2: WebSocket broadcast integrity

**User Story:** As an operator watching the live map, I want snapshot broadcasts to arrive on every connected dashboard without transport errors, so that no client silently stops receiving frames.

#### Acceptance Criteria

1. WHEN two or more MQTT-driven snapshot frames cause concurrent calls to `broadcastSnapshot`, THE Orchestrator WebSocket handler SHALL serialize text-message sends per WebSocket session so that no send is issued to a session that is already mid-write (no `TEXT_PARTIAL_WRITING` state).
2. IF a per-session send throws an IOException or an IllegalStateException, THEN the Orchestrator WebSocket handler SHALL remove that session from the active session registry and continue broadcasting the frame to every remaining open session.
3. WHEN a new WebSocket connection is established, THE Orchestrator WebSocket handler SHALL deliver the latest cached snapshot envelope before any subsequent broadcast, using the same per-session serialization as criterion 2.1.
4. THE Orchestrator WebSocket handler SHALL expose the count of open sessions and the latest raw snapshot JSON unchanged for the existing HTTP polling endpoints and `/api/v1/sumo/status` enrichment.

### Requirement 3: SUMO source-mode indicator in the app header

**User Story:** As an operator, I want a header badge that tells me whether live data comes from real SUMO or the internal physics fallback, so that I never misread simulated-fallback data as street reality.

#### Acceptance Criteria

1. WHEN `snapshot.traciStatus.connected` is true, THE AppShell SHALL render a `SUMO` badge with green styling adjacent to the Auto-Equalize control in the header action zone.
2. WHILE `snapshot.traciStatus.connected` is false or `snapshot.config.sourceMode` is `INTERNAL_PHYSICS`, THE AppShell SHALL render a `SIM` badge with slate styling in the same header position.
3. WHEN the badge is activated by the operator, THE Studio_Frontend SHALL navigate to the GTFS & SUMO Studio page (`/studio`), which remains the detailed source-mode console.

### Requirement 4: Fleet page live enrichment and depot data

**User Story:** As a fleet dispatcher, I want the fleet table to combine PostgreSQL fleet records with live snapshot telemetry and reliable depot data, so that commissioning, assignment, and history views reflect one coherent fleet.

#### Acceptance Criteria

1. WHEN the fleet buses response and the current Snapshot are both loaded, THE Fleet_Page SHALL merge for every fleet row the live fields `liveSpeedKmh`, `liveLoad`, `liveBunchingStatus`, and `liveNextStopName` from the Snapshot bus carrying the same bus ID.
2. WHEN a fleet row has no matching bus in the Snapshot, THE Fleet_Page SHALL render that row with null live fields and an offline visual treatment rather than dropping or duplicating the row.
3. WHEN the operator commissions a new bus successfully, THE Fleet_Page SHALL insert the returned bus row into the table immediately and SHALL mark the row as pending live sync until a Snapshot containing that bus ID arrives.
4. WHEN fleet history is requested for a bus that has no persisted history segments, THE Fleet_Page SHALL render an empty-state message stating that no history exists yet for that bus, with the current Snapshot-derived status shown as context.
5. WHEN the depots endpoint returns an empty array or a failed response, THE Fleet_Page SHALL render an explicit empty/unavailable depot state with the underlying reason instead of silently leaving dropdowns blank.
6. WHEN the Orchestrator starts and the depots table is empty, THE Orchestrator SHALL seed the depots table with the Casablanca depot master data derived from the Simulator Worker/SUMO network configuration before serving fleet requests.
7. THE Fleet_Page bus assignment route selector SHALL populate options from the Snapshot routes and SHALL update assignment state directly from the change event without delegating through the API URL helper.

### Requirement 5: Incident dispatch feedback and visual coverage

**User Story:** As a dispatcher injecting corridor disruptions, I want pre-trigger previews, affected-zone visuals, and reliable list updates, so that I always know what an incident will do and what is currently active.

#### Acceptance Criteria

1. WHEN the operator selects a corridor and disruption type on the Incidents_Page, THE Incidents_Page SHALL display, before triggering, the affected route IDs and the count of SUMO edges that the incident will throttle, plus the resulting edge speed scale.
2. WHEN `POST /api/v1/incidents` succeeds, THE Orchestrator SHALL include in the response body the created incident plus `affectedRouteIds`, `affectedEdgeIds`, and `speedScale` so the frontend can render the affected zone.
3. WHEN an incident is ACTIVE, THE Live_Page SHALL render a visual incident-zone overlay marking the affected corridor on the map.
4. WHEN the operator resolves an incident successfully, THE Incidents_Page SHALL update the incident list without requiring a manual refresh and SHALL confirm restoration with a notification.
5. WHEN rendering an incident row, THE Incidents_Page SHALL apply severity color coding where MODERATE renders amber, HIGH renders orange, and CRITICAL renders red.
6. WHEN the corridor preview data cannot be loaded, THE Incidents_Page SHALL render the preview panel with an explicit unavailable message while keeping the trigger control disabled until preview data arrives.

### Requirement 6: Notification stack and alert categories

**User Story:** As an operator, I want stacked, categorized, individually dismissible notifications with alert history, so that simultaneous events are never lost or silently overwritten.

#### Acceptance Criteria

1. WHEN a notification is pushed, THE Studio_Frontend notification stack SHALL append the Notification_Item to the visible stack and cap the visible stack at five items, evicting the oldest visible item when the cap is exceeded.
2. WHEN a notification of level info or warning is pushed, THE Studio_Frontend SHALL auto-dismiss that item eight seconds after it was created unless the operator dismisses it earlier.
3. WHILE a notification of level error or critical is visible, THE Studio_Frontend SHALL keep the item visible until the operator dismisses it explicitly.
4. THE Studio_Frontend SHALL render each visible notification with an individual dismiss control.
5. WHEN a notification is pushed, THE Studio_Frontend SHALL append the same Notification_Item with its creation timestamp to the Alert_History.
6. WHEN a notification of level critical is pushed, THE Studio_Frontend SHALL play one short audible cue using the browser Web Audio API and SHALL invoke device vibration via `navigator.vibrate` where the browser supports it.
7. WHEN an operational alert (bunching detected, hold applied or released) occurs, THE Studio_Frontend SHALL categorize the resulting notification as `operational`, and WHEN a system alert (SUMO connection change, backend or command failure) occurs, THE Studio_Frontend SHALL categorize the resulting notification as `system`, with the category rendered on the notification item.

### Requirement 7: Traffic scenario feedback on the live console

**User Story:** As an operator, I want the live console to explain what the active traffic scenario changes, so that I can anticipate headway degradation instead of discovering it in the KPIs later.

#### Acceptance Criteria

1. WHILE `snapshot.config.trafficScenario` is not `NORMAL_FLOW`, THE Live_Page SHALL render a scenario-active indicator chip showing the scenario's display label.
2. WHILE a non-normal Traffic_Scenario is active, THE Live_Page SHALL display the affected route IDs, the scenario's edge speed reduction percentage, and the predicted headway increase percentage for the scenario.
3. WHEN the Traffic_Scenario returns to `NORMAL_FLOW`, THE Live_Page SHALL remove the scenario indicator and its detail panel.
4. WHEN the operator changes the Traffic_Scenario through any control surface, THE Studio_Frontend SHALL emit a notification describing the new scenario and its expected headway impact.

### Requirement 8: Planning page contract and workflow completeness

**User Story:** As a service planner, I want the optimize suggestion, plan lifecycle entry point, and block assignment to work end-to-end, so that the CP-SAT planning loop is usable without manual payload workarounds.

#### Acceptance Criteria

1. WHEN `POST /api/v1/planning/routes/{routeId}/optimize` receives camelCase fields (`oneWayCycleTimeMin`, `currentHeadwayMin`, `currentLayoverMin`, `availableFleetCount`, `currentFleetCount`, `demandMultiplier`), THE Orchestrator SHALL remap them to the snake_case fields required by the ML_Service (`one_way_cycle_time_min`, `current_headway_min`, `current_layover_min`, `available_fleet_count`, `current_fleet_count`, `demand_multiplier`) before proxying, and SHALL accept payloads that already use snake_case keys unchanged.
2. WHEN the ML_Service optimization response arrives, THE Orchestrator SHALL return to the Studio_Frontend a response containing `solver`, `suggestedHeadwayMin`, `suggestedLayoverMin`, and `suggestedFleetCount`, mapped from the ML_Service snake_case response fields.
3. WHEN the selected route has no plans, THE Planning_Page SHALL render a `Start Planning` prompt with a control that creates the first draft instead of the current `No detail loaded` placeholder.
4. WHEN the operator submits a Block_Assignment in which any bus ID appears on more than one block, THE Planning_Page SHALL reject the submission locally with a validation message naming the duplicated bus before any request is sent.
5. IF the Orchestrator receives a Block_Assignment via `PUT /api/v1/planning/plans/{planId}/blocks` containing any bus ID on more than one block, THEN the Orchestrator SHALL reject the request with HTTP 400 and an error body identifying the duplicated bus ID.

### Requirement 9: Network Health Dashboard

**User Story:** As a duty supervisor, I want a single command-center screen aggregating network and platform health, so that I can assess the state of the operation in one glance.

#### Acceptance Criteria

1. THE Studio_Frontend SHALL register a `/dashboard` route rendering the Network Health Dashboard inside AppShell for authenticated operators.
2. THE Network Health Dashboard SHALL display the total active bus count derived from the current Snapshot and the bunched-pairs count derived from Snapshot corridor KPIs.
3. THE Network Health Dashboard SHALL display the count of routes carrying at least one ACTIVE incident, derived from `GET /api/v1/incidents`.
4. THE Network Health Dashboard SHALL display the SUMO connection status derived from `snapshot.traciStatus.connected` and the Simulator Worker health derived from `GET /api/v1/sumo/status`.
5. THE Network Health Dashboard SHALL display PostgreSQL and MongoDB health derived from `GET /api/v1/telemetry/status`, including the last telemetry timestamp reported by that endpoint.
6. WHEN the Snapshot updates over WebSocket or polling, THE Network Health Dashboard SHALL refresh its bus, bunching, incident, and SUMO figures without a full page reload.
7. THE AppShell navigation SHALL expose a Dashboard entry reachable from both the desktop header navigation and the mobile tab bar.

### Requirement 10: Alert history panel

**User Story:** As an operator, I want to review every alert raised during my session with timestamps, so that I can reconstruct the sequence of events after an incident.

#### Acceptance Criteria

1. THE Studio_Frontend SHALL render an Alert History panel listing every Notification_Item pushed during the current session, newest first, with creation timestamps, level, category, and message.
2. WHEN the operator opens the Alert History panel, THE Studio_Frontend SHALL display it without navigating away from the current page.
3. THE Studio_Frontend SHALL provide a control that clears the Alert_History for the current session.
4. WHEN no notifications have been pushed in the session, THE Alert History panel SHALL render an empty state stating that no alerts have been raised.

### Requirement 11: Design-system consistency

**User Story:** As an operator, I want every page to follow the same visual language, so that the console reads as one product instead of a collection of styles.

#### Acceptance Criteria

1. THE LoginPage SHALL render on the slate-50 background with a white `rounded-xl` card consistent with the operator dashboard, replacing the current slate gradient background.
2. THE Fleet_Page, Incidents_Page, Planning_Page, Live_Page, and the new dashboard and history surfaces SHALL use a single consistent page-container padding convention (`p-6` with a `max-w` content wrapper) so that no operator page mixes `p-4` and `p-6` container padding.
3. THE Planning_Page SHALL route all success and error feedback through the Studio_Frontend notification stack instead of the page-local notice banner state.
4. THE Studio_Frontend SHALL implement all new UI with the existing design tokens: white cards on slate-50, blue-600 primary, `text-xs` base sizing, `rounded-xl`/`rounded-lg` borders, DM Sans, and lucide-react icons, adding no new frontend dependencies.
