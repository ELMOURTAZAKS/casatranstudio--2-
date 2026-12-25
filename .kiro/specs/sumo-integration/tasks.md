# Implementation Plan: SUMO Integration

## Overview

Implement the remaining gaps to make the SUMO integration fully operational: replace the stub `scripts/traci_mqtt_bridge.py` with a production-ready MQTT bridge, add Python unit tests for bridge helpers, verify and tighten the TypeScript command-propagation path, add `syncedScenario`/`syncedIntensity` population in `ingestTraciFrame()`, update the Studio page status panel, and write `docs/SUMO_INTEGRATION.md`. The embedded runner (`sumoRunner.ts`) and `run_live_sumo.py` are already complete and require only tests, not code changes.

## Tasks

- [ ] 1. Replace `scripts/traci_mqtt_bridge.py` stub with full MQTT+TraCI implementation
  - Delete the existing stub body (keep the module docstring skeleton).
  - Import helper functions from `run_live_sumo.py` as a module: `apply_scenario_edge_speeds`, `ensure_all_vehicles_active`, `add_or_reassign_vehicle`, `remove_vehicle_from_sumo`, `try_apply_sumo_hold`, `release_sumo_hold`, `maintain_active_holds_and_pending`, `collect_frame_vehicles`, `compute_loop_pacing`.
  - Add `argparse` arguments: `--ws`, `--cfg`, `--net`, `--fleet`, `--mqtt-host`, `--mqtt-port`, `--gui`, `--mode` (default `mqtt`).
  - Implement MQTT `on_connect`: subscribe to `transit/commands/control` (QoS 1), publish `{"type":"sumo:ready"}` to `transit/telemetry/snapshot`.
  - Implement MQTT `on_message`: dispatch all 15 `TraciOutgoingCommand` types by calling the imported helpers (same dispatch table as `run_live_sumo.py` command loop), updating `active_corridor_incidents` and `active_holds` state dicts.
  - Implement main loop: start SUMO via `traci.start()`, call `ensure_all_vehicles_active`, step SUMO, call `collect_frame_vehicles`, publish `{"type":"traci:frame", ...}` to `transit/telemetry/snapshot` on each tick.
  - Implement MQTT reconnect: catch `ConnectionRefusedError` and retry every 3 s without terminating.
  - In `--mode ws`, delegate to the WebSocket path using `websockets` (same logic as the generated `traci_bridge.py` in the export bundle).
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.12, 1.13, 1.14_

- [ ] 2. Add Python unit and property tests for bridge helpers
  - [ ] 2.1 Create `scripts/tests/__init__.py` and `scripts/tests/test_bridge_helpers.py`
    - Install `hypothesis` and `pytest` as test-only dependencies (document in `docs/SUMO_INTEGRATION.md`).
    - Write `conftest.py` that mocks the `traci` module so tests run without SUMO installed.
    - _Requirements: 1.6, 1.7, 1.8_
  - [ ]* 2.2 Write property test: speed scaling is always clamped to [1.2, 18.0] m/s
    - **Property 8: Speed scaling is always clamped to safe bounds**
    - Use `@given(st.floats(min_value=1.0, max_value=20.0), st.floats(min_value=0.65, max_value=1.8), st.sampled_from(['NORMAL_FLOW','DOWNTOWN_GRIDLOCK','RAIN_SLOWDOWN','CORRIDOR_INCIDENT','HUB_EVENT_SURGE']), st.sampled_from(['OFF_PEAK','MIDDAY','MORNING_PEAK','EVENING_SURGE']))`.
    - Call `apply_scenario_edge_speeds()` with a single-edge mock manifest.
    - Assert every `setMaxSpeed` call argument is in `[1.2, 18.0]`.
    - **Validates: Requirements 1.8**
  - [ ]* 2.3 Write property test: incident apply-then-resolve restores base speeds
    - **Property 9: Incident speed scale followed by resolve restores base speed**
    - Use `@given` over edge ID lists and speed scales.
    - Apply `traci:corridorIncident`, then `traci:resolveIncident`, then re-call `apply_scenario_edge_speeds()` with NORMAL_FLOW.
    - Assert resulting speeds equal a fresh NORMAL_FLOW application with no incidents.
    - **Validates: Requirements 1.6, 1.7**
  - [ ]* 2.4 Write property test: collect_frame_vehicles preserves all vehicle IDs
    - **Property 10: Vehicle frame mapping preserves all vehicle IDs**
    - Mock `traci.vehicle.getIDList()` with arbitrary lists of fleet code strings.
    - Assert `collect_frame_vehicles()` returns exactly as many entries as the mock list.
    - **Validates: Requirements 1.3**
  - [ ]* 2.5 Write example tests for hold dispatch
    - `try_apply_sumo_hold()` with vehicle absent from `getIDList()` → no TraCI calls.
    - `release_sumo_hold()` → `traci.vehicle.setSpeed(-1.0)` called.
    - **Validates: Requirements 1.4, 1.5**

- [ ] 3. Checkpoint — run Python tests
  - Ensure all pytest tests pass, ask the user if questions arise.

- [ ] 4. Add TypeScript unit and property tests for `generateSumoBundle()`
  - [ ] 4.1 Create `src/server/__tests__/sumoExporter.test.ts`
    - Set up Vitest + fast-check arbitraries for minimal `TransitRoute` and `SimulatedBus` objects (required fields only: `routeId`, `shortName`, `baseSpeedKmh`, `totalLengthMeters`, `stops: []`, `shape: []`; and for bus: `busId`, `fleetCode`, `routeId`, `direction`, `distanceAlongRouteMeters`).
    - _Requirements: 3.1, 3.2, 3.3_
  - [ ]* 4.2 Write property test: export bundle always contains all 12 required files
    - **Property 1: SUMO export bundle contains all required files**
    - Use `fc.array(routeArb, { minLength: 1, maxLength: 10 })`.
    - Assert the returned object keys include all 12 filenames defined in Requirement 3.1.
    - **Validates: Requirements 3.1**
  - [ ]* 4.3 Write property test: generated traci_bridge.py handles all command types
    - **Property 2: Generated traci_bridge.py handles all command types**
    - Use `fc.array(routeArb, { minLength: 1 })`.
    - Assert `bundle['traci_bridge.py']` contains all 15 command type strings.
    - **Validates: Requirements 3.2**
  - [ ]* 4.4 Write property test: fleet manifest contains all live buses
    - **Property 3: Fleet manifest round-trip — every live bus appears in export**
    - Use `fc.array(routeArb)` and `fc.array(busArb)` where each bus references a route in the route array.
    - Parse `JSON.parse(bundle['casabus_fleet.json'])`.
    - Assert every input bus `fleetCode` appears in `manifest.vehicles[].fleetCode`.
    - **Validates: Requirements 3.3**

- [ ] 5. Add TypeScript tests for simulator TraCI command propagation
  - [ ] 5.1 Create `src/server/__tests__/simulator.traci.test.ts`
    - Import `BusNetworkSimulator` and set up a minimal simulator instance with 2 routes and 4 buses.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 5.3, 5.7_
  - [ ]* 5.2 Write property test: applyHold in EXTERNAL_TRACI always enqueues traci:hold
    - **Property 4: applyHold in EXTERNAL_TRACI mode always enqueues traci:hold**
    - Use `fc.record({ busId: fc.string(), holdSec: fc.integer({ min: 10, max: 300 }) })`.
    - Call `simulator.onTraciConnected('test')` to enter EXTERNAL_TRACI mode.
    - Call `simulator.applyHold(busId, holdSec, 'MANUAL', 'test')`.
    - Assert `getPendingTraciCommands()` includes at least one `{type: 'traci:hold', fleetCode: ...}`.
    - **Validates: Requirements 4.1**
  - [ ]* 5.3 Write property test: incident apply-then-resolve enqueues both commands
    - **Property 5: Corridor incident apply-then-resolve round trip**
    - Use `fc.record({ incidentId: fc.string(), edgeIds: fc.array(fc.string(), { minLength: 1 }) })`.
    - Call `applyCorridorIncident()` then `resolveCorridorIncident()`.
    - Assert pending commands contain both `traci:corridorIncident` and `traci:resolveIncident` with matching IDs.
    - **Validates: Requirements 4.3, 4.4**
  - [ ]* 5.4 Write property test: TraCI connect/disconnect restores INTERNAL_PHYSICS
    - **Property 6: TraCI connect/disconnect restores INTERNAL_PHYSICS mode**
    - Use `fc.string()` for client addresses.
    - Assert after `onTraciConnected(addr)` then `onTraciDisconnected()`: `sourceMode === 'INTERNAL_PHYSICS'` and `traciStatus.connected === false`.
    - **Validates: Requirements 5.3**
  - [ ]* 5.5 Write property test: step() in EXTERNAL_TRACI does not move buses
    - **Property 7: EXTERNAL_TRACI mode prevents internal kinematics from moving buses**
    - Capture all `{lat, lng, distanceAlongRouteMeters}` for all buses before `step()`.
    - Call `simulator.step(0.5)` without calling `ingestTraciFrame()`.
    - Assert positions are unchanged.
    - **Validates: Requirements 5.7**

- [ ] 6. Checkpoint — run TypeScript tests
  - Ensure all Vitest tests pass, ask the user if questions arise.

- [ ] 7. Populate `syncedScenario` and `syncedIntensity` in `ingestTraciFrame()`
  - In `BusNetworkSimulator.ingestTraciFrame()`, after processing vehicle positions, read `payload.scenario` and `payload.intensity` from the frame.
  - If present, assign `this.traciStatus.syncedScenario = payload.scenario` and `this.traciStatus.syncedIntensity = payload.intensity`.
  - This populates the optional fields already typed in `TraciBridgeStatus` so the Studio page sync-warning badge has data to compare.
  - _Requirements: 7.9_

- [ ] 8. Update `GtfsSumoStudioView.tsx` Studio page panel
  - [ ] 8.1 Reduce TraCI status auto-refresh interval from 5 s to 3 s
    - Change the `setInterval` call in the `useEffect` that calls `fetchSumoStatus()` from `5000` to `3000`.
    - _Requirements: 7.8_
  - [ ] 8.2 Update source mode toggle labels
    - Change button label `'SUMO-Graph Engine'` to `'Internal Physics'`.
    - Change button label `'External SUMO TraCI'` to `traciStatus.connected ? \`SUMO TraCI (\${traciStatus.mappedVehicles} vehicles)\` : 'SUMO TraCI'`.
    - _Requirements: 7.1_
  - [ ] 8.3 Disable EXTERNAL_TRACI toggle when bridge is not connected
    - Add a `disabled` prop to the `EXTERNAL_TRACI` button that is `true` when `sourceMode !== 'EXTERNAL_TRACI'` and `!traciStatus.connected`.
    - Add a `title` tooltip "Connect SUMO TraCI bridge first" to the disabled button.
    - _Requirements: 7.4_
  - [ ] 8.4 Add "Scenario out of sync" warning badge
    - After the TraCI status row in the status panel, add a conditional `<div>` that renders when `traciStatus.syncedScenario` is defined and `traciStatus.syncedScenario !== snapshot.config.trafficScenario`.
    - Style: amber border, amber background, amber text, with an `AlertTriangle` icon.
    - Text: `Scenario out of sync: SUMO running \${traciStatus.syncedScenario}, console set to \${snapshot.config.trafficScenario}`.
    - _Requirements: 7.9_

- [ ] 9. Write `docs/SUMO_INTEGRATION.md`
  - Create the file at `docs/SUMO_INTEGRATION.md`.
  - Write sections in this order:
    1. **Overview** — what SUMO adds vs. the internal physics engine, when to use each mode.
    2. **Prerequisites** — SUMO 1.19+ install links; Python 3.11+; `pip install paho-mqtt sumolib websockets hypothesis pytest`.
    3. **Installation** — Linux (apt/snap), Windows (installer), macOS (Homebrew) SUMO install steps; `SUMO_HOME` and `PYTHONPATH` env vars.
    4. **Workflow** — numbered steps: (a) export bundle from Studio page, (b) unzip, (c) run `netconvert` command, (d) launch bridge script with correct args, (e) confirm Studio page shows "SUMO TraCI (N vehicles mapped)", (f) apply a hold from Dispatch page, (g) verify vehicle stops in `sumo-gui`.
    5. **File Reference** — table of all 12 files in the export bundle with purpose.
    6. **Command Reference** — table of all 15 `TraciOutgoingCommand` types with description and bridge behavior.
    7. **Mermaid sequence diagram** — full data flow from SUMO through bridge, Simulator Worker, MQTT, Orchestrator, ML, and Console (copy from design.md with minor adjustments).
    8. **Graceful fallback** — explain auto-switch on disconnect, how to verify active mode.
    9. **Troubleshooting** — at least 5 entries: `casabus.net.xml not found`, `traci module not found`, `MQTT broker unreachable`, `Vehicles not appearing in SUMO`, `Scenario out of sync badge appears`.
    10. **ML/Dispatch/Planning** — explain that all ML features (Segment ETA, Terminal ETA, bunching detection, CP-SAT holds) work identically in SUMO mode; holds issued from the Dispatch page reach SUMO physically.
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5_

- [ ] 10. Final checkpoint — run all tests
  - Ensure `vitest --run` passes all TypeScript tests and `pytest scripts/tests/` passes all Python tests, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster implementation; the bridge replacement (task 1) and Studio page changes (task 8) are the user-visible deliverables and should be prioritized.
- `run_live_sumo.py` is already production-ready. Tasks 2 and 5 add test coverage; they do not modify the script.
- No changes to Spring Boot, ML Service, PostgreSQL, or MongoDB are needed.
- The `EmbeddedSumoRunner.start()` method in `sumoRunner.ts` already captures netconvert stderr; task 2.1 verifies this with an integration test rather than changing the production code.
- Each task references specific requirements for traceability.
- Property tests are tagged: **Feature: sumo-integration, Property N: `<property text>`**

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1", "4.1", "5.1"] },
    { "id": 2, "tasks": ["2.2", "2.3", "2.4", "2.5"] },
    { "id": 3, "tasks": ["3"] },
    { "id": 4, "tasks": ["4.2", "4.3", "4.4", "5.2", "5.3", "5.4", "5.5"] },
    { "id": 5, "tasks": ["6"] },
    { "id": 6, "tasks": ["7", "8.1", "8.2", "8.3", "8.4", "9"] },
    { "id": 7, "tasks": ["10"] }
  ]
}
```
