# API, WebSocket, and MQTT Contracts

## Canonical `/api/v1` Endpoint Matrix

Every Platform capability is exposed exclusively under the `/api/v1` prefix by the Orchestrator. The browser never calls any other path for business data.

### Authentication and Authorization Rules

- **Public**: `GET /api/v1/health`, `GET /api/v1/client-config`, the `/ws` WebSocket handshake.
- **Any authenticated role**: all read endpoints not listed under a specific role, plus `GET /api/v1/auth/me`, `POST /api/v1/predict/batch`, `POST /api/v1/dispatch/optimize` (preview mode).
- **DISPATCHER or ADMIN**: fleet mutations, incident mutations, simulation commands, SUMO start/stop, `POST /api/v1/dispatch/optimize` (apply mode).
- **PLANNER or ADMIN**: planning workflow, planning optimization, ML retrain.
- **ADMIN only**: GTFS import, GTFS reset, GTFS export, admin user reads and role updates, `DELETE /api/v1/telemetry/runs`.

Requests without a valid Firebase bearer token return `HTTP 401`. Requests with a valid token whose role is not permitted return `HTTP 403`. Both cases produce a JSON error body and no side effects. `HTTP 403` additionally writes a DENIED entry to `operator_action_logs`.

Requests to paths not in this matrix return `HTTP 404` with a JSON body naming the unsupported path:

```json
{ "error": "not_found", "status": 404, "path": "/api/v1/unknown-path" }
```

### Identity and Admin

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/auth/me` | Any authenticated | Resolved user record: `{ uid, email, role }` |
| `GET` | `/api/v1/admin/users` | ADMIN | Array of user records |
| `PATCH` | `/api/v1/admin/users/{uid}/role` | ADMIN | Updated user record; writes audit log |

### Health and Config

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | Public | `{ "status": "UP" }` |
| `GET` | `/api/v1/client-config` | Public | Frontend configuration (Google Maps key, feature flags) |

### Fleet

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/depots` | Authenticated | Array of depot records |
| `GET` | `/api/v1/fleet/buses` | Authenticated | Array of bus records |
| `GET` | `/api/v1/fleet/buses/{busId}` | Authenticated | Single bus record |
| `POST` | `/api/v1/fleet/buses` | ADMIN, DISPATCHER | Created bus record; writes audit log |
| `POST` | `/api/v1/fleet/assign` | ADMIN, DISPATCHER | Assignment confirmation; writes audit log |
| `GET` | `/api/v1/fleet/history/{busId}` | Authenticated | Array of assignment history records |

### Planning

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/planning/routes` | Authenticated | Array of route summaries |
| `GET` | `/api/v1/planning/routes/{routeId}` | Authenticated | Route detail with directions, stops, plans |
| `GET` | `/api/v1/planning/trips/{tripId}/stop-times` | Authenticated | Ordered stop times for a trip |
| `POST` | `/api/v1/planning/routes/{routeId}/draft` | PLANNER, ADMIN | Created plan at DRAFT status |
| `POST` | `/api/v1/planning/plans/{planId}/validate` | PLANNER, ADMIN | Plan advanced to VALIDATED status |
| `PUT` | `/api/v1/planning/plans/{planId}/blocks` | PLANNER, ADMIN | Vehicle blocks assigned; plan at BLOCKED status |
| `POST` | `/api/v1/planning/plans/{planId}/publish` | PLANNER, ADMIN | Plan activated; writes audit log; broadcasts to WebSocket |
| `POST` | `/api/v1/planning/routes/{routeId}/optimize` | PLANNER, ADMIN | Planning suggestion with provenance from ML Service |

#### Planning Suggestion Response Shape

```json
{
  "headway_min": 8,
  "layover_min": 6,
  "fleet_count": 5,
  "block_count": 5,
  "utilization_pct": 87.5,
  "estimated_daily_trips": 90,
  "rationale": "Human-readable explanation of the suggested parameters",
  "status": "OPTIMIZED",
  "solver": "OR_TOOLS_CP_SAT",
  "provenance": {
    "solver": "OR_TOOLS_CP_SAT",
    "fallback": false,
    "data_source": {
      "kind": "MONGODB",
      "label": "persisted MongoDB telemetry statistics",
      "fallback": false,
      "history_applied": true
    }
  }
}
```

When history is unavailable, `provenance.data_source.kind` is `"REQUEST_PARAMETERS"` and `provenance.data_source.fallback` is `true`.

### Prediction (ETA + Bunching)

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `POST` | `/api/v1/predict/batch` | Authenticated | Per-bus Segment ETA, Terminal ETA, bunching state, and Engine Provenance |

#### Batch Prediction Request

```json
{
  "buses": [
    {
      "bus_id": "BUS-01",
      "route_id": "L05",
      "direction": "OUTBOUND",
      "kinematic_base_sec": 45.0,
      "seg_dist_m": 320.0,
      "live_speed_mps": 7.2,
      "link_speed_mps": 8.0,
      "congestion_idx": 0.3,
      "demand_factor": 1.1,
      "progress_m": 1200.0,
      "next_stop_index": 3,
      "scheduled_headway_sec": 480,
      "observed_headway_sec": 220
    }
  ],
  "corridor_stops": {
    "L05": {
      "OUTBOUND": [
        { "stop_id": "S01", "segment_eta_sec": 45.0, "dwell_sec": 20.0 },
        { "stop_id": "S02", "segment_eta_sec": 38.0, "dwell_sec": 15.0 }
      ]
    }
  }
}
```

#### Batch Prediction Response Shape (per bus)

```json
{
  "bus_id": "BUS-01",
  "segment_eta_sec": 51.3,
  "terminal_eta_sec": 420.0,
  "remaining_stop_count": 7,
  "travel_component_sec": 310.0,
  "dwell_component_sec": 110.0,
  "bunching": {
    "source": "CORRIDOR_DETECTOR",
    "severity": "WARNING",
    "paired_bus_id": "BUS-02",
    "route_id": "L05",
    "direction": "OUTBOUND",
    "corridor_key": "L05|OUTBOUND",
    "physical_spacing_m": 95.5,
    "headway_ratio": 0.46,
    "headway_deviation_sec": -260
  },
  "provenance": {
    "engine": "FASTAPI_XGBOOST",
    "fallback": false,
    "eta_booster_loaded": true,
    "bunch_booster_loaded": true,
    "model_source": "XGBOOST_JSON_TREES",
    "training_source": "MONGODB"
  }
}
```

When XGBoost boosters are unloaded, `provenance.engine` is `"KINEMATIC_FALLBACK"` and `provenance.fallback` is `true`.

### Dispatch (Holding Optimization)

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `POST` | `/api/v1/dispatch/optimize` | Authenticated (preview); DISPATCHER or ADMIN (apply) | Holding decisions with per-bus hold seconds, target stop, and expected post-hold headway |

The request body includes `"apply": false` for preview mode (decisions returned, nothing dispatched) or `"apply": true` for apply mode (decisions dispatched as MQTT `control:applyHold` commands and persisted as `holding_events`).

```json
{
  "routeId": "L05",
  "direction": "OUTBOUND",
  "apply": true,
  "buses": [
    {
      "bus_id": "BUS-01",
      "scheduled_headway_sec": 480,
      "current_headway_sec": 190,
      "passenger_load": 35,
      "waiting_passengers": 12,
      "next_stop_id": "S04",
      "next_stop_name": "Avenue Mohammed V"
    }
  ]
}
```

Apply mode response includes `"mode": "APPLY"`, `"applied": true`, and `"appliedCount"`. When the ML Service returns a fallback solver result, apply mode is blocked unless the request includes `"forceApplyFallback": true`, and the response explains the block in `applyBlockedReason`.

#### Holding Decision Shape

```json
{
  "bus_id": "BUS-02",
  "recommended_hold_sec": 35,
  "target_stop_id": "S04",
  "target_stop_name": "Avenue Mohammed V",
  "expected_post_hold_headway_sec": 440,
  "corridor_id": "L05:OUTBOUND",
  "applied": true
}
```

The corridor leader always has `recommended_hold_sec: 0`.

### Incidents

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/incidents` | Authenticated | Array of incident records |
| `POST` | `/api/v1/incidents` | DISPATCHER, ADMIN | Created incident; writes audit log |
| `POST` | `/api/v1/incidents/{incidentId}/resolve` | DISPATCHER, ADMIN | Resolved incident; writes audit log |

### Simulation

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/simulation/snapshot` | Authenticated | Latest live network snapshot; `HTTP 503` with JSON reason if no snapshot has arrived |
| `POST` | `/api/v1/simulation/commands` | DISPATCHER, ADMIN | Command acknowledgment; published to MQTT |

### Simulator Control

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/sumo/status` | Authenticated | Simulator status |
| `POST` | `/api/v1/sumo/start` | DISPATCHER, ADMIN | Start confirmation |
| `POST` | `/api/v1/sumo/stop` | DISPATCHER, ADMIN | Stop confirmation |
| `GET` | `/api/v1/sumo/export` | DISPATCHER, ADMIN | SUMO scenario export (proxied from Simulator Worker) |

### GTFS

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `POST` | `/api/v1/gtfs/import` | ADMIN | Import counts + `authoritativeSource: "RELATIONAL_STORE"` |
| `POST` | `/api/v1/gtfs/reset-casablanca` | ADMIN | Reset counts + `authoritativeSource: "RELATIONAL_STORE"` |
| `GET` | `/api/v1/gtfs/export` | ADMIN | GTFS zip rendered from persisted relational state |

GTFS import failures return `HTTP 422`:

```json
{
  "error": "gtfs_ingestion_failed",
  "status": 422,
  "file": "trips.txt",
  "record": "trip_id=T999",
  "reason": "referenced route_id R999 does not exist",
  "rolledBack": true
}
```

### Telemetry History

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/telemetry/status` | Authenticated | Honest health report (see below) |
| `GET` | `/api/v1/telemetry/runs` | Authenticated | Last 20 simulation runs with per-corridor KPIs |
| `GET` | `/api/v1/telemetry/runs/{runId}/telemetry` | Authenticated | Telemetry frames for a run |
| `GET` | `/api/v1/telemetry/bus/{busId}` | Authenticated | Last 80 telemetry samples for a bus |
| `GET` | `/api/v1/telemetry/holdings` | Authenticated | Last 50 holding events |
| `GET` | `/api/v1/telemetry/audit-logs` | Authenticated | Last 60 operator action log entries |
| `DELETE` | `/api/v1/telemetry/runs` | ADMIN | Clears all runs and telemetry; writes audit log |

#### Telemetry Status Response Shape

```json
{
  "springConnected": true,
  "broadcasting": true,
  "lastSnapshotAt": "2024-01-15T14:32:10.000Z",
  "relationalStore": {
    "connected": true,
    "database": "PostgreSQL",
    "runsCount": 42,
    "holdingEventsCount": 180,
    "error": null
  },
  "telemetryStore": {
    "configured": true,
    "connected": true,
    "error": null,
    "collections": {
      "busTelemetry": 15200,
      "stopPassages": 4800,
      "mlPredictionAudits": 3200,
      "operatorActionLogs": 95
    },
    "collectionCounts": {
      "busTelemetry": 15200,
      "stopPassages": 4800,
      "mlPredictionAudits": 3200,
      "mlAudits": 3200,
      "operatorActionLogs": 95
    }
  }
}
```

When MongoDB is disconnected, `broadcasting` remains `true` (live WebSocket fan-out is never interrupted by a Telemetry Store outage), `telemetryStore.connected` is `false`, and `telemetryStore.error` explains the failure.

### ML

| Method | Path | Role | Response |
| --- | --- | --- | --- |
| `GET` | `/api/v1/ml/status` | Authenticated | Model load state, training source, booster metadata, Engine Provenance |
| `POST` | `/api/v1/ml/retrain` | PLANNER, ADMIN | Retrain result with training source, sample counts, and Engine Provenance |

---

## 401 and 403 Behavior

### HTTP 401 — Missing or Invalid Token

Returned by the Spring Security filter chain before any business logic runs. No side effects (no audit log entry, no database writes).

```json
{ "error": "unauthorized", "status": 401, "message": "Bearer token missing or invalid" }
```

### HTTP 403 — Insufficient Role

Returned by `SecurityConfig`'s `JsonAccessDeniedHandler` after token verification succeeds but the resolved role is not permitted for the requested operation. A DENIED audit entry is written to `operator_action_logs`.

```json
{ "error": "forbidden", "status": 403, "message": "insufficient_role", "uid": "firebase-uid-abc" }
```

DispatchController's apply-mode role re-check produces the same shape:

```json
{ "error": "forbidden", "status": 403, "message": "insufficient_role", "uid": "firebase-uid-abc" }
```

---

## Audit Logging

Every authorized mutation writes a document to `operator_action_logs` in MongoDB with the following fields:

```json
{
  "actorUid": "firebase-uid-abc",
  "actorEmail": "operator@casatran.ma",
  "actorRole": "DISPATCHER",
  "actionType": "CPSAT_OPTIMIZE_APPLY",
  "targetId": "L05:OUTBOUND",
  "endpoint": "/api/v1/dispatch/optimize",
  "details": { "appliedDecisions": 2, "corridorsSolved": 1, "anchorStopIds": "S04,S06" },
  "recordedAt": "2024-01-15T14:32:10.000Z"
}
```

RBAC denials write a DENIED variant with `actionType` derived from the HTTP method and path.

---

## WebSocket Contract

The Orchestrator exposes a read-only broadcast WebSocket at `/ws`. The Operator Console connects once and receives live server-push messages.

### Message Format

```json
{
  "type": "SNAPSHOT",
  "payload": { ... }
}
```

### Message Types

| Type | Trigger | Payload |
| --- | --- | --- |
| `SNAPSHOT` | Each `transit/telemetry/snapshot` message arrives | Full network state: buses with positions, speeds, headways, Segment ETA, Terminal ETA, bunching state, corridor KPIs |
| `HOLDING_APPLIED` | CP-SAT holding dispatched in apply mode | Applied holding event with bus id, stop id, hold seconds |

The browser sends no messages on this channel; all mutations use authenticated REST endpoints.

---

## MQTT Message Schemas

### `transit/telemetry/snapshot`

High-frequency (500 ms) live network state published by the Simulator Worker.

```json
{
  "simTimeSec": 3600,
  "buses": [
    {
      "busId": "BUS-01",
      "routeId": "L05",
      "direction": "OUTBOUND",
      "corridor_key": "L05|OUTBOUND",
      "lat": 33.5731,
      "lng": -7.5898,
      "speedKmh": 26.0,
      "forwardHeadwaySec": 190,
      "physicalSpacingMeters": 95,
      "bunchingStatus": "WARNING",
      "passengerLoad": 35,
      "nextStopIndex": 3,
      "predictions": {
        "nextStopEtaSec": 51,
        "terminalEtaSec": 420
      }
    }
  ],
  "routes": [ ... ],
  "config": { "simTimeSec": 3600 }
}
```

### `transit/telemetry/stop_passage`

Published by the Simulator Worker when a bus departs a stop.

```json
{
  "busId": "BUS-01",
  "routeId": "L05",
  "direction": "OUTBOUND",
  "stopId": "S04",
  "stopName": "Avenue Mohammed V",
  "runId": "run-uuid-abc",
  "simTimeSec": 3610,
  "actualTravelSec": 53,
  "kinematicBaseSec": 45,
  "dwellSec": 18,
  "waitingPassengers": 12,
  "congestionIdx": 0.3
}
```

Consumed by `TelemetryIngestionService` and persisted to `stop_passage_events` in MongoDB.

### `transit/telemetry/ml_audit`

Published by the Simulator Worker after actual stop arrival, once predicted-vs-actual comparison is possible.

```json
{
  "busId": "BUS-01",
  "routeId": "L05",
  "direction": "OUTBOUND",
  "stopId": "S04",
  "runId": "run-uuid-abc",
  "simTimeSec": 3610,
  "predictedSegmentEtaSec": 51,
  "actualSegmentEtaSec": 53,
  "predictedTerminalEtaSec": 420,
  "actualTerminalEtaSec": 418,
  "engine": "FASTAPI_XGBOOST"
}
```

Consumed by `TelemetryIngestionService` and persisted to `ml_prediction_audits` in MongoDB.

### `transit/commands/control`

Published by the Orchestrator's `SimulationCommandService` to the Simulator Worker.

```json
{
  "type": "control:applyHold",
  "busId": "BUS-02",
  "holdSec": 35,
  "targetStopId": "S04"
}
```

Other command types: `sim:setRunning`, `control:releaseHold`, `control:setAutoEqualize`, `sim:perturb`, fleet-sync commands.

---

## Deprecated / Removed Aliases

The following unversioned paths existed in earlier versions of both the Orchestrator and the Preview Runtime. They have been removed and no longer resolve. Any request to these paths returns `HTTP 404`.

| Removed path | Replacement |
| --- | --- |
| `GET /api/simulation/snapshot` | `GET /api/v1/simulation/snapshot` |
| `POST /api/simulation/commands` | `POST /api/v1/simulation/commands` |
| `POST /api/dispatch/optimize` | `POST /api/v1/dispatch/optimize` |
| `GET /api/ml/status` | `GET /api/v1/ml/status` |
| `POST /api/ml/retrain` | `POST /api/v1/ml/retrain` |
| `GET /api/telemetry/status` | `GET /api/v1/telemetry/status` |
| `GET /api/telemetry/runs` | `GET /api/v1/telemetry/runs` |
| `DELETE /api/telemetry/runs` | `DELETE /api/v1/telemetry/runs` |
| `GET /api/planning/routes` | `GET /api/v1/planning/routes` |
| `POST /api/gtfs/import` | `POST /api/v1/gtfs/import` |
| `POST /api/gtfs/reset-casablanca` | `POST /api/v1/gtfs/reset-casablanca` |
| `GET /api/sumo/status` | `GET /api/v1/sumo/status` |

### Simulator-Scoped Exceptions

These paths route to the Simulator Worker through Nginx and are **not** served by the Orchestrator. They are intentionally outside the `/api/v1` prefix and have no Orchestrator equivalent:

| Path | Served by | Purpose |
| --- | --- | --- |
| `GET /api/gtfs/export` | Simulator Worker | SUMO-formatted GTFS export for simulator scenarios |
| `GET /api/gtfs/*` | Simulator Worker | GTFS file serving for SUMO |
| `GET /api/sumo/export` | Simulator Worker | SUMO scenario archive |
| `WS /ws/traci` | Simulator Worker | Bidirectional SUMO TraCI bridge |

---

## Frontend Endpoint Resolution (`src/lib/apiConfig.ts`)

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `VITE_API_BASE_URL` | `""` (same origin) | Set to `http://localhost:8080` to point the browser at a local Orchestrator |
| `VITE_WS_URL` | Derived from `VITE_API_BASE_URL` or current host `/ws` | Explicit WebSocket URL override |
| `VITE_PROXY_TO_SPRING_URL` | Unset | Vite dev-server proxy target that routes `/api` and `/ws` to the Orchestrator during `npm run dev` |

All frontend call sites use `/api/v1` paths. A CI check (`scripts/check-api-paths.sh`) fails the build if any `src/` file outside the documented simulator-scoped exceptions references a non-`/api/v1` API path.
