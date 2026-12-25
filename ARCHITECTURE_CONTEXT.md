# Casatran Studio — Architecture Context

Casatran Studio is a transit digital twin for Casablanca's bus network. It predicts next-stop arrival times, detects bus bunching per corridor, recommends holding interventions to restore headway regularity, and suggests history-informed schedule improvements.

## Repository Structure

```text
.
├── src/                             # React 19 frontend + Express preview server helpers
│   ├── lib/apiConfig.ts             # Single source of truth for REST and WebSocket base URLs
│   ├── hooks/useTransitStream.ts    # Live telemetry WebSocket connection
│   ├── pages/                       # /live, /planning, /fleet, /incidents, /analytics,
│   │                                #   /time-space, /ml, /studio, /admin
│   ├── components/                  # Map, Inspector, CP-SAT Modal, ML Diagnostics, etc.
│   ├── db/                          # Drizzle ORM schema and PostgreSQL repos (preview mode)
│   └── server/                      # Simulator engine, MQTT worker, Mongo logger, solvers
├── server.ts                        # Preview Runtime entry point (port 3000)
│
├── backend-spring/                  # Spring Boot 3.2 Orchestrator (port 8080)
│   └── src/main/java/com/casabus/orchestrator/
│       ├── config/                  # MqttConfig, CorsConfig
│       ├── websocket/               # WebSocketConfig, TransitDashboardWebSocketHandler
│       ├── security/                # SecurityConfig, FirebaseJwtDecoderConfig, RBAC filter
│       ├── domain/jpa/              # PostgreSQL JPA entities
│       ├── domain/mongo/            # MongoDB document classes
│       ├── repository/              # Spring Data JPA and Mongo repositories
│       ├── client/                  # FastApiOptimizationClient
│       ├── service/                 # TelemetryIngestionService, SimulationCommandService,
│       │                            #   GtfsIngestionService
│       └── controller/              # REST controllers for /api/v1/*
│
├── ml_service/                      # FastAPI ML and optimization service (port 8000)
│   ├── app.py                       # REST API
│   ├── terminal_eta.py              # Direction-aware Terminal ETA aggregation
│   ├── bunching.py                  # Deterministic corridor bunching detector
│   ├── provenance.py                # Engine Provenance builders
│   ├── optimizer.py                 # CP-SAT holding and planning optimizers
│   ├── train_models.py              # XGBoost training pipeline
│   ├── mongo_loader.py              # MongoDB training data reader
│   └── tests/                       # Unit, integration, and property-based tests
│
├── docker/                          # Dockerfiles, nginx.conf, mosquitto.conf
├── docker-compose.yml               # Full multi-container stack
└── docs/                            # Technical documentation
    ├── ARCHITECTURE.md              # Component diagram, service boundaries, MQTT topics
    ├── API_AND_MQTT_CONTRACTS.md    # Full endpoint matrix, request/response shapes, MQTT schemas
    └── DATA_AND_ML_FLOW.md          # Bunching algorithm, Terminal ETA math, provenance, ML audit
```

## The Orchestrator Is the Source of Truth

The Spring Boot Orchestrator at `backend-spring/` is the canonical backend. Every Platform capability the Operator Console needs is implemented behind Spring Boot under the `/api/v1` prefix.

**What this means:**
- The Operator Console calls only `/api/v1` paths.
- The Orchestrator owns Firebase JWT verification, RBAC enforcement, MQTT ingestion, WebSocket fan-out, all database writes, and all ML Service calls.
- No unversioned `/api/*` aliases exist on the Orchestrator.
- Requests to paths outside the canonical contract return `HTTP 404` with a JSON error body.

The full endpoint list is in [docs/API_AND_MQTT_CONTRACTS.md](docs/API_AND_MQTT_CONTRACTS.md).

## Preview Runtime Boundary

`server.ts` is the Preview Runtime. Its scope is strictly limited:

**What the Preview Runtime does:**
- Serves the React SPA bundle for browser development without Docker, Java, PostgreSQL, MongoDB, or MQTT.
- Proxies `/api/v1` REST requests and `/ws` WebSocket connections to the Orchestrator when `VITE_PROXY_TO_SPRING_URL` points at a running Orchestrator instance.
- Hosts the Simulator Worker in single-container mode (`npm run start`) so the physics engine can run without the full Docker stack.
- Returns honestly degraded responses when the Orchestrator is unreachable, and the Operator Console displays those degradation states to the developer.

**What the Preview Runtime does NOT do:**
- Implement any canonical `/api/v1` business capability — no plan workflows, no ML predictions, no holding optimizations, no GTFS ingestion with relational authority, no RBAC enforcement that the Full Stack Runtime relies on.
- Serve as the authoritative source for any data the Operator Console presents to operators.
- Own any persistent state that matters outside the Preview Runtime session.

No production capability depends on Node backend logic that the Full Stack Runtime lacks. The Preview Runtime is documented as non-authoritative, and the Operator Console displays a degradation badge when it is running without a connected Orchestrator.

## RBAC Roles

Three roles are enforced by the Orchestrator on every mutating `/api/v1` endpoint. The Orchestrator maps the verified Firebase token to the persisted `users` table row to resolve the role.

| Role | What it can do |
| --- | --- |
| **ADMIN** | Everything: all mutations, GTFS import/reset/export, user management, ML retrain, telemetry history deletion, simulator control, all PLANNER and DISPATCHER operations |
| **PLANNER** | Planning workflow (draft, validate, blocks, publish), planning optimization, ML retrain, all read operations |
| **DISPATCHER** | Fleet mutations, incident mutations, simulation commands, SUMO start/stop, dispatch holding apply mode, all read operations |

**All three roles** can call read endpoints, `GET /api/v1/auth/me`, `POST /api/v1/predict/batch`, and `POST /api/v1/dispatch/optimize` in preview (non-apply) mode.

Requests without a valid Firebase token return `HTTP 401`. Requests with a valid token whose role is insufficient return `HTTP 403` and generate an audit log entry. See [docs/API_AND_MQTT_CONTRACTS.md](docs/API_AND_MQTT_CONTRACTS.md) for the per-endpoint role matrix.

## Two Runtime Modes

| Mode | Frontend talks to | Infra required |
| --- | --- | --- |
| **Preview** (`npm run dev` or `npm run start`) | `server.ts` on `:3000`, which proxies to Orchestrator when `VITE_PROXY_TO_SPRING_URL` is set | None for SPA hosting; Orchestrator optional |
| **Full Stack** (`docker compose up --build`) | Nginx on `:3000` routing to `backend_spring:8080` | PostgreSQL, MongoDB, Mosquitto, ML Service, Orchestrator, Nginx |

The Full Stack Runtime is the authoritative configuration. Contract tests, security tests, and pipeline integration tests target the running Orchestrator.

## Deep-Dive Documentation

| Document | Contents |
| --- | --- |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Full component diagram, service responsibilities, MQTT topic table, data store schemas, security model, runtime modes |
| [docs/API_AND_MQTT_CONTRACTS.md](docs/API_AND_MQTT_CONTRACTS.md) | Every `/api/v1` endpoint with method, path, required role, and response shape; 401/403 behavior; MQTT message schemas; deprecated alias list |
| [docs/DATA_AND_ML_FLOW.md](docs/DATA_AND_ML_FLOW.md) | Corridor bunching detection algorithm, Terminal ETA aggregation math, Engine Provenance fields and fallback labels, prediction-vs-actual ML audit flow, CP-SAT holding and planning optimizer math |
