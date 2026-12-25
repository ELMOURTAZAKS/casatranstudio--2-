# Requirements Document

## Introduction

Casatran Studio is a PFA (end-of-studies) project for Casablanca bus operations. Its goal is a transit digital twin that predicts, for every bus, the arrival time at its next stop and the remaining time to the line terminal; detects bus bunching per line and direction (INBOUND vs OUTBOUND); recommends stop-anchored holding times that gradually recover headway regularity; and suggests schedule plan improvements derived from historical data, so operators and planners always see how the service plan is performing.

The repository already contains a React frontend, a Node/Express preview backend (`server.ts`), a Spring Boot orchestrator, a FastAPI XGBoost + OR-Tools CP-SAT service, a simulator worker, Mosquitto MQTT, PostgreSQL, and MongoDB. The current defect is architectural: the two backends implement unequal subsets of the API, authentication exists only in the Node backend, and legacy endpoint aliases make the contract ambiguous. This specification pins the target architecture: the Spring Boot Orchestrator is the canonical backend, one versioned `/api/v1` contract is enforced, and the ML/optimization capabilities required by the PFA scope are first-class, direction-aware features.

## Glossary

- **Platform**: The complete Casatran Studio system, comprising the Operator Console, Orchestrator, ML Service, Simulator Worker, Telemetry Bus, Relational Store, and Telemetry Store.
- **Operator Console**: The React 19 frontend served to browsers; it renders live network state, planning, fleet, incidents, analytics, time-space, ML, studio, and admin pages.
- **Orchestrator**: The Spring Boot 3.2 backend service that owns the canonical `/api/v1` REST contract, WebSocket fan-out, authentication, RBAC, and persistence mediation.
- **ML Service**: The stateless FastAPI service hosting XGBoost models and OR-Tools CP-SAT solvers for ETA prediction, bunching detection, holding optimization, and planning optimization.
- **Simulator Worker**: The headless Node worker that advances bidirectional bus physics (with optional SUMO TraCI attachment), publishes telemetry, and executes commands.
- **Telemetry Bus**: The Mosquitto MQTT broker carrying telemetry topics (`transit/telemetry/#`) and command topics (`transit/commands/control`).
- **Relational Store**: The PostgreSQL database holding routes, directions, stops, buses, dispatch plans, vehicle blocks, incidents, users, simulation runs, and holding events.
- **Telemetry Store**: The MongoDB database holding bus telemetry frames, stop passage events, ML prediction audits, and operator action logs.
- **Preview Runtime**: Development mode where `server.ts` hosts the Operator Console and mocks or proxies API behavior without Docker.
- **Full Stack Runtime**: The Docker Compose topology where Nginx serves the Operator Console and routes `/api`, `/ws`, and simulator traffic to the Orchestrator and Simulator Worker.
- **Direction**: The travel direction of a line: `INBOUND` or `OUTBOUND`.
- **Corridor**: One line traveled in one direction; the unit for bunching detection and holding optimization, identified by `(routeId, direction)`.
- **Bunching**: The state where two buses on the same corridor converge to a headway or physical spacing below configured thresholds.
- **Holding**: A dwell extension applied to a bus at a scheduled stop to restore headway regularity.
- **Segment ETA**: The predicted travel time from a bus's current position to its next scheduled stop, computed as kinematic base time plus a non-negative ML-predicted residual.
- **Terminal ETA**: The predicted remaining time from a bus's current position to the last stop of its corridor, aggregating Segment ETAs and scheduled dwells over remaining stops.
- **Dispatch Plan**: A versioned schedule definition (headway, layover, service hours, fleet) for a route, evolved through Draft, Validate, Blocks, Publish phases.
- **RBAC Roles**: The three operator personas enforced by the Platform: `ADMIN`, `PLANNER`, `DISPATCHER`.
- **Engine Provenance**: The honest identification of which engine produced a prediction or optimization result (for example `FASTAPI_XGBOOST` vs `XGBOOST_JSON_TREES`, or `OR_TOOLS_CP_SAT` vs `HEURISTIC_FALLBACK`).

## Requirements

### Requirement 1: Canonical Versioned REST Contract

**User Story:** As a frontend developer, I want a single canonical `/api/v1` REST contract owned by the Orchestrator, so that the Operator Console works identically in the Preview Runtime and the Full Stack Runtime without endpoint guessing or legacy aliases.

#### Acceptance Criteria

- 1.1. THE Orchestrator SHALL expose every Platform REST capability exclusively under the `/api/v1` path prefix.
- 1.2. THE Orchestrator SHALL NOT expose legacy unversioned `/api/*` aliases for any operation that has a `/api/v1` equivalent.
- 1.3. THE Operator Console SHALL call only `/api/v1` endpoints for all Platform data and commands.
- 1.4. WHEN the Operator Console requests any endpoint listed in the canonical contract while the Orchestrator owns the contract, THEN THE Orchestrator SHALL return a response whose status code and JSON shape match that contract, regardless of which runtime is active.
- 1.5. IF the Operator Console requests an endpoint absent from the canonical contract, THEN THE Orchestrator SHALL respond with HTTP 404 and a JSON error body naming the unsupported path.

### Requirement 2: Authentication and RBAC Parity

**User Story:** As a platform administrator, I want the Orchestrator to enforce the same Firebase authentication and ADMIN/PLANNER/DISPATCHER role checks that the Preview Runtime enforces, so that promoting the Orchestrator to the canonical backend never widens access.

#### Acceptance Criteria

- 2.1. THE Orchestrator SHALL verify Firebase ID tokens on every mutating `/api/v1` endpoint before executing any business logic.
- 2.2. THE Orchestrator SHALL map verified tokens to the persisted user record and its RBAC role before authorizing the request.
- 2.7. THE Orchestrator SHALL reach the same authorization decision as the Preview Runtime for every `/api/v1` request, regardless of the request's authentication state and regardless of whether a role check applies to the requested operation.
- 2.3. IF a mutating `/api/v1` request lacks a valid bearer token, THEN THE Orchestrator SHALL reject it with HTTP 401 without side effects, including when the requested operation would not otherwise trigger a role check.
- 2.4. IF a verified user's role is not permitted for the requested operation, THEN THE Orchestrator SHALL reject the request with HTTP 403 and record the denial in the Telemetry Store.
- 2.5. WHEN the Orchestrator authorizes a mutating operator action, THEN THE Orchestrator SHALL write an operator action log entry to the Telemetry Store.
- 2.6. THE Orchestrator SHALL expose `GET /api/v1/auth/me` and the admin user management endpoints (`GET /api/v1/admin/users`, role update) with RBAC enforcement equivalent to the Preview Runtime.

### Requirement 3: Next-Stop ETA Prediction

**User Story:** As a dispatcher, I want a live predicted arrival time at each bus's next stop, so that I can anticipate service irregularities before they become passenger-visible delays.

#### Acceptance Criteria

- 3.1. WHEN telemetry for a bus is processed, THEN THE ML Service SHALL return a Segment ETA for that bus computed as kinematic base travel time plus a non-negative ML-predicted residual.
- 3.2. THE Orchestrator SHALL expose a batch next-stop ETA endpoint under `/api/v1` that returns per-bus Segment ETA values together with Engine Provenance.
- 3.3. WHEN ML models are unavailable at request time, THEN THE Platform SHALL serve ETAs from the documented fallback engine and label the response with the fallback's Engine Provenance.
- 3.4. THE ML Service SHALL record predicted versus actual Segment ETA outcomes as ML prediction audit entries in the Telemetry Store for drift tracking.

### Requirement 4: Direction-Aware Terminal Arrival Estimation

**User Story:** As a dispatcher, I want the predicted remaining time until each bus reaches the terminal of its corridor, so that I can judge end-to-line recovery without summing stop ETAs manually.

#### Acceptance Criteria

- 4.1. THE ML Service SHALL compute a Terminal ETA per bus by aggregating Segment ETAs and scheduled dwell times over every remaining stop of the bus's corridor.
- 4.2. THE Terminal ETA computation SHALL respect the bus's Direction so that INBOUND and OUTBOUND trips aggregate the correct ordered stop sequence of their corridor.
- 4.3. THE Orchestrator SHALL expose the Terminal ETA per bus through the canonical `/api/v1` contract alongside Segment ETA.
- 4.4. WHEN a bus is at or past the last stop of its corridor, THEN THE Platform SHALL report a Terminal ETA of zero for that bus.

### Requirement 5: Direction-Aware Bunching Detection

**User Story:** As a dispatcher, I want the Platform to detect bus bunching per line and direction, so that corrective action targets the correct corridor and never compares buses traveling opposite ways.

#### Acceptance Criteria

- 5.1. THE Platform SHALL evaluate bunching strictly within a corridor identified by `(routeId, direction)` and SHALL NOT compare buses across different corridors.
- 5.2. WHEN two consecutive buses on a corridor have a headway ratio or physical spacing below configured thresholds, THEN THE Platform SHALL flag the trailing bus as bunched with a severity level.
- 5.3. THE Platform SHALL expose live bunching state per corridor, including bunched pair identifiers, spacing, headway deviation, and severity, through the canonical `/api/v1` contract and the live WebSocket stream.
- 5.4. THE Platform SHALL persist per-corridor bunching counts and headway regularity indicators into the Relational Store on each throttled telemetry persistence interval.

### Requirement 6: Stop-Anchored Holding Optimization with Gradual Recovery

**User Story:** As a dispatcher, I want recommended holding times anchored at upcoming stops that gradually recover headway regularity across a bunched convoy, so that corrective holds space buses apart instead of shifting the whole convoy backward.

#### Acceptance Criteria

- 6.1. WHEN holding optimization is requested for a corridor, THEN THE ML Service SHALL return one holding decision per bus identifying the target stop identifier, recommended hold seconds, and expected post-hold headway.
- 6.2. THE holding optimization SHALL pin the corridor leader's recommended hold at zero seconds.
- 6.3. THE holding optimization SHALL produce departure spacings that never violate the configured minimum headway between consecutive buses on the corridor.
- 6.4. WHEN holding decisions are applied, THEN THE Orchestrator SHALL dispatch each hold command anchored to the decision's target stop and SHALL persist the applied holding event in the Relational Store.
- 6.5. THE Platform SHALL expose a preview mode that returns holding decisions without dispatching commands, distinct from an apply mode that dispatches and persists them.

### Requirement 7: Operator Plan-Progress Visibility

**User Story:** As an operator, I want a live view of how the active plan is performing per corridor, so that I can see regularity, bunching incidents, holding effectiveness, and prediction quality without leaving the console.

#### Acceptance Criteria

- 7.1. WHEN telemetry snapshots arrive, THEN THE Orchestrator SHALL broadcast live corridor KPIs (headway regularity, bunched pair count, holding activity, Segment and Terminal ETA availability) over the dashboard WebSocket.
- 7.2. WHEN a plan is active, THEN THE Operator Console SHALL display headway regularity, bunching, holding effectiveness, and prediction quality indicators simultaneously for each corridor as soon as the plan becomes active.
- 7.3. THE Orchestrator SHALL expose recent holding events, simulation runs, and ML audit summaries through canonical `/api/v1` history endpoints with role-appropriate read access.
- 7.4. THE Operator Console SHALL render time-space trajectory views that mark detected bunched pairs and applied holds for a selected corridor.

### Requirement 8: History-Based Planning Optimization Suggestions

**User Story:** As a transit planner, I want schedule suggestions derived from historical corridor performance, so that published plans reflect observed delay and regularity rather than assumptions.

#### Acceptance Criteria

- 8.1. WHEN planning optimization is requested for a route, THEN THE ML Service SHALL combine request parameters with historical corridor statistics read from the Telemetry Store when available.
- 8.2. THE planning optimization SHALL return a feasible suggestion containing headway, layover recovery, fleet requirement, block count, and a human-readable rationale.
- 8.3. THE planning optimization SHALL enforce round-trip feasibility so that fleet multiplied by headway covers twice the one-way cycle plus layover.
- 8.4. WHEN historical statistics are unavailable, THEN THE Platform SHALL return a suggestion computed from request parameters only and SHALL label the result with the degraded data source.
- 8.5. THE Orchestrator SHALL expose plan draft, validation, block assignment, and publish operations under `/api/v1` with PLANNER and ADMIN role enforcement, and publishing SHALL activate the plan for live dispatch.

### Requirement 9: Telemetry Ingestion and Persistence Pipeline

**User Story:** As a backend engineer, I want the Orchestrator to own the telemetry ingestion pipeline, so that live broadcasting, throttled persistence, and ML audit capture behave identically regardless of whether telemetry originates from the internal physics engine or an attached SUMO TraCI session.

#### Acceptance Criteria

- 9.1. WHEN a telemetry snapshot arrives on the Telemetry Bus, THEN THE Orchestrator SHALL broadcast it to connected dashboard WebSocket clients without waiting for persistence, with identical broadcast, persistence, and audit effects regardless of which component owns the ingestion pipeline and regardless of whether telemetry originates from the internal physics engine or an attached SUMO TraCI session.
- 9.2. THE Orchestrator SHALL persist run KPIs to the Relational Store and telemetry documents to the Telemetry Store at a configured throttled interval of simulated time.
- 9.3. WHEN stop passage events or ML audit events arrive on the Telemetry Bus, THEN THE Orchestrator SHALL persist them to the Telemetry Store.
- 9.4. THE Orchestrator SHALL expose telemetry health and collection counts through a canonical `/api/v1` status endpoint that honestly reports Relational Store and Telemetry Store connectivity.
- 9.5. IF a Telemetry Store connection is unavailable, THEN THE Orchestrator SHALL keep broadcasting live state and SHALL report the disconnection honestly in the status endpoint.

### Requirement 10: GTFS Ingestion and Relational Data Population

**User Story:** As an administrator, I want GTFS import and reset operations to populate the Orchestrator-owned relational data, so that routes, directions, stops, trips, and stop times served to the Operator Console come from one authoritative ingestion path.

#### Acceptance Criteria

- 10.1. THE Platform SHALL expose GTFS import and Casablanca reset operations under `/api/v1` with ADMIN role enforcement.
- 10.2. WHEN a GTFS import completes, THEN THE Platform SHALL populate routes, corridor directions, ordered stops, trips with Direction, and stop times in the Relational Store.
- 10.3. THE Platform SHALL expose GTFS export under `/api/v1` producing a feed consistent with the currently persisted relational data.
- 10.4. IF GTFS ingestion fails, THEN THE Platform SHALL leave previously persisted relational data unchanged and return a structured error identifying the failing record.
- 10.5. WHEN a GTFS import or reset completes successfully, THEN THE Platform SHALL establish the Relational Store as the single authoritative source of network master data, in addition to populating its relational entities.

### Requirement 11: Honest Engine Provenance Reporting

**User Story:** As a project evaluator, I want every prediction and optimization response to identify the engine and data source that produced it, so that reported results never present fallback output as full-model output.

#### Acceptance Criteria

- 11.1. THE ML Service SHALL attach Engine Provenance identifying the producing engine to every prediction, training, and optimization response.
- 11.2. THE ML Service SHALL attach training source identification (persisted telemetry, exported trajectories, or synthetic fallback) to model status and retraining responses.
- 11.3. WHEN a fallback engine produces a result, THEN THE Orchestrator SHALL forward the fallback provenance unmodified to the Operator Console.

### Requirement 12: Preview Runtime Boundary

**User Story:** As a developer, I want the Preview Runtime limited to hosting the Operator Console and documented non-canonical behavior, so that no production capability silently depends on Node backend logic that the Full Stack Runtime lacks.

#### Acceptance Criteria

- 12.1. THE Preview Runtime SHALL host the Operator Console and its development tooling without requiring Docker, Java, PostgreSQL, MongoDB, or MQTT.
- 12.2. THE Preview Runtime SHALL NOT be the authoritative implementation of any canonical `/api/v1` business capability whenever it operates in preview mode, regardless of whether it is currently hosting the Operator Console.
- 12.3. WHEN the Preview Runtime serves degraded or mocked data, THEN THE Operator Console SHALL display that degradation honestly to the developer.
- 12.4. THE Platform SHALL document the boundary between Preview Runtime behavior and Full Stack Runtime behavior in the repository documentation.
