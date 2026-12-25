# Design Document: SUMO Integration

## Overview

This document describes the technical design for making the Eclipse SUMO integration in Casatran Studio fully operational. The system already has substantial SUMO infrastructure — `src/server/sumoRunner.ts` (embedded runner), `src/server/sumoExporter.ts` (bundle generator), `scripts/run_live_sumo.py` (the production-grade embedded bridge), and the full `TraciOutgoingCommand` type union. The gaps are: (1) `scripts/traci_mqtt_bridge.py` is a stub that never calls TraCI, (2) the full command set (corridorIncident, resolveIncident) is handled in `run_live_sumo.py` but absent from `traci_mqtt_bridge.py`, (3) the Studio page status panel needs an auto-refresh loop and a sync-warning badge, and (4) there is no `docs/SUMO_INTEGRATION.md`. This design fills those gaps with minimal surface changes.

**Key principle:** The embedded path (`EmbeddedSumoRunner` → `run_live_sumo.py` → stdin/stdout) is already production-ready and handles all 15 `TraciOutgoingCommand` types. The standalone path (`traci_mqtt_bridge.py` → MQTT) is the only incomplete component and is the primary implementation target.

---

## Architecture

### Data Flow

```mermaid
sequenceDiagram
    participant UI as Operator Console
    participant Orch as Spring Orchestrator :8080
    participant MQTT as Mosquitto :1883
    participant SW as Simulator Worker :3001
    participant Sim as BusNetworkSimulator
    participant ML as ML Service :8000
    participant Bridge as traci_mqtt_bridge.py
    participant SUMO as SUMO Process

    Note over SW,Sim: Embedded mode (EmbeddedSumoRunner)
    SW->>Sim: EmbeddedSumoRunner.start()
    Sim->>SUMO: traci.start(casabus_traci.sumocfg)
    SUMO-->>Sim: sumo:ready (stdout JSON line)
    Sim->>Sim: onTraciConnected()
    
    loop Every 500 ms tick
        SW->>Sim: simulator.step()
        SUMO-->>Sim: traci:frame (stdout JSON line)
        Sim->>Sim: ingestTraciFrame()
        Sim->>ML: syncFastApiMl() batch predict
        ML-->>Sim: ETAs, bunching scores
        Sim->>MQTT: publishTelemetry() snapshot
        MQTT-->>Orch: TelemetryIngestionService
        Orch-->>UI: WebSocket broadcast
    end

    Note over Bridge,SUMO: Standalone MQTT bridge mode
    Bridge->>SUMO: traci.start(casabus_traci.sumocfg)
    Bridge->>MQTT: publish transit/telemetry/snapshot {sumo:ready}
    MQTT-->>SW: (ignored — SW uses /ws/traci path)

    UI->>Orch: POST /api/v1/control/hold
    Orch->>MQTT: publish transit/commands/control {traci:hold}
    MQTT-->>Bridge: on_message(traci:hold)
    Bridge->>SUMO: traci.vehicle.setStop()

    loop Every bridge tick
        SUMO-->>Bridge: vehicle positions via TraCI
        Bridge->>MQTT: publish transit/telemetry/snapshot {traci:frame}
    end
```

### Component Interaction (WebSocket bridge mode)

```mermaid
sequenceDiagram
    participant Bridge as traci_bridge.py (in ZIP)
    participant SW as Simulator Worker :3001 /ws/traci
    participant Sim as BusNetworkSimulator
    participant ML as ML Service :8000
    participant MQTT as Mosquitto :1883
    participant UI as Operator Console

    Bridge->>SW: WebSocket connect /ws/traci
    SW->>Sim: onTraciConnected(addr)
    Sim->>Sim: sourceMode = EXTERNAL_TRACI
    SW-->>Bridge: traci:syncConfig packet

    loop Every bridge tick
        Bridge->>SW: { type: traci:frame, vehicles: [...] }
        SW->>Sim: ingestTraciFrame(frame)
        SW->>Sim: getPendingTraciCommands()
        SW-->>Bridge: [traci:hold, traci:scenario, ...]
        Bridge->>SUMO: traci.vehicle.setStop() / setMaxSpeed()
        Sim->>ML: syncFastApiMl()
        Sim->>MQTT: publishTelemetry()
        MQTT-->>UI: snapshot broadcast
    end

    Bridge->>SW: WebSocket disconnect
    SW->>Sim: onTraciDisconnected()
    Sim->>Sim: sourceMode = INTERNAL_PHYSICS
```

### Mode State Machine

```mermaid
stateDiagram-v2
    [*] --> INTERNAL_PHYSICS: initial / boot
    INTERNAL_PHYSICS --> EXTERNAL_TRACI: onTraciConnected() OR operator sets EXTERNAL_TRACI
    EXTERNAL_TRACI --> INTERNAL_PHYSICS: onTraciDisconnected() OR operator sets INTERNAL_PHYSICS
    EXTERNAL_TRACI --> EXTERNAL_TRACI: ingestTraciFrame() advances vehicle positions
    INTERNAL_PHYSICS --> INTERNAL_PHYSICS: step() advances vehicle positions
```

---

## Components and Interfaces

### 1. `scripts/traci_mqtt_bridge.py` (replace stub)

The existing stub publishes heartbeats but never calls TraCI. It must be replaced with a full implementation that:
- Subscribes to `transit/commands/control` over MQTT
- Runs SUMO via `traci.start()`
- Steps SUMO and publishes `traci:frame` to `transit/telemetry/snapshot`
- Dispatches all `TraciOutgoingCommand` types by delegating to the same helper functions used in `run_live_sumo.py`

**Design decision:** Rather than duplicating the logic from `run_live_sumo.py`, the new `traci_mqtt_bridge.py` imports the helper functions from `run_live_sumo.py` as a module. If `run_live_sumo.py` is not on the Python path, it falls back to inlining the same function bodies. This avoids duplication without requiring a package installation.

**Command-line interface:**
```
python3 traci_mqtt_bridge.py
  --ws       ws://localhost:3000/ws/traci    (WebSocket endpoint for external bridge mode)
  --cfg      casabus_traci.sumocfg           (SUMO config file)
  --net      casabus.net.xml                 (compiled SUMO road network)
  --fleet    casabus_fleet.json              (fleet manifest from export)
  --mqtt-host 127.0.0.1                      (Mosquitto host)
  --mqtt-port 1883                           (Mosquitto port)
  --gui                                      (launch sumo-gui instead of sumo)
  --mode     mqtt|ws                         (default: mqtt; ws uses WebSocket instead of MQTT)
```

**MQTT mode behavior:**
1. Connect to Mosquitto; retry every 3 s on failure.
2. Subscribe to `transit/commands/control` (QoS 1).
3. Start SUMO via `traci.start()`.
4. Publish `{"type":"sumo:ready"}` to `transit/telemetry/snapshot`.
5. Main loop: step SUMO, collect vehicle frame, publish `{"type":"traci:frame", "vehicles":[...]}` to `transit/telemetry/snapshot`.
6. On each MQTT command message: dispatch via the same `apply_scenario_edge_speeds`, `try_apply_sumo_hold`, `release_sumo_hold`, `ensure_all_vehicles_active` helpers used in `run_live_sumo.py`.

**Key difference from `run_live_sumo.py`:** Uses MQTT publish/subscribe instead of WebSocket. The command dispatch logic and SUMO interaction are identical.

### 2. `src/server/sumoRunner.ts` — `EmbeddedSumoRunner`

Already complete. The two gaps to close:
- **netconvert error propagation**: Currently catches `execSync` errors generically. The design wraps the call to capture stderr separately and return it in `{ ok: false, message }`.
- **Corridor incident commands**: `EmbeddedSumoRunner.sendCommand()` already accepts any `TraciOutgoingCommand`. Callers (`server.ts` and `simulatorWorker.ts`) must invoke `sendCommand` after `getPendingTraciCommands()` returns `traci:corridorIncident` and `traci:resolveIncident` payloads. This is already wired — no code change needed in `sumoRunner.ts`, only a verification test.

### 3. `src/server/simulator.ts` — `BusNetworkSimulator`

Already handles:
- `enqueueTraciCommand()` on `applyHold()`, `releaseHold()`, `applyCorridorIncident()`, `resolveCorridorIncident()`
- `ingestTraciFrame()` updating positions
- `onTraciConnected()` / `onTraciDisconnected()` switching modes

The gap: when `ingestTraciFrame()` runs, it must recompute `forwardHeadwaySec`, `backwardHeadwaySec`, and `congestionIndex` using the same headway algorithms as the internal physics step. A verification test must confirm these fields are non-null in EXTERNAL_TRACI mode after a frame with ≥2 vehicles.

### 4. `src/server/sumoExporter.ts` — `generateSumoBundle()`

The generated `traci_bridge.py` (embedded inside the ZIP) already handles all 15 command types via WebSocket. No code changes needed. The design adds a verification test confirming all required command type strings appear in the generated `traci_bridge.py` text.

### 5. `src/components/GtfsSumoStudioView.tsx` — SUMO Status Panel

The existing panel shows TraCI status, source mode toggle, embedded SUMO status, and the WebSocket endpoint URL. The gaps:
- **Auto-refresh interval**: Currently 5 s. Reduce to 3 s for `traciStatus` to meet Requirement 7.8.
- **Sync-warning badge**: When `traciStatus.syncedScenario` exists and differs from `snapshot.config.trafficScenario`, render a yellow "Scenario out of sync" badge in the TraCI status row.
- **Disabled toggle state**: When `traciStatus.connected` is `false` and the operator selects `EXTERNAL_TRACI`, the toggle should revert and show a tooltip "Connect SUMO TraCI bridge first".
- **Source mode label**: The current labels are "SUMO-Graph Engine" and "External SUMO TraCI". Change to match Requirement 7.1: "Internal Physics" and "SUMO TraCI (N vehicles mapped)".

### 6. `docs/SUMO_INTEGRATION.md`

New file. Full guide covering installation, workflow, file reference, command reference, troubleshooting, and ML integration notes.

---

## Data Models

### `TraciBridgeStatus` (already in `src/shared/types.ts`)

```typescript
export interface TraciBridgeStatus {
  connected: boolean;
  clientAddress: string | null;
  lastHeartbeatIso: string | null;
  sumoStep: number;
  mappedVehicles: number;
  lastCommandAck: string | null;
  syncedScenario?: TrafficScenario;   // New: populated by ingestTraciFrame()
  syncedIntensity?: number;           // New: populated by ingestTraciFrame()
}
```

`syncedScenario` and `syncedIntensity` are already typed as optional fields. They need to be populated inside `BusNetworkSimulator.ingestTraciFrame()` when the incoming frame carries `scenario` and `intensity` fields.

### `HoldingEvent.mode` (already in `src/shared/types.ts`)

The `mode` union already includes `'TRACI'`. The design confirms this is emitted when `applyHold()` is called in `EXTERNAL_TRACI` mode.

### `traci:frame` JSON payload (bridge → Simulator Worker)

```json
{
  "type": "traci:frame",
  "step": 142,
  "scenario": "NORMAL_FLOW",
  "intensity": 1.0,
  "demandRegime": "MORNING_PEAK",
  "speedMultiplier": 2.0,
  "vehicles": [
    {
      "id": "L05-01",
      "routeId": "R_L05",
      "direction": "OUTBOUND",
      "lat": 33.5731,
      "lng": -7.5898,
      "speedKmh": 24.3,
      "bearing": 215.0,
      "distanceMeters": 1420.5,
      "roadId": "E_L05_S02",
      "laneIndex": 0,
      "isStopped": false
    }
  ]
}
```

### MQTT command payload (Orchestrator → bridge, `traci:corridorIncident`)

```json
{
  "type": "traci:corridorIncident",
  "incidentId": "INC-20240115-001",
  "edgeIds": ["E_L05_S03", "E_L05_S03_REV", "E_L06_S02"],
  "speedScale": 0.35,
  "routeIds": ["R_L05", "R_L06"]
}
```

---

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: SUMO export bundle contains all required files

*For any* set of `TransitRoute[]` passed to `generateSumoBundle()`, the returned record must contain every one of the twelve required filenames: `casabus.nod.xml`, `casabus.edg.xml`, `casabus.con.xml`, `casabus.rou.xml`, `casabus_traci.rou.xml`, `casabus.add.xml`, `casabus.sumocfg`, `casabus_traci.sumocfg`, `casabus_fleet.json`, `traci_bridge.py`, `build_and_run_sumo.sh`, `build_and_run_sumo.bat`.

**Validates: Requirements 3.1**

### Property 2: Generated traci_bridge.py handles all command types

*For any* set of `TransitRoute[]` passed to `generateSumoBundle()`, the `traci_bridge.py` string in the returned bundle must contain handler strings for all fifteen `TraciOutgoingCommand` types: `traci:syncConfig`, `traci:scenario`, `traci:intensity`, `traci:demand`, `traci:speed`, `traci:hold`, `traci:releaseHold`, `traci:dwell`, `traci:perturb`, `traci:corridorIncident`, `traci:resolveIncident`, `traci:addVehicle`, `traci:removeVehicle`, `traci:syncRouteFleet`, `traci:reset`.

**Validates: Requirements 3.2**

### Property 3: Fleet manifest round-trip — every live bus appears in export

*For any* set of `SimulatedBus[]` passed to `generateSumoBundle()`, every bus whose `routeId` has a corresponding entry in `routes[]` must appear in `casabus_fleet.json` vehicles array with matching `fleetCode` and `routeId`.

**Validates: Requirements 3.3**

### Property 4: applyHold in EXTERNAL_TRACI mode always enqueues traci:hold

*For any* bus currently in the simulator and any `holdSec` ≥ 0, calling `applyHold(busId, holdSec, 'MANUAL', reason)` while `sourceMode === 'EXTERNAL_TRACI'` must result in `getPendingTraciCommands()` returning at least one `traci:hold` command whose `fleetCode` matches the target bus.

**Validates: Requirements 4.1**

### Property 5: Corridor incident apply-then-resolve round trip

*For any* `incidentId` and `edgeIds[]`, calling `applyCorridorIncident()` followed immediately by `resolveCorridorIncident(incidentId)` must result in: (a) `getPendingTraciCommands()` including both a `traci:corridorIncident` and a `traci:resolveIncident` for that `incidentId`, and (b) `activeIncidentEdgesMap` being empty for that `incidentId` after resolve.

**Validates: Requirements 4.3, 4.4**

### Property 6: TraCI connect/disconnect restores INTERNAL_PHYSICS mode

*For any* simulator state, calling `onTraciConnected()` followed by `onTraciDisconnected()` must restore `sourceMode` to `'INTERNAL_PHYSICS'` and `traciStatus.connected` to `false`.

**Validates: Requirements 5.3**

### Property 7: EXTERNAL_TRACI mode prevents internal kinematics from moving buses

*For any* simulator state in `EXTERNAL_TRACI` mode with connected TraCI, calling `step()` must not change any bus's `lat`, `lng`, or `distanceAlongRouteMeters` unless `ingestTraciFrame()` has been called between the two observations.

**Validates: Requirements 5.7**

### Property 8: Speed scaling is always clamped to safe bounds

*For any* base speed `> 0`, any traffic scenario, any intensity in `[0.65, 1.8]`, and any demand regime, `apply_scenario_edge_speeds()` must produce a target speed in `[1.2, 18.0]` m/s for every edge.

**Validates: Requirements 1.8**

### Property 9: Incident speed scale followed by resolve restores base speed

*For any* route manifest and any incident (edgeIds, speedScale), applying `traci:corridorIncident` then `traci:resolveIncident` with the same `incidentId` and re-applying `apply_scenario_edge_speeds()` with NORMAL_FLOW scenario must yield the same target speeds as a fresh NORMAL_FLOW application with no incidents.

**Validates: Requirements 1.6, 1.7**

### Property 10: Vehicle frame mapping preserves all vehicle IDs

*For any* set of vehicles returned by `collect_frame_vehicles()`, the resulting list must contain exactly one entry per vehicle ID returned by `traci.vehicle.getIDList()`, with no duplicates and no omissions.

**Validates: Requirements 1.3**

---

## Error Handling

### Bridge startup failures

| Failure | Handling |
|---|---|
| `traci.start()` raises `TraCIException` | Log to stderr, exit with code 1 |
| `casabus.net.xml` not found | Log "Run netconvert first" to stderr, exit with code 1 |
| MQTT broker unreachable at startup | Log warning, start MQTT reconnect loop (3 s interval), continue SUMO simulation |
| `casabus_fleet.json` not found | Log warning, continue with empty fleet manifest (SUMO will have no vehicles) |

### Runtime failures

| Failure | Handling |
|---|---|
| `traci.vehicle.setStop()` raises (vehicle not in simulation) | Catch and ignore; log at DEBUG level |
| `traci.edge.setMaxSpeed()` raises (edge not in network) | Catch and ignore |
| MQTT publish fails | Log warning; continue stepping SUMO |
| WebSocket disconnects (traci_bridge.py in ws mode) | Log and exit; EmbeddedSumoRunner.onExit callback calls `simulator.onTraciDisconnected()` |

### EmbeddedSumoRunner failures

| Failure | Handling |
|---|---|
| `netconvert` not found | `start()` returns `{ ok: false, message: 'netconvert not found on PATH' }` |
| `netconvert` exits with error | `start()` returns `{ ok: false, message: '<captured stderr>' }` |
| `run_live_sumo.py` Python import error | Child process stderr propagated to `EmbeddedSumoRunner.lastError` |
| Child process exits unexpectedly | `onTraciDisconnected()` called; lastError set; running = false |

### Mode transition safety

- Mode switch from `EXTERNAL_TRACI` to `INTERNAL_PHYSICS` must never drop in-flight MQTT commands. The `pendingTraciCommands` queue is drained even after disconnect.
- If `sourceMode` is force-set to `INTERNAL_PHYSICS` by the operator while SUMO is still sending frames, `ingestTraciFrame()` checks `sourceMode` before updating positions and silently discards frames.

---

## Testing Strategy

### Approach

This feature spans TypeScript (simulator, exporter, runner) and Python (bridge scripts). Testing uses two frameworks:

- **TypeScript**: Vitest (already in project). Property-based tests use `fast-check`.
- **Python**: pytest + `unittest.mock`. Property-based tests use `hypothesis`.

### Unit and Property Tests

**TypeScript — `src/server/__tests__/sumoExporter.test.ts`**
- Property 1: `fc.array(routeArb)` → `generateSumoBundle()` → all 12 files present
- Property 2: `fc.array(routeArb)` → `generateSumoBundle()` → `traci_bridge.py` contains all 15 command strings
- Property 3: `fc.array(routeArb)`, `fc.array(busArb)` → `generateSumoBundle()` → fleet manifest completeness

**TypeScript — `src/server/__tests__/simulator.traci.test.ts`**
- Property 4: `fc.record({ busId, holdSec })` → `applyHold()` in EXTERNAL_TRACI → pending commands contain `traci:hold`
- Property 5: `fc.record({ incidentId, edgeIds })` → apply then resolve → pending commands + empty incident map
- Property 6: `onTraciConnected()` then `onTraciDisconnected()` → sourceMode === INTERNAL_PHYSICS
- Property 7: in EXTERNAL_TRACI mode, `step()` without `ingestTraciFrame()` → no position changes
- Example: `applyHold()` in INTERNAL_PHYSICS mode → no `traci:hold` in pending commands (hold still applied internally)

**Python — `scripts/tests/test_bridge_helpers.py`**
- Property 8: `@given(scenario, intensity, base_mps)` → `apply_scenario_edge_speeds()` → target speed in `[1.2, 18.0]`
- Property 9: apply incident → resolve incident → speeds equal base NORMAL_FLOW speeds
- Property 10: mock `traci.vehicle.getIDList()` with any list → `collect_frame_vehicles()` → exactly one entry per ID
- Example: `try_apply_sumo_hold()` with vehicle not in active IDs → no TraCI calls made
- Example: `release_sumo_hold()` → `traci.vehicle.setSpeed(-1.0)` called

### Integration Tests (single execution)

- `EmbeddedSumoRunner.start()` with mocked `execSync` and `spawn`: verify netconvert command flags
- `EmbeddedSumoRunner.start()` with `execSync` throwing: verify `{ ok: false }` returned
- Studio page: mock `traciStatus.syncedScenario !== config.trafficScenario` → "Scenario out of sync" badge renders

### End-to-end verification (manual)

The `docs/SUMO_INTEGRATION.md` documents a manual smoke test: export bundle → `netconvert` → launch bridge → verify Console shows "SUMO TraCI (N vehicles mapped)" → apply hold → confirm vehicle stops in `sumo-gui`.
