# Implementation Plan: Casatran Canonical Architecture Rework

## Overview

This plan promotes the Spring Boot Orchestrator to the canonical backend behind one `/api/v1` contract, adds direction-aware Terminal ETA aggregation and corridor bunching detection, wires stop-anchored CP-SAT holding and history-informed planning suggestions, enforces Firebase JWT RBAC parity on every mutation, and validates the result through contract, security, pipeline, and Hypothesis property suites. Frontend call sites, Nginx routing, the Simulator Worker boundary, GTFS ingestion ownership, and repository documentation are updated in the same arc.

## Tasks

### 1. Contract Consolidation

- [x] 1.1 Author the canonical `/api/v1` endpoint matrix as a shared JSON/TypeScript fixture (path, method, guard role, response fixture) covering every capability in the design's contract table, including the unknown-path 404 case and the absent-legacy-alias cases. `_Requirements: 1.1, 1.4, 1.5`
- [x] 1.2 Remove every unversioned `/api/*` alias from the Orchestrator controllers (`DispatchController`, `SnapshotAndConfigController`, `TelemetryController`, `MlController`, `SimulationCommandController`) and from the Express routes in `server.ts`, keeping only `/api/v1` paths plus the deliberately simulator-scoped `/api/gtfs/*` and `/api/sumo/export` routes. `_Requirements: 1.1, 1.2`
- [x] 1.3 Update all frontend call sites (`src/pages`, `src/components`, `src/hooks/useTransitStream.ts`) to `/api/v1` URLs and add a CI script that fails when any non-v1 API string appears under `src/` outside the simulator-scoped exceptions. `_Requirements: 1.3`
- [x] 1.4 Update `docker/nginx.conf` routing and the simulator-worker route rewrites so `/api/v1/ml/*`, `/api/v1/sumo/status|start|stop`, and all canonical REST paths resolve to the Orchestrator while only simulator file/bridge paths reach the Simulator Worker. `_Requirements: 1.1, 1.4`

### 2. Orchestrator Security and RBAC

- [x] 2.1 Add `spring-boot-starter-oauth2-resource-server` to `backend-spring/pom.xml` with a Firebase JWKS-backed decoder, and resolve each verified token to the persisted `users` record and its ADMIN/PLANNER/DISPATCHER role. `_Requirements: 2.1, 2.2`
- [x] 2.2 Implement method-level guards on every mutating `/api/v1` endpoint (fleet mutations, planning workflow and optimize, dispatch apply, incidents, simulation commands, GTFS import/reset, ML retrain, ADMIN-only telemetry delete), returning 401 for missing/invalid tokens and 403 for denied roles, and writing an `operator_action_logs` entry for authorized mutations and denials. `_Requirements: 2.3, 2.4, 2.5`
- [x] 2.3 Implement `GET /api/v1/auth/me`, `GET /api/v1/admin/users`, and `PATCH /api/v1/admin/users/{uid}/role` in the Orchestrator with the same role checks and audit logging as the Preview Runtime. `_Requirements: 2.6`

### 3. Orchestrator Domain Completion

- [x] 3.1 Implement fleet mutations in the Orchestrator: `POST /api/v1/fleet/buses`, `POST /api/v1/fleet/assign`, and `GET /api/v1/fleet/history/{busId}` backed by JPA repositories and assignment history writes. `_Requirements: 1.4`
- [x] 3.2 Implement the planning workflow in the Orchestrator: plan draft creation, validation, vehicle block assignment, and publish (activating the plan and synchronizing live dispatch), with PLANNER/ADMIN guards and plan versioning via `dispatch_plans` and `vehicle_blocks`. `_Requirements: 8.5`
- [x] 3.3 Implement incident mutation endpoints `POST /api/v1/incidents` and `POST /api/v1/incidents/{incidentId}/resolve` with command synchronization and audit logging. `_Requirements: 1.4`
- [x] 3.4 Consolidate history reads under `/api/v1`: runs, per-run telemetry, per-bus telemetry, holdings, audit logs, and status; keep the telemetry delete ADMIN-only. `_Requirements: 7.3, 9.4`
- [x] 3.5 Move ML status and retrain endpoints to `/api/v1/ml/status` and `/api/v1/ml/retrain`, forwarding Engine Provenance and training-source fields from the ML Service unmodified. `_Requirements: 11.1, 11.2, 11.3`
- [x] 3.6 Add the canonical batch prediction endpoint `POST /api/v1/predict/batch` to the Orchestrator, proxying the ML Service and returning per-bus Segment ETA, Terminal ETA, bunching state, and provenance. `_Requirements: 3.2, 4.3, 5.3`

### 4. ML Service Extensions

- [x] 4.1 Implement direction-aware Terminal ETA aggregation in `ml_service/` (new `terminal_eta.py` or extension of `app.py`): sum Segment ETA components and scheduled dwells over the remaining ordered stops of the bus's corridor, using the INBOUND or OUTBOUND sequence as appropriate, and returning zero at the last stop. `_Requirements: 4.1, 4.2, 4.4`
- [x] 4.2 Implement the deterministic corridor bunching detector in `ml_service/` (new `bunching.py`): group buses strictly by `(routeId, direction)`, compare consecutive buses against configured headway-ratio and physical-spacing thresholds, and emit severity levels plus pair identifiers, spacing, and headway deviation; feed its output into the `/predict/batch` response ahead of the XGBoost classifier. `_Requirements: 5.1, 5.2, 5.3`
- [x] 4.3 Attach Engine Provenance to every prediction, training, and optimization response in `app.py`, including explicit fallback labels when boosters are unloaded. `_Requirements: 11.1`
- [x] 4.4 Label planning optimization responses with their data source (persisted telemetry statistics, exported trajectories, or request-parameters-only) and keep the degraded path honest when Mongo history is unavailable. `_Requirements: 8.1, 8.4`

### 5. Holding and Dispatch Wiring

- [x] 5.1 Extend `DispatchController` so preview mode (`apply: false`) returns CP-SAT decisions without dispatching, while apply mode (`apply: true`) publishes `control:applyHold` commands anchored to each decision's `target_stop_id` and persists the holding events with origin CP_SAT. `_Requirements: 6.1, 6.4, 6.5`
- [x] 5.2 Extend the snapshot broadcast in `TelemetryIngestionService` and `TransitDashboardWebSocketHandler` to include per-corridor KPIs (headway regularity, bunched pair count, holding activity, Segment and Terminal ETA availability) derived from detector output. `_Requirements: 7.1`
- [x] 5.3 Extend throttled persistence so each persisted simulation run records per-corridor bunched counts and headway CV, keyed by `(routeId, direction)`. `_Requirements: 5.4, 9.2`

### 6. Telemetry Pipeline Hardening

- [x] 6.1 Verify and complete ingestion wiring for `transit/telemetry/stop_passage` and `transit/telemetry/ml_audit` topics into the Telemetry Store, including Segment ETA and Terminal ETA prediction-versus-actual audit records. `_Requirements: 3.4, 9.3`
- [x] 6.2 Make the `/api/v1/telemetry/status` payload report Relational Store and Telemetry Store connectivity and collection counts honestly, including the disconnected-but-broadcasting case, and keep snapshot requests returning 503 with a JSON reason when no telemetry has arrived. `_Requirements: 9.4, 9.5`
- [x] 6.3 Keep the broadcast path independent of persistence failures so a Telemetry Store outage never interrupts WebSocket fan-out. `_Requirements: 9.1, 9.5`

### 7. GTFS Ingestion and Simulator Boundary

- [x] 7.1 Implement the Orchestrator-owned `GtfsIngestionService`: ADMIN-guarded `/api/v1/gtfs/import` and `/api/v1/gtfs/reset-casablanca` that transactionally populate routes, corridor directions, ordered stops, trips with Direction, and stop times; rollback with a structured per-record error on failure; and `/api/v1/gtfs/export` rendering the persisted state. `_Requirements: 10.1, 10.2, 10.3, 10.4`
- [x] 7.2 Add Orchestrator-owned simulator control endpoints `GET /api/v1/sumo/status`, `POST /api/v1/sumo/start`, `POST /api/v1/sumo/stop`, and `GET /api/v1/sumo/export`, and require an internal token shared with the Simulator Worker on its remaining mutating endpoints. `_Requirements: 1.4`

### 8. Contract, Security, and Pipeline Test Suites

- [x] 8.1 Build the fixture-driven contract test suite from the endpoint matrix: assert status codes and JSON shapes for every canonical endpoint against the running Orchestrator, assert the 404 JSON body for an unknown path, and assert legacy aliases no longer resolve. `_Requirements: 1.4, 1.5, 2.6`
- [x] 8.2 Add security tests covering token-less 401 rejection without side effects, under-privileged 403 rejection with audit logging, successful DISPATCHER mutations, and ADMIN-only telemetry deletion. `_Requirements: 2.3, 2.4, 2.5`
- [x] 8.3 Add pipeline integration tests: MQTT snapshot publish yields immediate WebSocket broadcast before persistence, throttled persistence writes run KPIs and telemetry documents, stop-passage and ML-audit events persist, holding apply mode dispatches stop-anchored commands and persists events, GTFS import populates relational entities with export round-trip consistency, and ML provenance passes through unmodified. `_Requirements: 3.4, 5.3, 5.4, 6.4, 9.1, 9.2, 9.3, 10.2, 10.3, 11.3`
- [x] 8.4 Add ML unit tests for bunching threshold/severity mapping, holding decision response shape with target stop and expected post-hold headway, preview-vs-apply behavior, fallback provenance strings, and planning suggestion completeness with degraded-source labeling; in the same change pin the design's supporting tooling in `ml_service/requirements.txt` (`pandas`, `scikit-learn`, `optuna`, `simpy`, `networkx`, `pytest-asyncio`, `httpx`, `pytest-cov`, `ruff`, `mypy`, alongside the existing `pytest`/`hypothesis`), add scikit-learn time-ordered backtesting metrics and bunching-probability calibration checks for the XGBoost models, and wire `optuna` hyperparameter search into the retrain path, keeping LightGBM benchmark-only and MLflow optional outside the served inference path. `_Requirements: 3.3, 5.2, 6.1, 6.5, 8.2, 8.4, 11.1, 11.2`

### 9. Property-Based Tests (Hypothesis, `ml_service/tests/test_properties.py`)

- [x] 9.1 Property test for Property 1 (Segment ETA lower bound): generated feature vectors must yield Segment ETA greater than or equal to the kinematic base and never negative, at least 100 examples. `_Requirements: 3.1`
- [x] 9.2 Property test for Property 2 (Terminal ETA dominance and monotonicity): Terminal ETA greater than or equal to next-stop Segment ETA and non-increasing along stop progression, with the zero-at-terminal boundary included. `_Requirements: 4.1, 4.4`
- [x] 9.3 Property test for Property 3 (direction-symmetric aggregation): INBOUND aggregation consumes the reversed ordered stop sequence and mirrored corridors yield equal total travel components. `_Requirements: 4.2`
- [x] 9.4 Property test for Property 4 (corridor isolation): generated fleets never produce a flagged bunched pair spanning different route ids or directions. `_Requirements: 5.1`
- [x] 9.5 Property test for Property 5 (holding leader pinning): generated convoys always yield a zero recommended hold for the corridor leader. `_Requirements: 6.2`
- [x] 9.6 Property test for Property 6 (minimum headway feasibility): generated convoys always yield ordered departures separated by at least the configured minimum headway. `_Requirements: 6.3`
- [x] 9.7 Property test for Property 7 (planning suggestion feasibility): generated planning requests always yield suggestions satisfying the round-trip fleet/headway inequality. `_Requirements: 8.3`

### 10. Console, Preview Boundary, and Documentation

- [x] 10.1 Update the Operator Console pages to consume the canonical endpoints and render per-corridor plan-progress indicators (nominal/warning/bunching states), Segment and Terminal ETA fields, and time-space markings for detected bunched pairs and applied holds. `_Requirements: 7.2, 7.4, 4.3`
- [x] 10.2 Demote the Preview Runtime in `server.ts` to console hosting and documented mocks only, displaying degradation honestly, and remove any duplicated canonical business logic that the Orchestrator now owns. `_Requirements: 12.1, 12.2, 12.3`
- [x] 10.3 Update `docs/ARCHITECTURE.md`, `docs/API_AND_MQTT_CONTRACTS.md`, `docs/DATA_AND_ML_FLOW.md`, and `ARCHITECTURE_CONTEXT.md` to describe the canonical Orchestrator contract, corridor detection and Terminal ETA math, RBAC enforcement, and the Preview Runtime boundary. `_Requirements: 12.4`
- [x] 10.4 Add a small end-to-end demo scenario script that seeds a three-bus bunched convoy, applies CP-SAT holds, and records headway recovery for PFA presentation, built on the `simpy` offline discrete-event replay of persisted trajectories with `networkx` stop-adjacency traversal from the design's pinned supporting tooling. `_Requirements: 6.1, 7.1`

## Notes

- Checkpoint after wave 2: the Orchestrator boots with security enabled and the contract matrix fixture is frozen; waves 3 and 4 then implement endpoints against that fixture.
- Checkpoint after wave 4: the full Docker stack passes contract and pipeline suites before UI and documentation work begins in waves 5 and 6.
- Task 10.4 is presentation-oriented and may be scheduled last or dropped without affecting contract compliance.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1", "4.1", "4.2"] },
    { "id": 2, "tasks": ["1.4", "2.2", "2.3", "4.3", "4.4"] },
    { "id": 3, "tasks": ["3.1", "3.2", "3.3", "3.4", "3.5", "3.6", "5.1", "6.2", "7.2"] },
    { "id": 4, "tasks": ["5.2", "5.3", "6.1", "6.3", "7.1"] },
    { "id": 5, "tasks": ["8.1", "8.2", "8.3", "8.4", "9.1", "9.2", "9.3", "9.4", "9.5", "9.6", "9.7", "10.1"] },
    { "id": 6, "tasks": ["10.2", "10.3", "10.4"] }
  ]
}
```
