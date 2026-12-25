# Requirements Document

## Introduction

The SUMO Integration feature makes Eclipse SUMO microscopic traffic simulation fully operational in Casatran Studio. It replaces the stub `scripts/traci_mqtt_bridge.py` with a production-ready implementation, automates the `netconvert` network-build step, wires the complete command path from the Spring Boot Orchestrator through to SUMO (holds, incidents, perturbations), ensures all ML/dispatch/planning features work identically in SUMO mode, adds real-time source-mode status to the Studio page, and provides a comprehensive integration guide. When SUMO is not connected, the system falls back automatically to `INTERNAL_PHYSICS` mode with no degradation to operators.

## Glossary

- **SUMO**: Eclipse SUMO (Simulation of Urban MObility), an open-source microscopic traffic simulator run on the host machine.
- **TraCI**: Traffic Control Interface — the Python API that controls a live SUMO process (move vehicles, set speeds, apply stops).
- **TraCI Bridge**: The Python script (`scripts/run_live_sumo.py` or the generated `traci_bridge.py`) that runs SUMO via TraCI and streams vehicle frames over a WebSocket.
- **Simulator_Worker**: The Node.js/TypeScript process at `:3001` that owns `BusNetworkSimulator`, publishes MQTT telemetry, and hosts the `/ws/traci` WebSocket.
- **BusNetworkSimulator**: The TypeScript class in `src/server/simulator.ts` that runs physics or ingests TraCI frames.
- **INTERNAL_PHYSICS**: The default simulation mode where `BusNetworkSimulator` runs its own direction-aware kinematics.
- **EXTERNAL_TRACI**: The simulation mode where `BusNetworkSimulator` discards its own kinematics and uses vehicle positions streamed from SUMO via the TraCI Bridge.
- **EmbeddedSumoRunner**: The TypeScript class in `src/server/sumoRunner.ts` that spawns `run_live_sumo.py` as a child process and communicates over stdin/stdout JSON lines.
- **SUMO_Export_Bundle**: The ZIP file produced by `GET /api/sumo/export`, containing all XML scenario files plus `traci_bridge.py` and `casabus_fleet.json`.
- **netconvert**: SUMO tool that converts `.nod.xml` + `.edg.xml` + `.con.xml` to the binary `.net.xml` road network file.
- **Standalone_Bridge**: The file `scripts/traci_mqtt_bridge.py` — a standalone MQTT-to-TraCI bridge intended for external users who run SUMO separately and want it connected to the system without spawning it via `EmbeddedSumoRunner`.
- **Orchestrator**: The Spring Boot service at `:8080` that owns all `/api/v1` endpoints and publishes MQTT commands.
- **ML_Service**: The FastAPI service at `:8000` providing XGBoost Segment ETA, Terminal ETA, and CP-SAT holding optimization.
- **SUMO_Status_Panel**: The UI section in `StudioPage` / `GtfsSumoStudioView` that displays TraCI connection state and allows manual source-mode override.
- **holdingEvent**: A record in `BusNetworkSimulator` capturing that a hold was applied, its duration, and whether it was physical (TRACI mode) or logical only.
- **corridor_incident**: An operator-declared incident that reduces edge speeds on specific SUMO road segments.

---

## Requirements

### Requirement 1: Standalone MQTT-to-TraCI Bridge

**User Story:** As a developer or operator running SUMO independently on the host, I want a production-ready Python bridge script that connects SUMO to the Casatran Studio system via MQTT, so that I can run the full simulation pipeline without using the embedded runner.

#### Acceptance Criteria

1. THE Standalone_Bridge SHALL start a live SUMO process via `traci.start()` using the `casabus_traci.sumocfg` configuration file.
2. WHEN the Standalone_Bridge starts, THE Standalone_Bridge SHALL publish a `sumo:ready` heartbeat to the MQTT topic `transit/telemetry/snapshot` within 5 seconds of TraCI connection.
3. WHEN SUMO advances one or more simulation steps, THE Standalone_Bridge SHALL publish a `traci:frame` JSON payload to `transit/telemetry/snapshot` on every tick.
4. WHEN a command arrives on MQTT topic `transit/commands/control` with type `traci:hold`, THE Standalone_Bridge SHALL call `traci.vehicle.setStop()` on the target fleet code within the next simulation tick.
5. WHEN a command arrives with type `traci:releaseHold`, THE Standalone_Bridge SHALL call `traci.vehicle.resume()` on the target fleet code.
6. WHEN a command arrives with type `traci:corridorIncident`, THE Standalone_Bridge SHALL call `traci.edge.setMaxSpeed()` on each specified edge ID using the provided speed scale.
7. WHEN a command arrives with type `traci:resolveIncident`, THE Standalone_Bridge SHALL restore the base speed on edges belonging to that incident ID.
8. WHEN a command arrives with type `traci:scenario`, THE Standalone_Bridge SHALL apply scenario-appropriate speed scales to all route edges.
9. WHEN a command arrives with type `traci:perturb`, THE Standalone_Bridge SHALL slow the target vehicle to 0 m/s for the specified delay duration.
10. WHEN a command arrives with type `traci:reset`, THE Standalone_Bridge SHALL remove all vehicles from SUMO, reset the step counter to 0, and re-add all fleet vehicles from the manifest.
11. IF the MQTT broker is unreachable at startup, THEN THE Standalone_Bridge SHALL log a warning to stderr and retry connection every 3 seconds without terminating.
12. IF the SUMO process exits unexpectedly, THEN THE Standalone_Bridge SHALL log the exit code to stderr and terminate with a non-zero exit code.
13. THE Standalone_Bridge SHALL accept `--ws`, `--cfg`, `--net`, `--fleet`, `--mqtt-host`, `--mqtt-port`, and `--gui` command-line arguments.
14. WHERE the `--gui` flag is provided, THE Standalone_Bridge SHALL launch `sumo-gui` instead of headless `sumo`.

---

### Requirement 2: SUMO Network Build Automation

**User Story:** As a developer setting up SUMO for the first time, I want the netconvert step automated or clearly scripted, so that I can build `casabus.net.xml` without memorizing command-line flags.

#### Acceptance Criteria

1. THE SUMO_Export_Bundle SHALL include a shell script `build_and_run_sumo.sh` that runs `netconvert` with the correct flags to produce `casabus.net.xml` from the exported XML files.
2. THE SUMO_Export_Bundle SHALL include a Windows batch file `build_and_run_sumo.bat` with equivalent `netconvert` and bridge launch commands.
3. WHEN `EmbeddedSumoRunner.start()` is called, THE EmbeddedSumoRunner SHALL run `netconvert` automatically on the exported XML files before spawning the bridge process.
4. IF `netconvert` exits with a non-zero code during `EmbeddedSumoRunner.start()`, THEN THE EmbeddedSumoRunner SHALL return `{ ok: false, message: '<netconvert stderr>' }` and SHALL NOT spawn the bridge process.
5. THE `netconvert` invocation SHALL use flags: `--proj.utm=true`, `--junctions.join=true`, `--junctions.join-dist=25`, `--geometry.remove=false`, `--no-turnarounds.tls=false`.
6. WHEN `EmbeddedSumoRunner.start()` succeeds, THE EmbeddedSumoRunner SHALL write the generated `casabus.net.xml` to `data/sumo_runtime/` before launching `run_live_sumo.py`.

---

### Requirement 3: SUMO Export Bundle Completeness

**User Story:** As an operator who wants to run SUMO externally, I want the downloaded ZIP bundle to contain every file needed to build, run, and connect SUMO without additional configuration, so that I can follow a single self-contained workflow.

#### Acceptance Criteria

1. THE SUMO_Export_Bundle SHALL contain: `casabus.nod.xml`, `casabus.edg.xml`, `casabus.con.xml`, `casabus.rou.xml`, `casabus_traci.rou.xml`, `casabus.add.xml`, `casabus.sumocfg`, `casabus_traci.sumocfg`, `casabus_fleet.json`, `traci_bridge.py`, `build_and_run_sumo.sh`, `build_and_run_sumo.bat`.
2. THE `traci_bridge.py` inside the SUMO_Export_Bundle SHALL implement all TraCI commands defined in the `TraciOutgoingCommand` union type: `traci:syncConfig`, `traci:scenario`, `traci:intensity`, `traci:demand`, `traci:speed`, `traci:hold`, `traci:releaseHold`, `traci:dwell`, `traci:perturb`, `traci:corridorIncident`, `traci:resolveIncident`, `traci:addVehicle`, `traci:removeVehicle`, `traci:syncRouteFleet`, `traci:reset`.
3. THE `casabus_fleet.json` inside the SUMO_Export_Bundle SHALL reflect the live bus positions at the time of export, with each vehicle entry containing `busId`, `fleetCode`, `routeId`, `direction`, `sumoRouteId`, `initialEdgeId`, and `initialEdgePosM`.
4. WHEN routes are loaded or changed, THE SUMO_Export_Bundle SHALL reflect the current route set at the time the export endpoint is called.
5. THE `traci_bridge.py` inside the SUMO_Export_Bundle SHALL contain a module-level docstring describing installation prerequisites (SUMO 1.19+, Python 3.11+, paho-mqtt, sumolib, websockets) and example invocation.

---

### Requirement 4: Bidirectional Command Propagation (Hold and Incident)

**User Story:** As a dispatcher, I want holding and incident commands I issue through the console to physically stop vehicles in SUMO, so that the simulation accurately reflects my dispatch decisions.

#### Acceptance Criteria

1. WHEN `BusNetworkSimulator.applyHold(busId, holdSec, mode, reason)` is called while in `EXTERNAL_TRACI` mode, THE BusNetworkSimulator SHALL enqueue a `traci:hold` command with the fleet code and hold duration in `pendingTraciCommands`.
2. WHEN `BusNetworkSimulator.releaseHold(busId)` is called while in `EXTERNAL_TRACI` mode, THE BusNetworkSimulator SHALL enqueue a `traci:releaseHold` command in `pendingTraciCommands`.
3. WHEN `BusNetworkSimulator.applyCorridorIncident(routeIds, incidentId, edgeIds, speedScale, routeIds)` is called, THE BusNetworkSimulator SHALL enqueue a `traci:corridorIncident` command in `pendingTraciCommands`.
4. WHEN `BusNetworkSimulator.resolveCorridorIncident(incidentId)` is called, THE BusNetworkSimulator SHALL enqueue a `traci:resolveIncident` command in `pendingTraciCommands`.
5. WHEN `Simulator_Worker` calls `getPendingTraciCommands()`, THE Simulator_Worker SHALL send each command to all connected `/ws/traci` WebSocket clients within the same tick.
6. WHEN the TraCI Bridge receives a `traci:hold` command, THE TraCI Bridge SHALL execute `traci.vehicle.setStop()` on the matching fleet code, using lane position arithmetic to determine a safe stop position.
7. WHEN the TraCI Bridge receives a `traci:corridorIncident` command, THE TraCI Bridge SHALL update `active_corridor_incidents` and call `apply_scenario_edge_speeds()` to reflect the reduced speed on the affected edges.
8. WHEN the TraCI Bridge receives a `traci:resolveIncident` command, THE TraCI Bridge SHALL remove the incident from `active_corridor_incidents` and restore base speeds by calling `apply_scenario_edge_speeds()`.
9. WHEN a holding event is applied in EXTERNAL_TRACI mode, THE BusNetworkSimulator SHALL record the event in `holdingEvents` with `mode` set to `'TRACI'`.

---

### Requirement 5: Graceful Fallback and Mode Switching

**User Story:** As an operator, I want the system to continue working normally when SUMO is not connected, so that SUMO being unavailable never disrupts live dispatch operations.

#### Acceptance Criteria

1. WHEN no TraCI Bridge is connected to `/ws/traci`, THE BusNetworkSimulator SHALL operate in `INTERNAL_PHYSICS` mode and produce telemetry at the normal 500 ms tick rate.
2. WHEN a TraCI Bridge connects to `/ws/traci`, THE BusNetworkSimulator SHALL automatically switch to `EXTERNAL_TRACI` mode and begin ingesting position frames without requiring operator intervention.
3. WHEN the TraCI Bridge WebSocket disconnects, THE BusNetworkSimulator SHALL automatically switch back to `INTERNAL_PHYSICS` mode within one tick (≤500 ms).
4. WHEN source mode switches from `EXTERNAL_TRACI` to `INTERNAL_PHYSICS`, THE BusNetworkSimulator SHALL preserve the last known position of each bus as the starting position for internal physics.
5. WHEN an operator sets `sourceMode` to `INTERNAL_PHYSICS` via the Studio page toggle, THE BusNetworkSimulator SHALL ignore incoming TraCI frames until the operator re-enables `EXTERNAL_TRACI` or a new TraCI connection triggers auto-switch.
6. THE BusNetworkSimulator SHALL continue responding to all MQTT commands (hold, speed, demand, scenario) in both `INTERNAL_PHYSICS` and `EXTERNAL_TRACI` modes.
7. WHILE in `EXTERNAL_TRACI` mode, THE BusNetworkSimulator SHALL NOT advance vehicle positions via its own kinematics; position state SHALL come exclusively from `ingestTraciFrame()`.

---

### Requirement 6: ML Features in SUMO Mode

**User Story:** As an ML analyst, I want all ML predictions and dispatch optimizations to work identically regardless of which simulation source is active, so that SUMO mode does not reduce the value of the ML/dispatch tooling.

#### Acceptance Criteria

1. WHILE in `EXTERNAL_TRACI` mode, THE BusNetworkSimulator SHALL update `forwardHeadwaySec`, `backwardHeadwaySec`, `congestionIndex`, and `passengerLoad` per bus on every `ingestTraciFrame()` call, using the same algorithms as `INTERNAL_PHYSICS` mode.
2. WHEN `syncFastApiMl()` is called on the Simulator_Worker tick, THE Simulator_Worker SHALL send a batch prediction request to the ML_Service and apply returned ETAs and bunching probabilities regardless of `sourceMode`.
3. WHEN the ML_Service is unavailable and `sourceMode` is `EXTERNAL_TRACI`, THE BusNetworkSimulator SHALL fall back to the in-process XGBoost JSON-trees engine for ETA predictions.
4. THE `mlDiagnostics.engine` field in the snapshot SHALL accurately reflect `'FASTAPI_XGBOOST'` or `'XGBOOST_JSON_TREES'` in both `INTERNAL_PHYSICS` and `EXTERNAL_TRACI` modes.
5. WHEN the CP-SAT holding optimizer returns a recommended hold for a bus in `EXTERNAL_TRACI` mode, THE BusNetworkSimulator SHALL enqueue a `traci:hold` command to physically execute the hold in SUMO.
6. THE `bunchingStatus`, `bunchingProbability`, and `forwardHeadwaySec` fields in `SimulatedBus` SHALL be populated on every snapshot regardless of `sourceMode`.

---

### Requirement 7: Studio Page Source Mode Panel

**User Story:** As an operator, I want the Studio page to show me exactly which simulation source is active, how many SUMO vehicles are mapped, and when SUMO last sent a frame, so that I can confirm SUMO is working without opening logs.

#### Acceptance Criteria

1. THE SUMO_Status_Panel SHALL display the current `sourceMode` as either "Internal Physics" or "SUMO TraCI (N vehicles mapped)" where N is `traciStatus.mappedVehicles`.
2. WHEN `traciStatus.connected` is `true`, THE SUMO_Status_Panel SHALL display the WebSocket client address, the current SUMO step, and the ISO timestamp of the last heartbeat.
3. WHEN `traciStatus.connected` is `false`, THE SUMO_Status_Panel SHALL display "Waiting for TraCI client" and show the full WebSocket endpoint URL.
4. THE SUMO_Status_Panel SHALL contain a segmented toggle that lets operators manually force `INTERNAL_PHYSICS` or `EXTERNAL_TRACI` mode; the toggle SHALL be disabled when `traciStatus.connected` is `false` and `EXTERNAL_TRACI` is selected.
5. WHEN the EmbeddedSumoRunner status is polled at `/api/v1/sumo/status` and `installed` is `false`, THE SUMO_Status_Panel SHALL display "SUMO not installed — install Eclipse SUMO 1.19+ on this host."
6. WHEN the EmbeddedSumoRunner is `running`, THE SUMO_Status_Panel SHALL display the SUMO PID, active vehicle count, and a "Stop SUMO" button.
7. WHEN the "Stop SUMO" button is clicked, THE SUMO_Status_Panel SHALL POST to `/api/v1/sumo/stop` and update the displayed status within 2 seconds.
8. THE SUMO_Status_Panel SHALL auto-refresh `traciStatus` every 3 seconds while visible, without requiring a manual page reload.
9. WHEN `traciStatus.syncedScenario` differs from `snapshot.config.trafficScenario`, THE SUMO_Status_Panel SHALL display a "Scenario out of sync" warning badge.

---

### Requirement 8: Documentation

**User Story:** As a new developer or operator, I want a single reference document that covers everything needed to run SUMO with Casatran Studio, so that I can get it working without reading the source code.

#### Acceptance Criteria

1. THE system SHALL include a `docs/SUMO_INTEGRATION.md` file containing the following sections: Overview, Prerequisites, Installation (Linux, Windows, macOS), Workflow (export → build net → launch bridge → verify → switch back), File Reference (all files in the export bundle), Command Reference (all TraCI commands), Troubleshooting, and ML/Dispatch/Planning integration notes.
2. THE `docs/SUMO_INTEGRATION.md` SHALL document all required environment variables: `SUMO_HOME`, `PYTHONPATH`, and `MQTT_BROKER_URL`.
3. THE `docs/SUMO_INTEGRATION.md` SHALL include a Mermaid sequence diagram showing the full data flow from SUMO through the TraCI Bridge, Simulator Worker, MQTT, Orchestrator, ML Service, and Console UI.
4. THE `docs/SUMO_INTEGRATION.md` SHALL describe graceful fallback behavior and explain how to verify which mode is active.
5. THE `docs/SUMO_INTEGRATION.md` SHALL list at least five common error conditions with their causes and resolution steps.
