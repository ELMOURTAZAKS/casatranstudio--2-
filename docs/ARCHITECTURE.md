# System Architecture

## Three-Service Architecture

Casatran Studio is built on three independently deployable services and two data stores, with the Spring Boot Orchestrator as the single canonical backend.

```mermaid
flowchart LR
    subgraph Browser["Operator Console (React 19 + Vite)"]
        UI["9 Routed Pages\n/live · /planning · /fleet · /incidents\n/analytics · /time-space · /ml · /studio · /admin"]
        CFG["src/lib/apiConfig.ts\n(VITE_API_BASE_URL / VITE_WS_URL)"]
        UI --> CFG
    end

    subgraph Edge["Edge"]
        NGX["Nginx :3000\n(Full Stack Runtime)"]
        PREV["server.ts :3000\n(Preview Runtime — console hosting only)"]
    end

    subgraph Orch["Orchestrator — Spring Boot 3.2 :8080"]
        REST["REST /api/v1/*\n(Firebase JWT + RBAC filter)"]
        WSH["WebSocket /ws\n(read-only broadcast)"]
        ING["TelemetryIngestionService"]
        CMD["SimulationCommandService"]
        MLCLI["FastApiOptimizationClient"]
        SEC["SecurityConfig\nFirebaseJwtDecoderConfig"]
        GTFS["GtfsIngestionService"]
        AUTH["AuthController · AdminController"]
    end

    subgraph Bus["Telemetry Bus — Mosquitto MQTT :1883"]
        T_SNAP["transit/telemetry/snapshot  (QoS 0)"]
        T_PASS["transit/telemetry/stop_passage  (QoS 0)"]
        T_AUDIT["transit/telemetry/ml_audit  (QoS 0)"]
        T_CMD["transit/commands/control  (QoS 1)"]
    end

    subgraph Sim["Simulator Worker :3001"]
        PHYS["Direction-aware physics + SUMO TraCI bridge"]
        SIMAPI["Simulator-scoped paths only\n/api/gtfs/* · /api/sumo/export · /ws/traci"]
    end

    subgraph Data["Persistence"]
        PG[("PostgreSQL :5432\nRelational source of truth")]
        MG[("MongoDB :27017\nTelemetry & training corpus")]
    end

    subgraph ML["ML Service — FastAPI :8000"]
        ETA["Segment ETA residual\n(XGBoost xgb_link_eta.json)"]
        BUNCH["Corridor bunching detector\n(deterministic) + XGBoost classifier"]
        TERM["Terminal ETA aggregation\n(terminal_eta.py)"]
        HOLD["CP-SAT Holding Equalizer\n(/optimize/holdings)"]
        PLAN["CP-SAT Planning Optimizer\n(/optimize/planning)"]
        LOADER["mongo_loader.py"]
    end

    CFG -->|"HTTPS + Bearer JWT"| NGX
    CFG <-->|"WSS /ws"| NGX
    NGX -->|"/api/v1/* + /ws"| REST
    NGX -->|"/api/gtfs/* · /api/sumo/export · /ws/traci"| SIMAPI
    PREV -->|"dev only: same-origin /api/v1 proxy"| REST

    PHYS -->|"publish"| T_SNAP
    PHYS -->|"publish"| T_PASS
    PHYS -->|"publish"| T_AUDIT
    T_SNAP --> ING
    T_PASS --> ING
    T_AUDIT --> ING
    ING -->|"immediate broadcast"| WSH
    ING -->|"throttled KPIs"| PG
    ING -->|"telemetry, passages, audits"| MG

    REST --> SEC
    REST --> CMD
    CMD -->|"publish"| T_CMD
    T_CMD --> PHYS

    REST --> MLCLI
    MLCLI -->|"POST /predict/batch"| ETA
    MLCLI -->|"POST /predict/batch"| BUNCH
    MLCLI -->|"POST /predict/batch"| TERM
    MLCLI -->|"POST /optimize/holdings"| HOLD
    MLCLI -->|"POST /optimize/planning"| PLAN
    MG --> LOADER --> PLAN
    REST --> PG
    REST --> MG
```

## Service Responsibilities

| Service | Technology | Owns |
| --- | --- | --- |
| **Orchestrator** | Spring Boot 3.2 (Java 17) | Every `/api/v1` REST endpoint, WebSocket fan-out, Firebase JWT verification, RBAC enforcement, MQTT ingestion and command publishing, transactional PostgreSQL access, MongoDB write mediation |
| **ML Service** | FastAPI + XGBoost + OR-Tools CP-SAT (Python) | Segment ETA inference, Terminal ETA aggregation, corridor bunching detection, CP-SAT holding optimization, CP-SAT planning optimization, model retraining, Engine Provenance labeling |
| **Preview Runtime** | Node/Express (`server.ts`) | Console hosting and development tooling — serving the React SPA bundle, proxying `/api/v1` to the Orchestrator, and hosting the Simulator Worker in single-container mode; no canonical business logic |
| **Simulator Worker** | TypeScript physics engine + SUMO TraCI bridge | Vehicle kinematics, boarding/alighting dwell, command execution, GTFS/SUMO file endpoints, TraCI WebSocket bridge |

## Service Boundaries

### Orchestrator owns all `/api/v1` endpoints

The Orchestrator is the single entry point for every Platform capability exposed to the Operator Console. The canonical surface is defined entirely under the `/api/v1` prefix. No unversioned `/api/*` aliases exist on this service. See [API_AND_MQTT_CONTRACTS.md](API_AND_MQTT_CONTRACTS.md) for the full endpoint matrix.

### ML Service owns prediction and training internals

The ML Service is stateless from the Orchestrator's perspective: the Orchestrator's `FastApiOptimizationClient` sends HTTP requests to the ML Service and forwards its responses (including Engine Provenance) unmodified to the browser. The browser never talks to the ML Service directly.

### Preview Runtime is console hosting only

`server.ts` boots without Docker, Java, PostgreSQL, MongoDB, or MQTT. It serves the React SPA bundle for browser development and proxies REST and WebSocket traffic toward the Orchestrator. When the Orchestrator is unavailable, the Preview Runtime returns honestly degraded responses and the Operator Console displays the degradation. No canonical business logic lives in `server.ts`; it is not authoritative for any `/api/v1` capability.

### Simulator-scoped exceptions

Nginx routes three path families directly to the Simulator Worker, bypassing the Orchestrator:

| Path | Purpose |
| --- | --- |
| `/api/gtfs/*` | SUMO-compatible GTFS file serving for simulator scenarios |
| `/api/sumo/export` | SUMO scenario export generated by the Simulator Worker |
| `/ws/traci` | Bidirectional SUMO TraCI WebSocket bridge |

The Orchestrator controls the simulator lifecycle through MQTT commands and owns the `/api/v1/sumo/status`, `/api/v1/sumo/start`, and `/api/v1/sumo/stop` endpoints. The Simulator Worker's remaining mutating endpoints require an internal token issued by the Orchestrator.

## MQTT Topics

| Topic | Producer | Consumer | QoS | Payload |
| --- | --- | --- | --- | --- |
| `transit/telemetry/snapshot` | Simulator Worker / TraCI bridge | Orchestrator `TelemetryIngestionService` | 0 | Live network state: all bus positions, speeds, headways, corridor KPIs, simulation clock |
| `transit/telemetry/stop_passage` | Simulator Worker | Orchestrator `TelemetryIngestionService` | 0 | Per-stop arrival, dwell, waiting passengers, congestion index |
| `transit/telemetry/ml_audit` | Simulator Worker | Orchestrator `TelemetryIngestionService` | 0 | Predicted-vs-actual Segment ETA and Terminal ETA records for drift tracking |
| `transit/commands/control` | Orchestrator `SimulationCommandService` | Simulator Worker / TraCI bridge | 1 | Mutating commands: `sim:setRunning`, `control:applyHold`, `control:releaseHold`, `control:setAutoEqualize`, `sim:perturb`, fleet-sync |

The browser never publishes to MQTT. All mutating commands originate from authenticated Orchestrator REST endpoints.

## Data Stores

### PostgreSQL — Relational Source of Truth

Owns all structured, transactional, foreign-key-constrained data. The Orchestrator is the only writer.

| Table group | Tables |
| --- | --- |
| Network master data | `routes`, `route_directions`, `route_stops`, `stops`, `gtfs_trips`, `gtfs_stop_times` |
| Fleet | `depots`, `buses`, `bus_assignment_history` |
| Plans | `dispatch_plans`, `vehicle_blocks` |
| Operations | `incidents`, `simulation_runs`, `holding_events` |
| Identity | `users` (uid, email, role ∈ {ADMIN, PLANNER, DISPATCHER}) |

Corridor identity is `(route_id, direction)`. `route_directions` and `route_stops` both carry a `direction` column so INBOUND and OUTBOUND stop sequences are stored as separate ordered rows.

### MongoDB — Telemetry and Training Corpus

Owns high-throughput append-only time-series data. The Orchestrator writes through Spring Data Mongo repositories. The ML Service reads through `mongo_loader.py`.

| Collection | Purpose |
| --- | --- |
| `bus_telemetry` | Per-bus telemetry frames with `direction` and `corridor_key` fields; XGBoost training corpus |
| `stop_passage_events` | Stop-level ground truth (actual travel time, dwell, waiting passengers); ETA regressor training corpus |
| `ml_prediction_audits` | Predicted-vs-actual Segment ETA and Terminal ETA records |
| `operator_action_logs` | Every authorized mutation and RBAC denial with actor uid, role, action, and timestamp |

## Security and Access Boundaries

- **Firebase JWT verification**: `SecurityConfig` and `FirebaseJwtDecoderConfig` wire `spring-boot-starter-oauth2-resource-server` to verify Firebase ID tokens against the Firebase JWKS endpoint. Every `/api/v1` path except `GET /api/v1/health` and `GET /api/v1/client-config` requires a valid token.
- **RBAC enforcement**: The resolved token is mapped to the persisted `users` record and its role. Role checks are applied at the path level in `SecurityConfig`. The three roles are `ADMIN`, `PLANNER`, and `DISPATCHER`.
- **Audit logging**: Every authorized mutating action writes an `operator_action_logs` entry. Every RBAC denial writes a DENIED audit entry with the actor uid and the endpoint.
- **Read-only WebSocket**: Mutating commands require authenticated HTTP POST. The `/ws` endpoint carries broadcast-only messages from the Orchestrator to connected browsers.
- **No wildcard CORS**: Both the Orchestrator (`CorsConfig.java`) and the ML Service (`app.py`) read `CORS_ALLOWED_ORIGINS` from environment variables.
- **Secrets in environment only**: Database URIs, Firebase credentials, and API keys are stored in `.env` / runtime environment variables, never in source code.

## Runtime Modes

| Mode | Description | Frontend target |
| --- | --- | --- |
| **Preview** (`npm run dev` or `npm run start`) | `server.ts` serves the SPA and proxies `/api/v1` to the Orchestrator when `VITE_PROXY_TO_SPRING_URL` is set, or returns documented degraded responses otherwise. No Docker, Java, or databases required. | `localhost:3000` same origin, or `VITE_API_BASE_URL=http://localhost:8080` to reach a local Orchestrator |
| **Full Stack** (`docker compose up --build`) | Nginx on `:3000` routes to the Orchestrator, Simulator Worker, ML Service, PostgreSQL, MongoDB, and Mosquitto as separate containers. This is the authoritative runtime. | Nginx `:3000` proxying `/api/v1` and `/ws` to `backend_spring:8080` |
