# Casabus Transit Studio — Full-Stack Architecture, UML & Multi-Route Refactoring Plan

Cleanly re-architects Casabus Transit Studio from a single-URL SQLite prototype into a multi-route, role-governed transit operations platform backed by PostgreSQL, MongoDB, and live SUMO TraCI dispatch synchronization—with zero fake calculations and full parity between the Node/Express preview runtime and the Spring Boot Docker stack.

---

## User Review & Critical Decisions

> [!IMPORTANT]
> **Database Runtime Choice (Preview Sandbox vs. Spring Boot Docker Stack)**
> Because local PostgreSQL, MongoDB, Mosquitto, and Java/Docker daemons do not run inside the AI Studio preview container, we will align both runtimes on the exact same schema and REST/WebSocket API contract:
> - **In this live AI Studio preview**: Migrate Express off SQLite onto **Cloud SQL PostgreSQL** (via Drizzle ORM + Firebase Auth) for all relational data, and connect **MongoDB** via an environment-configured connection URI (`MONGODB_URI`, such as MongoDB Atlas) for high-frequency telemetry, stop passages, and audit streams. *(If `MONGODB_URI` is not yet set in `.env`, telemetry archival reports `DISCONNECTED` honestly and buffers only the live view in memory without faking DB persistence.)*
> - **In the Spring Boot stack**: Extend the Spring Boot orchestrator to mirror the exact same PostgreSQL JPA tables (`users`, `routes`, `stops`, `buses`, `dispatch_plans`, `vehicle_blocks`, `gtfs_trips`, `incidents`) and MongoDB document collections (`bus_telemetry`, `stop_passage_events`, `dispatch_audit_logs`) so both backends are 100% interchangeable.

- **Confirmed Decision — Shell & Navigation**: Keep the existing light-mode top header bar **and** add an expandable/collapsible left navigation sidebar (`240px` expanded / `64px` icon-rail collapsed) backed by real browser URL routes (`/live`, `/fleet`, `/planning`, `/incidents`, `/analytics`, `/time-space`, `/ml`, `/studio`, `/admin`).
- **Confirmed Decision — Planning-to-Fleet-to-SUMO Coupling**: Publishing a validated plan or reassigning buses immediately spawns, retires, or reassigns vehicles live in the running SUMO TraCI process via dynamic block assignment—no stale mock counts or manual restarts required.
- **Confirmed Decision — Role Definitions (RBAC)**: Enforce Firebase Auth + PostgreSQL role checks across three explicit operational personas: **Admin**, **Transit Planner**, and **Live Dispatcher** (detailed in the UML Use-Case & Permission Matrix below).

---

## 1. Overview & Core Concept

### What It Does
Casabus Transit Studio acts as a closed-loop **Digital Twin & CAD/AVL Dispatch Control Center** for Casablanca's urban bus network:
1. **Transit Planning** designs schedules through a formal multi-phase workflow (`Draft → Validate Feasibility → Assign Vehicle Blocks → Publish`).
2. **Fleet Management** maintains physical vehicles, depot reserves, maintenance holds, and live block assignments.
3. **Live Operations & SUMO TraCI** runs microscopic traffic simulation on Casablanca road corridors, executes dynamic headway holding (manual or CP-SAT AI), and injects corridor-specific road incidents with live TraCI detour rerouting.
4. **Dual Persistence & Telemetry** stores master transactional state in **PostgreSQL** and streams high-frequency vehicle telemetry, stop-passage events, ML prediction errors, and operator audit logs into **MongoDB**.

### User Roles & Responsibilities (RBAC)

| Role | Primary Focus | Permitted Operations | Restricted From |
| :--- | :--- | :--- | :--- |
| **Admin** | Platform governance, network master data & system integrity | Manage users & assign roles (`ADMIN`, `PLANNER`, `DISPATCHER`); import/reset GTFS feeds; configure depots, ML & SUMO settings; audit all Postgres & MongoDB logs; full access across all screens. | *(Full platform authority)* |
| **Transit Planner** | Timetable engineering, service levels & fleet blocking | Create/edit corridor schedule drafts (headways, layover recovery, service hours, target fleet); run mathematical feasibility & block checks; request reserve buses from depots; approve & publish plans to Live Ops. | Cannot alter user roles, modify SUMO speed/pause controls mid-shift, trigger road incidents, or override active dispatcher holds. |
| **Live Dispatcher** | Real-time corridor regulation, fleet swaps & incident response | Operate live simulation controls (Play/Pause, Speed `1x–20x`, Demand & Traffic scenarios); apply/release manual & CP-SAT holds; trigger corridor-targeted incidents & TraCI reroutes; promote `DEPOT_RESERVE` buses into `IN_SERVICE` or pull units to `MAINTENANCE`; run schedule adherence audits. | Cannot edit master GTFS timetables, publish permanent schedule plans, import feeds, or manage user accounts. |

---

## 2. User Experience & Visual Design

### Visual Identity & Theme
- **Aesthetic Direction**: Clean, high-precision operational control workspace preserving the existing Google AI Studio / Google Maps light-mode identity—never dark-themed or generic rounded-card clutter.
- **Color Palette & Tokens**:
  - *Primary Canvas*: `#F8FAFC` (`slate-50`) and pure crisp surface panels `#FFFFFF` (`white`) with subtle 1px hairline borders `#E2E8F0` (`slate-200`).
  - *Typography Ink*: Primary `#0F172A` (`slate-900`), secondary `#475569` (`slate-600`), muted `#64748B` (`slate-500`).
  - *Primary Brand Accent*: `#2563EB` (`blue-600`) reserved for active navigation indicators, primary CTAs, and active interactive controls.
  - *Semantic Telemetry States*: Always paired with text labels/icons—Nominal `#16A34A` (`emerald-600`), Warning/Holding `#D97706` (`amber-600`), Bunching/Incident `#DC2626` (`red-600`).
- **Typography & Tabular Discipline**:
  - *UI & Headings*: `Plus Jakarta Sans` (clean geometric legibility across dense tables and drawers).
  - *Telemetry, Clocks & Headways*: `JetBrains Mono` with strict `tabular-nums` so streaming speeds, stop ETAs, and countdowns never jitter horizontally.
- **Anti-Slop & Restraint**: Unboxed metadata separated by `·` or `/` instead of pill badge clutter; single-level flat elevation; no thick left accent stripes (`border-l-4`); no fake telemetry tickers or hardcoded scores.

### Layout & Separated Route Workspace
Every feature area now has its own dedicated URL route, code-split view module, and breadcrumb context inside a unified layout shell:

```
┌──────────────────────────────────────────────────────────────────────────────┐
│ TOP BAR (One-row 3-zone header: Brand / Active Route Breadcrumb / Auth+Live) │
├──────────────┬───────────────────────────────────────────────────────────────┤
│ COLLAPSIBLE  │  ROUTED PAGE VIEWPORT (React Router)                          │
│ LEFT SIDEBAR │                                                               │
│ (240px /     │  • /live         -> Map, Corridor Controls & Bus/Stop Drawers   │
│  64px rail)  │  • /fleet        -> Bus Registry, Depot Reserves & Status Swaps│
│              │  • /planning     -> Draft → Validate → Block → Publish Flow   │
│ [≡ Collapse] │  • /incidents    -> Corridor Blockage & Live TraCI Rerouting  │
│  • Live Map  │  • /analytics    -> Regularity KPIs & GTFS Adherence Audits   │
│  • Fleet     │  • /time-space   -> Interactive Distance-Time Trajectories    │
│  • Planning  │  • /ml           -> XGBoost ETA / Bunching & Live Calibration │
│  • Incidents │  • /studio       -> GTFS Loader, SUMO Bridge & MongoDB Audit  │
│  • Analytics │  • /admin        -> User RBAC, Depot Master & Action Logs     │
│  • Time-Space│                                                               │
│  • ML Engine │                                                               │
│  • GTFS/SUMO │                                                               │
│  • Admin     │                                                               │
└──────────────┴───────────────────────────────────────────────────────────────┘
```

### Key User Flows (End-to-End)
1. **Authentication & Role Landing**: User signs in via Google (Firebase Auth), synced atomically to PostgreSQL `users`. Navigation sidebar filters/locks restricted actions cleanly by role (`ADMIN`, `PLANNER`, `DISPATCHER`) with clear disabled states and role tooltips.
2. **Transit Planning 4-Phase Workflow (`/planning`)**:
   - **Phase 1 — Draft**: Planner edits corridor headway, layover minutes, service span (`start`–`end`), and target fleet count without mutating live operations.
   - **Phase 2 — Validate Feasibility**: System computes round-trip cycle time `(2 × oneWayRunMin + 2 × layoverMin)`, minimum required buses `ceil(cycleSec / headwaySec)`, and checks whether `assignedDepotFleet + reservePool >= minRequired`. Blocks publish with clear deficit diagnostics if infeasible.
   - **Phase 3 — Vehicle Block Assignment**: Planner maps concrete vehicle blocks (`BLK_L05_1..N`) to physical buses (`IN_SERVICE` or pulled from `DEPOT_RESERVE`), generating pull-out/pull-in deadheads and trip chains in `gtfs_trips` + `gtfs_stop_times`.
   - **Phase 4 — Publish to Live Ops & SUMO**: Atomic PostgreSQL transaction marks previous active plan `ARCHIVED`, sets new plan `PUBLISHED`, updates `vehicle_blocks` and `buses`, and dispatches live `traci:syncFleet` commands so SUMO spawns missing reserve buses, retires surplus vehicles cleanly at terminus/curb, and adjusts target headway spacing without simulation teleport jumps.
3. **Corridor Incident & Dynamic Rerouting (`/incidents` & `/live`)**:
   - Dispatcher selects an explicit Casablanca corridor segment (`BLVD_MOHAMMED_V`, `AV_HASAN_II`, `CORNICHE_AIN_DIAB`, `ZERKTOUNI`), incident type, and severity.
   - Backend records the incident in PostgreSQL, maps corridor edge IDs, throttles affected SUMO edges via `traci.edge.setMaxSpeed`, and computes detour edge chains (`traci.vehicle.setRoute`) for approaching buses when alternate connected edges exist—reflecting real delay buildup and detour paths on the map.

---

## 3. Key Product Decisions & Trade-Offs

- **Decision 1 — Modular Frontend Routing & State Architecture**
  - *Chosen Approach*: Split the monolithic root shell into `react-router-dom` routes backed by domain-scoped Zustand stores/hooks (simulation stream hook, auth/RBAC context, route-specific API fetchers).
  - *Why*: Eliminates the 1,100-line single-file bottleneck, gives deep-linkable URLs for every operational console, isolates re-renders so live 1Hz map telemetry does not re-render Planning or Admin forms, and makes each screen independently maintainable.
  - *Alternatives Considered*: Keeping query-param tabs in a single file—rejected because it violates separation of concerns and couples unrelated state.

- **Decision 2 — Dual-Engine Persistence (PostgreSQL Relational + MongoDB Event Store)**
  - *Chosen Approach*: Strict boundary between transactional/relational entities in **PostgreSQL** and append-only high-volume streams in **MongoDB**.
  - *Why*: Schedules, vehicle blocks, fleet ownership, user RBAC, and GTFS topology require ACID transactions and foreign-key integrity (PostgreSQL), while 96-bus frame snapshots, stop passage timestamps, ML prediction errors, and dispatcher audit events scale naturally as indexed time-series documents (MongoDB).
  - *Alternatives Considered*: Storing telemetry inside SQLite or Postgres JSONB—rejected because it violates the user's dual-database requirement and bloats transactional tables.

- **Decision 3 — Deterministic Micro-Simulation (Zero `Math.random()`)**
  - *Chosen Approach*: Replace all remaining `Math.random()` calls in passenger accumulation, turnaround load resets, and speed jitter with deterministic fractional accumulator state per stop (`stop.fractionalPaxAccumulator`), carried-over / schedule-scaled boarding demand, and deterministic IDM + SUMO edge physics.
  - *Why*: Reproducible scenarios allow valid A/B comparisons between `No Control`, `Fixed 60s`, `ML Equalizer`, and `CP-SAT` holding policies without synthetic noise skewing metrics.

- **Decision 4 — Unified API v1 Contract Across Node/Express & Spring Boot**
  - *Chosen Approach*: Define a versioned `/api/v1/*` contract implemented cleanly in Express (for AI Studio Cloud SQL + MongoDB runtime) and mirrored in Spring Boot controllers/entities (for Docker Compose deployment).
  - *Why*: Ensures zero drift between preview deployment and full Spring Boot microservices deployment.

---

## 4. Technical Architecture & Data Strategy

### System Architecture Diagram

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                     CLIENT (React 19 + Vite + React Router)                  │
│  /live  │  /fleet  │  /planning  │  /incidents  │  /analytics  │  /admin    │
│  • Firebase Google Sign-In (ID Token Bearer)  • WebSocket (/ws) Live Stream │
└───────────────────────────────┬──────────────────────────┬───────────────────┘
                                │ HTTPS /api/v1/* (Bearer) │ WS Telemetry
                                ▼                          ▼
┌──────────────────────────────────────────────────────────────────────────────┐
│              API GATEWAY & ORCHESTRATOR (Express / Spring Boot)              │
│  ┌─────────────────────┐  ┌──────────────────────┐  ┌─────────────────────┐ │
│  │ Auth & RBAC Guard   │  │ Planning & Blocking  │  │ Incident & Fleet    │ │
│  │ (Firebase + PG Role)│  │ Engine (4-Phase FSM) │  │ Dispatch Controller │ │
│  └──────────┬──────────┘  └──────────┬───────────┘  └──────────┬──────────┘ │
└─────────────┼────────────────────────┼─────────────────────────┼────────────┘
              │                        │                         │
   ┌──────────▼──────────┐  ┌──────────▼──────────┐   ┌─────────▼────────────┐
   │  POSTGRESQL (ACID)  │  │  MONGODB (Streams)  │   │  SUMO 1.15 + TraCI   │
   │  • users & roles    │  │  • bus_telemetry    │   │  (Python Bridge)     │
   │  • routes & stops   │  │  • stop_passages    │   │  • traci.vehicle.add │
   │  • dispatch_plans   │  │  • ml_eval_logs     │   │  • traci.vehicle.rm  │
   │  • vehicle_blocks   │  │  • audit_events     │   │  • setRoute / hold   │
   │  • buses & history  │  └─────────────────────┘   │  • edge.setMaxSpeed  │
   │  • gtfs_trips/times │                            └─────────┬────────────┘
   │  • incidents        │                                      │
   └─────────────────────┘                            ┌─────────▼────────────┐
                                                      │  XGBOOST & CP-SAT    │
                                                      │  • Live Link ETA     │
                                                      │  • Bunching Risk     │
                                                      │  • Holding Solver    │
                                                      └──────────────────────┘
```

### UML Class & Entity-Relationship Model

```
┌──────────────────┐       1..* ┌────────────────────────┐
│      users       │───────────▶│  bus_assignment_hist   │
├──────────────────┤            ├────────────────────────┤
│ PK id (serial)   │            │ PK id                  │
│ UQ uid (text)    │            │ FK bus_id              │
│    email         │            │ FK block_id (nullable) │
│    display_name  │            │ FK route_id            │
│    role (enum)   │            │    event_type          │
│ FK depot_id      │            │ FK changed_by_uid      │
└────────┬─────────┘            └───────────▲────────────┘
         │ creates / approves               │
         ▼                                  │ assigned to
┌──────────────────┐       1..* ┌───────────┴────────────┐       1..* ┌──────────────────┐
│  dispatch_plans  │───────────▶│     vehicle_blocks     │◀───────────│      buses       │
├──────────────────┤            ├────────────────────────┤            ├──────────────────┤
│ PK id (uuid)     │            │ PK id (uuid)           │            │ PK bus_id        │
│ FK route_id      │            │ FK plan_id             │            │ UQ fleet_code    │
│    version (int) │            │ FK route_id            │            │ FK depot_id      │
│    status (enum) │            │    block_code          │            │    status (enum) │
│    headway_sec   │            │ FK assigned_bus_id     │            │    capacity      │
│    layover_min   │            │    pull_out_sec        │            │    model         │
│    target_fleet  │            │    pull_in_sec         │            └────────┬─────────┘
└────────┬─────────┘            └───────────┬────────────┘                     │
         │ generates                        │ operates                         │ housed at
         ▼                                  ▼                                  ▼
┌──────────────────┐       1..* ┌────────────────────────┐            ┌──────────────────┐
│   gtfs_trips     │───────────▶│    gtfs_stop_times     │            │      depots      │
├──────────────────┤            ├────────────────────────┤            ├──────────────────┤
│ PK trip_id       │            │ PK (trip_id, seq)      │            │ PK depot_id      │
│ FK plan_id       │            │ FK stop_id             │            │    name, lat, lng│
│ FK block_id      │            │    arrival_time        │            └──────────────────┘
│ FK route_id      │            │    departure_time      │
└──────────────────┘            └────────────────────────┘
```

**PostgreSQL Master & Relational Tables**:
- `users`, `depots`, `routes`, `stops`, `route_directions`, `route_stops` (ordered stop graph per direction)
- `dispatch_plans` (versioned plans with `DRAFT | VALIDATED | APPROVED | PUBLISHED | ARCHIVED`)
- `vehicle_blocks` (operational link bridging scheduled trips to physical buses)
- `gtfs_trips`, `gtfs_stop_times`
- `buses`, `bus_assignment_history`
- `incidents` (active/resolved corridor events with target SUMO edge IDs & detour edge IDs)
- `simulation_runs`, `holding_events`

**MongoDB Time-Series & Event Collections**:
- `bus_telemetry`: `(runId, busId, routeId, blockId, direction, lat, lng, speedKmh, headwaySec, spacingM, passengerLoad, bunchingStatus, sumoEdgeId, recordedAt)` — indexed on `(runId, recordedAt)` and `(routeId, recordedAt)`.
- `stop_passage_events`: `(runId, routeId, stopId, busId, scheduledTimeSec, actualTimeSec, delaySec, boardingPax, alightingPax, recordedAt)`.
- `ml_prediction_audits`: `(routeId, busId, predictedEtaSec, actualEtaSec, absErrorSec, bunchingProb, modelSource, recordedAt)`.
- `operator_action_logs`: `(actorUid, actorRole, actionType, targetId, payload, outcome, recordedAt)`.

### UML State Diagram — Planning Lifecycle & Fleet Synchronization

```
  [Planner Creates/Edits]
           │
           ▼
     ┌───────────┐   Check Cycle Time, Min Fleet & Depot Availability
     │   DRAFT   │───────────────────────────────────────────────────┐
     └─────┬─────┘                                                   │
           │ Pass Feasibility                                        ▼ (Deficit / Conflict)
           ▼                                                  ┌─────────────┐
     ┌───────────┐   Auto-generate Vehicle Blocks &           │  INVALID /  │
     │ VALIDATED │── Map Available / Reserve Buses ──────────▶│ NEEDS FLEET │
     └─────┬─────┘                                            └─────────────┘
           │
           ▼
     ┌───────────┐   Publish Action (Tx: Archive prior plan,
     │ BLOCKED / │   Activate trips, Commit bus assignments,
     │ APPROVED  │── Dispatch traci:syncFleet to SUMO)
     └─────┬─────┘
           │
           ▼
     ┌───────────┐   Live SUMO spawns missing buses, retires
     │ PUBLISHED │   excess buses at curb/terminus, updates headway
     └───────────┘
```

### UML Sequence Diagram — Live Planning Publish & Fleet Sync to SUMO

```
Planner         Web UI           API Server         PostgreSQL       MongoDB         SUMO TraCI
   │               │                 │                  │               │                │
   │──Publish─────▶│ PUT /plans/pub ─▶│ (Verify RBAC)   │               │                │
   │               │                 │──BEGIN TX───────▶│               │                │
   │               │                 │  Archive old,    │               │                │
   │               │                 │  Publish plan,   │               │                │
   │               │                 │  Update blocks & │               │                │
   │               │                 │  bus assignments │               │                │
   │               │                 │◀─COMMIT──────────│               │                │
   │               │                 │──Log Audit──────────────────────▶│                │
   │               │                 │──traci:syncFleet (add/remove/re-space)───────────▶│
   │               │                 │                                  │  route.add /   │
   │               │                 │                                  │  vehicle.add / │
   │               │                 │                                  │  vehicle.remove│
   │               │◀──200 OK────────│◀──traci:frame (updated live fleet)────────────────│
   │◀─Live Map─────│                 │──Insert telemetry batch─────────▶│                │
```

### Clean Versioned API Surface (`/api/v1/*`)
- **Auth & Users**: `GET /api/v1/auth/me`, `GET /api/v1/admin/users`, `PATCH /api/v1/admin/users/:uid/role`
- **Network & GTFS**: `GET /api/v1/routes`, `POST /api/v1/gtfs/import`, `POST /api/v1/gtfs/reset`, `GET /api/v1/gtfs/export`
- **Fleet & Depots**: `GET /api/v1/fleet/buses`, `POST /api/v1/fleet/buses` (register new bus), `POST /api/v1/fleet/assign` (syncs Postgres + Simulator + live SUMO TraCI), `GET /api/v1/fleet/buses/:busId/history`
- **Planning & Blocking**: `GET /api/v1/planning/routes`, `GET /api/v1/planning/routes/:routeId`, `POST /api/v1/planning/routes/:routeId/draft`, `POST /api/v1/planning/plans/:planId/validate`, `PUT /api/v1/planning/plans/:planId/blocks`, `POST /api/v1/planning/plans/:planId/publish`, `POST /api/v1/planning/routes/:routeId/reset-default`
- **Incidents & Rerouting**: `GET /api/v1/incidents`, `POST /api/v1/incidents` (corridor-specific edge throttle + TraCI rerouting), `POST /api/v1/incidents/:id/resolve`
- **Simulation & AI Control**: `GET /api/v1/simulation/snapshot`, `POST /api/v1/simulation/commands`, `POST /api/v1/dispatch/optimize`, `GET /api/v1/sumo/status`, `POST /api/v1/sumo/start`, `POST /api/v1/sumo/stop`
- **Telemetry & Audits (MongoDB + Postgres)**: `GET /api/v1/telemetry/runs`, `GET /api/v1/telemetry/bus/:busId`, `GET /api/v1/telemetry/ml-audits`, `GET /api/v1/telemetry/audit-logs`, `GET /api/v1/telemetry/status`

---

## 5. Implementation Roadmap

1. **PostgreSQL & Auth Foundation**: Provision Cloud SQL PostgreSQL + Firebase Auth, create the normalized Drizzle ORM relational schema (users, depots, routes, stops, buses, dispatch plans, vehicle blocks, GTFS trips/stop-times, incidents, runs, holding events), and remove SQLite runtime dependencies.
2. **MongoDB Telemetry Integration**: Add MongoDB client layer (`MONGODB_URI`) for `bus_telemetry`, `stop_passage_events`, `ml_prediction_audits`, and `operator_action_logs`, mirrored identically with Spring Data MongoDB documents and exposed via `/api/v1/telemetry/*`.
3. **Zero-Fake Simulation & Live TraCI Fleet/Incident Coupling**: Remove `Math.random()` from simulation loops; extend the TraCI Python runner with live vehicle spawning (`traci.vehicle.add`), retirement (`traci.vehicle.remove`), block reassignment, and corridor-targeted incident edge throttling + detour routing (`traci.vehicle.setRoute`).
4. **Backend API v1 & 4-Phase Planning-to-Fleet Service**: Implement clean modular API routers with RBAC enforcement, deterministic schedule/block generation, depot reserve pooling, and atomic plan publishing synchronized across Postgres, MongoDB, Simulator, and SUMO.
5. **Frontend Multi-Route Refactoring & Shell**: Introduce `react-router-dom`, build the top-bar + collapsible left-sidebar layout shell preserving the light-mode visual identity, add Sign-In + role-aware UI guards, and split all views cleanly into dedicated routed pages (`/live`, `/fleet`, `/planning`, `/incidents`, `/analytics`, `/time-space`, `/ml`, `/studio`, `/admin`).
6. **Spring Boot Parity & Verification**: Align Spring Boot entities/repositories/controllers with the new tables and endpoints, then verify full-stack compilation, type-checking, API routes, RBAC enforcement, and live browser testing across all routes.
