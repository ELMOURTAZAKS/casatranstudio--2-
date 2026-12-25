# Design Document

## Overview

The design promotes the Spring Boot Orchestrator to the single canonical backend of Casatran Studio, collapses the API surface to one versioned `/api/v1` contract, and makes the PFA's analytical capabilities first-class and direction-aware: next-stop Segment ETA, corridor Terminal ETA, `(routeId, direction)` bunching detection, stop-anchored CP-SAT holding with gradual headway recovery, history-informed CP-SAT planning suggestions, and operator-facing plan-progress visibility.

### Key Decisions

1. **Canonical backend = Orchestrator.** Every capability the Operator Console needs is implemented behind Spring Boot `/api/v1`. The Node `server.ts` Preview Runtime keeps only console hosting and development tooling; it is documented as non-authoritative and no TypeScript domain logic is treated as the contract source.
2. **Single versioned contract.** Legacy unversioned `/api/*` aliases are removed from both backends. The Operator Console's `apiUrl()`/`authFetch()` call sites use `/api/v1` exclusively. Nginx routes `/api/` to the Orchestrator and only simulator-specific file/bridge paths to the Simulator Worker.
3. **Security parity before exposure.** The Orchestrator gains `spring-boot-starter-oauth2-resource-server` decoding and verifying the same Firebase ID tokens the Preview Runtime verifies, resolving roles from the persisted `users` table (ADMIN, PLANNER, DISPATCHER). Every mutating endpoint is guarded and audited; destructive endpoints are ADMIN-only.
4. **Direction is a first-class dimension end to end.** Corridor identity `(routeId, direction)` is carried through telemetry frames, bunching detection, ETA aggregation, holding optimization, persisted KPIs, and the console's corridor views. INBOUND and OUTBOUND are never mixed in a detection or optimization instance.
5. **Stateless ML/optimization service.** FastAPI keeps XGBoost inference/retraining and OR-Tools CP-SAT solvers. The Terminal ETA aggregation and the deterministic bunching detector are added to this service so prediction and optimization share one feature and corridor model.
6. **Polyglot persistence retained.** PostgreSQL remains the relational source of truth (routes, directions, stops, buses, dispatch plans, blocks, incidents, users, runs, holding events). MongoDB remains the telemetry and training corpus (bus telemetry, stop passages, ML audits, operator action logs). JPA entities and the Drizzle schema are kept field-compatible.
7. **Honest provenance everywhere.** Every ML/optimization response continues to carry engine and data-source identification; the Orchestrator forwards it unmodified.

## Architecture

```mermaid
flowchart LR
    subgraph Browser["Operator Console (React 19)"]
        UI["Routed pages: live, planning, fleet, incidents, analytics, time-space, ml, studio, admin"]
        CFG["src/lib/apiConfig.ts"]
    end

    subgraph Edge["Edge"]
        NGX["Nginx :3000"]
        PREV["Preview Runtime (server.ts, dev only)"]
    end

    subgraph Orch["Orchestrator — Spring Boot :8080 (canonical)"]
        REST["REST /api/v1 (guarded by Firebase JWT + RBAC)"]
        WSH["WebSocket /ws broadcast"]
        ING["TelemetryIngestionService"]
        CMD["SimulationCommandService"]
        MLCLI["FastApiOptimizationClient"]
        GTFS["GTFS ingestion service"]
        AUTH["OAuth2 resource server filter"]
    end

    subgraph Bus["Telemetry Bus — Mosquitto MQTT"]
        T_TEL["transit/telemetry/#"]
        T_CMD["transit/commands/control"]
    end

    subgraph Sim["Simulator Worker :3001"]
        PHYS["Direction-aware physics / SUMO TraCI bridge"]
        SIMAPI["File + bridge endpoints only (GTFS files, /ws/traci)"]
    end

    subgraph Data["Persistence"]
        PG[("PostgreSQL — relational truth")]
        MG[("MongoDB — telemetry & training corpus")]
    end

    subgraph ML["ML Service — FastAPI :8000"]
        ETA["Segment ETA residual (XGBoost)"]
        TERM["Terminal ETA aggregation per corridor"]
        BUNCH["Corridor bunching detector + XGBoost classifier"]
        HOLD["CP-SAT holding equalizer (staggered, stop-anchored)"]
        PLAN["CP-SAT planning optimizer (history-informed)"]
        LOADER["mongo_loader.py"]
    end

    UI --> CFG --> NGX --> REST
    CFG <-->|WSS /ws| WSH
    NGX -->|"/api/gtfs/, /api/sumo/export, /ws/traci"| SIMAPI
    PREV --> UI

    PHYS -->|telemetry| T_TEL --> ING
    ING -->|broadcast| WSH
    ING -->|throttled KPIs| PG
    ING -->|telemetry, passages, audits| MG
    REST --> AUTH
    REST --> CMD --> T_CMD --> PHYS
    REST --> MLCLI --> ETA
    MLCLI --> HOLD
    MLCLI --> PLAN
    MG --> LOADER --> PLAN
    TERM --> ETA
    BUNCH --> ING
```

Telemetry flows up (physics → MQTT → Orchestrator → WebSocket/persistence), commands flow down (console → guarded REST → MQTT → simulator), and all analytics flow through the ML Service via the Orchestrator's client. The browser never talks to MQTT, databases, FastAPI, or the simulator directly.

## Components and Interfaces

### Canonical `/api/v1` Contract (Orchestrator-owned)

| Capability | Endpoint | Guard | Backend path |
| --- | --- | --- | --- |
| Health / client config | `GET /api/v1/health`, `GET /api/v1/client-config` | public | local |
| Identity | `GET /api/v1/auth/me` | any authenticated role | users table |
| Admin | `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/{uid}/role` | ADMIN | users table + audit log |
| Depots & fleet reads | `GET /api/v1/depots`, `GET /api/v1/fleet/buses`, `GET /api/v1/fleet/buses/{busId}`, `GET /api/v1/fleet/history/{busId}` | authenticated | JPA |
| Fleet mutations | `POST /api/v1/fleet/buses`, `POST /api/v1/fleet/assign` | ADMIN, DISPATCHER | JPA + audit log |
| Planning reads | `GET /api/v1/planning/routes`, `GET /api/v1/planning/routes/{routeId}`, `GET /api/v1/planning/trips/{tripId}/stop-times` | authenticated | JPA |
| Planning workflow | `POST /api/v1/planning/routes/{routeId}/draft`, `POST /api/v1/planning/plans/{planId}/validate`, `PUT /api/v1/planning/plans/{planId}/blocks`, `POST /api/v1/planning/plans/{planId}/publish` | PLANNER, ADMIN | JPA + command sync |
| Planning suggestion | `POST /api/v1/planning/routes/{routeId}/optimize` | PLANNER, ADMIN | ML Service `/optimize/planning` |
| ETA batch | `POST /api/v1/predict/batch` | authenticated | ML Service `/predict/batch` (Segment ETA + Terminal ETA + bunching state) |
| Dispatch holding | `POST /api/v1/dispatch/optimize` (`apply` flag) | DISPATCHER, ADMIN for apply | ML Service `/optimize/holdings` + command dispatch + holding persistence |
| Incidents | `GET /api/v1/incidents`, `POST /api/v1/incidents`, `POST /api/v1/incidents/{incidentId}/resolve` | DISPATCHER, ADMIN | JPA + command sync |
| Simulation | `GET /api/v1/simulation/snapshot`, `POST /api/v1/simulation/commands` | commands DISPATCHER/ADMIN | MQTT command bus |
| Simulator ops | `GET /api/v1/sumo/status`, `POST /api/v1/sumo/start`, `POST /api/v1/sumo/stop`, `GET /api/v1/sumo/export` | ADMIN, DISPATCHER | Simulator Worker (via internal token) |
| GTFS | `POST /api/v1/gtfs/import`, `POST /api/v1/gtfs/reset-casablanca`, `GET /api/v1/gtfs/export` | ADMIN | GTFS ingestion service |
| History | `GET /api/v1/telemetry/status|runs|holdings|audit-logs`, `GET /api/v1/telemetry/runs/{runId}/telemetry`, `GET /api/v1/telemetry/bus/{busId}` | reads authenticated; `DELETE /api/v1/telemetry/runs` ADMIN | JPA + Mongo |
| ML ops | `GET /api/v1/ml/status`, `POST /api/v1/ml/retrain` | retrain PLANNER/ADMIN | ML Service |

Removals: every unversioned `/api/*` alias on both backends, and the unauthenticated destructive delete path in its current form (it becomes ADMIN-guarded `/api/v1/telemetry/runs`).

### Orchestrator internal components

- `SecurityConfig` + resource-server filter verifying Firebase JWTs, resolving the persisted user and role, writing `operator_action_logs` on authorized mutations and denials.
- `TelemetryIngestionService` (exists, extended): snapshot broadcast, throttled persistence, holding event persistence, stop passage and ML audit persistence, plus per-corridor bunching KPI derivation from detector output.
- `DispatchController` (extended): preview vs apply modes; apply mode dispatches `control:applyHold` anchored to `target_stop_id` and persists holding events.
- `GtfsIngestionService` (new): parses GTFS zip uploads (reusing the existing parser logic relocated behind the Orchestrator), writes routes, corridor directions, ordered stops, trips with Direction, and stop times transactionally, and powers export from persisted state.
- `FastApiOptimizationClient` (exists, extended): `/predict/batch` passthrough now carries Terminal ETA and bunching state; `/optimize/holdings` and `/optimize/planning` unchanged in shape.

### ML Service components (`ml_service/`)

- `predict_batch` response gains, per bus: `segment_eta_sec` (kinematic base + non-negative residual), `terminal_eta_sec` (aggregated over the remaining ordered stops of the bus's corridor, including scheduled dwells), and `bunching` state (severity, paired bus id, spacing, headway deviation) produced by a deterministic corridor detector that precedes the XGBoost classifier.
- `optimizer.py` keeps `solve_holding_optimization` semantics: leader pinned at zero hold, pairwise minimum headway separation, passenger-weighted delay objective, stop-anchored decisions with expected post-hold headway.
- `solve_planning_optimization` keeps the CP-SAT headway/layover/fleet model and reads `mongo_loader.fetch_route_historical_stats` when available, labeling degraded sources otherwise.

### Simulator Worker boundary

The worker keeps physics, telemetry publishing, command execution, TraCI bridge, and GTFS/SUMO file endpoints. Its mutating endpoints accept only an internal token issued by the Orchestrator so Nginx-exposed simulator routes cannot be driven anonymously. `/api/v1/sumo/status|start|stop` are served by the Orchestrator proxying or owning simulator control state, so the Studio page works in the Full Stack Runtime.

## Data Models

PostgreSQL (JPA, kept field-compatible with `src/db/schema.ts`):

- `users(uid, email, role)` — role ∈ {ADMIN, PLANNER, DISPATCHER}.
- `depots`, `buses` (status, depot, assignment), `bus_assignment_history`.
- `routes`, `route_directions(route_id, direction ∈ {OUTBOUND, INBOUND})`, `route_stops(route_id, direction, stop_sequence)` — corridor identity is `(route_id, direction)` with an ordered stop sequence per direction.
- `dispatch_plans(route_id, version, headway, layover, service window, status ∈ {DRAFT, VALIDATED, BLOCKED, PUBLISHED})`, `vehicle_blocks(plan_id, ...)`.
- `gtfs_trips(route_id, direction, ...)`, `gtfs_stop_times(trip_id, stop_sequence, arrival, departure)`.
- `incidents(route_id, direction, type, status, triggered_at, resolved_at)`.
- `simulation_runs(run_id, elapsed_sim_sec, per-corridor bunched count, headway CV, KPIs)`, `holding_events(bus_id, corridor, target_stop_id, hold_sec, applied_at, origin ∈ {MANUAL, CP_SAT})`.

MongoDB collections: `bus_telemetry` (adds `direction`, `corridor_key`), `stop_passage_events` (adds `direction`), `ml_prediction_audits` (records Segment ETA and Terminal ETA predictions versus actuals), `operator_action_logs`.

## Error Handling

- Authentication failures return HTTP 401 with a JSON error body and no side effects; authorization failures return HTTP 403 and are audit-logged.
- Unsupported paths return HTTP 404 with a JSON body naming the path (Requirement 1.5).
- ML Service unavailability or unloaded models degrade to the documented fallback engines with explicit provenance; ETA and optimization responses never omit provenance.
- Missing telemetry snapshot returns HTTP 503 with a JSON reason instead of an empty payload.
- GTFS import failures roll back the transaction and return a structured error identifying the offending record; previously persisted data remains untouched.
- Telemetry Store disconnection never breaks live broadcasting; the status endpoint reports the disconnection honestly.
- Simulator control failures surface a structured error distinguishing broker, simulator, and ML Service origins.

## Testing Strategy

- **Contract tests (examples/integration, Requirements 1.x, 2.6, 3.2, 4.3, 7.3, 8.5, 10.1):** a fixture-driven matrix asserting status code and JSON shape for every canonical endpoint against the running Orchestrator, including 404 behavior for unknown paths and absence of legacy aliases; a repository check that no frontend call site uses a non-v1 API path.
- **Security tests (examples/edge cases, Requirements 2.x):** token-less requests are rejected 401, under-privileged requests are rejected 403 and audit-logged, mutating requests with valid DISPATCHER tokens succeed; the destructive telemetry delete is ADMIN-only.
- **ML/optimizer unit tests (examples, Requirements 3.3, 5.2, 6.1, 6.5, 8.2, 8.4, 11.1, 11.2):** fixture corridors for threshold/severity mapping, decision shape, preview-vs-apply behavior, fallback provenance strings, and suggestion completeness/degraded labeling.
- **Pipeline integration tests (Requirements 3.4, 5.3, 5.4, 6.4, 9.1–9.5, 10.2–10.4, 11.3):** publish MQTT telemetry and assert WebSocket broadcast ordering, throttled persistence, stop passage/audit writes, holding dispatch payload anchoring and persistence, GTFS import population and export round-trip, and provenance passthrough.
- **Property-based tests:** Hypothesis suites in `ml_service/tests/test_properties.py` (at least 100 generated examples per property) for the quantitative invariants listed next.
- **Supporting Python tooling (pinned in `ml_service/requirements.txt`):** `pandas` and `scikit-learn` for Mongo-sourced training matrices, time-ordered backtesting metrics, and bunching-probability calibration; `optuna` for XGBoost hyperparameter search during retraining; `simpy` for offline discrete-event replay of persisted trajectories that validates holding policies (CP-SAT leader pinning versus no-hold versus naive-hold headway recovery) and backs the demo scenario; `networkx` for direction-aware stop adjacency and terminal traversal; `pytest`, `pytest-asyncio`, `httpx`, and `pytest-cov` for the contract/unit suites; `ruff` and strict `mypy` for the new pure modules (`terminal_eta.py`, `bunching.py`). LightGBM remains a benchmark-only experiment and MLflow an optional retrain-run reporting layer; neither is part of the served inference path.
- **UI smoke verification (Requirements 7.2, 7.4, 12.3):** manual/exploratory checks of corridor progress indicators, time-space bunch/hold markers, and honest degradation badges; no property-based tests for rendering.
- **Preview boundary verification (Requirements 12.1, 12.2, 12.4):** preview boot smoke without infra, contract tests target only the Orchestrator, and the runtime boundary is documented in `docs/`.

## Correctness Properties

Hypothesis-based testing fits the ML Service's quantitative functions (ETA aggregation, corridor detection, CP-SAT solvers), which are pure functions over generated corridor states. Library: **Hypothesis** for Python, run with at least 100 generated examples per property, located in `ml_service/tests/test_properties.py`. One property test maps to each property below.

### Property 1: Segment ETA Lower Bound

For every generated valid feature vector, the returned Segment ETA is greater than or equal to the kinematic base travel time and is never negative. **Validates: Requirements 3.1**

### Property 2: Terminal ETA Dominance And Progression Monotonicity

For every generated corridor state, Terminal ETA is greater than or equal to the Segment ETA of the next stop, and Terminal ETA computed at a later stop along the same direction is less than or equal to Terminal ETA computed at an earlier stop. **Validates: Requirements 4.1**

### Property 3: Direction-Symmetric Aggregation

For generated mirrored corridors, INBOUND Terminal ETA aggregation consumes the reversed ordered stop sequence relative to OUTBOUND, and aggregation over either sequence yields the same total travel component for symmetric input segments. **Validates: Requirements 4.2**

### Property 4: Corridor Isolation Of Bunching Detection

For every generated fleet, no flagged bunched pair contains buses with differing route id or differing direction. **Validates: Requirements 5.1**

### Property 5: Holding Leader Pinning

For every generated corridor convoy, the corridor leader's recommended hold equals zero. **Validates: Requirements 6.2**

### Property 6: Minimum Headway Feasibility Of Holding Decisions

For every generated corridor convoy, the resulting ordered departures of consecutive buses differ by at least the configured minimum headway. **Validates: Requirements 6.3**

### Property 7: Planning Suggestion Feasibility

For every generated planning request, the returned suggestion satisfies fleet count multiplied by headway being greater than or equal to twice the one-way cycle time plus twice the layover. **Validates: Requirements 8.3**

Edge case 4.4 (zero Terminal ETA at the last stop) is covered as a boundary example inside the Property 2 property test's generated boundary cases rather than as a separate property.