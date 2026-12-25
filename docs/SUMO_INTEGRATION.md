# SUMO Integration Guide

Casatran Studio can drive vehicle positions from a live [Eclipse SUMO](https://sumo.dlr.de) microscopic traffic simulation instead of its built-in physics engine. This document covers everything needed to get SUMO running, wire it to the system, and understand what changes (and what does not) when it is active.

---

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Prerequisites](#prerequisites)
4. [Installation](#installation)
5. [Step-by-step Workflow](#step-by-step-workflow)
6. [What Works in SUMO Mode](#what-works-in-sumo-mode)
7. [File Reference](#file-reference)
8. [Command Reference](#command-reference)
9. [Switching Back to Internal Physics](#switching-back-to-internal-physics)
10. [Graceful Fallback](#graceful-fallback)
11. [Troubleshooting](#troubleshooting)
12. [ML, Dispatch, and Planning Integration](#ml-dispatch-and-planning-integration)

---

## Overview

### Two simulation modes

Casatran Studio always has a running simulation. By default it uses the **Internal Physics** engine — a direction-aware kinematic model built into `BusNetworkSimulator` that runs entirely inside the Node.js Simulator Worker. No external process is needed and the system degrades gracefully to this mode whenever SUMO is unavailable.

**SUMO TraCI mode** replaces the kinematic engine with position frames streamed from a live Eclipse SUMO microscopic traffic simulation. SUMO models individual vehicle behaviour, intersection queueing, lane changes, and realistic speed variation at the edge level. When connected, `BusNetworkSimulator` discards its own position arithmetic and instead ingests `traci:frame` payloads from the bridge.

### When to use each mode

| Situation | Recommended mode |
|---|---|
| Development, staging, CI | Internal Physics (no external dependency) |
| Operator training with realistic traffic | SUMO TraCI |
| Demonstrating bunching response to real gridlock | SUMO TraCI |
| Running on a server without SUMO installed | Internal Physics |
| Accuracy validation of ML predictions | SUMO TraCI |

**SUMO is entirely optional.** Every operator feature — holds, incident overlays, CP-SAT dispatch, ML ETAs, Planning — works identically in both modes. If the SUMO bridge disconnects mid-session, the system falls back to Internal Physics within one tick (≤ 500 ms) with no operator intervention.

---

## Architecture

### Full data-flow sequence

```mermaid
sequenceDiagram
    participant SUMO as SUMO Process
    participant Bridge as traci_mqtt_bridge.py
    participant SW as Simulator Worker :3001<br/>(/ws/traci)
    participant Sim as BusNetworkSimulator
    participant ML as ML Service :8000
    participant MQTT as Mosquitto :1883
    participant Orch as Spring Orchestrator :8080
    participant UI as Operator Console

    Bridge->>SUMO: traci.start(casabus_traci.sumocfg)
    SUMO-->>Bridge: TraCI connection established

    Bridge->>SW: WebSocket connect /ws/traci
    SW->>Sim: onTraciConnected(addr)
    Sim->>Sim: sourceMode = EXTERNAL_TRACI

    SW-->>Bridge: traci:syncConfig (current scenario + intensity)

    loop Every bridge tick (~500 ms)
        Bridge->>SUMO: traci.simulationStep()
        SUMO-->>Bridge: vehicle positions via TraCI API
        Bridge->>SW: { type: traci:frame, vehicles: [...] }
        SW->>Sim: ingestTraciFrame(frame)
        Sim->>Sim: update positions, headways, congestionIndex
        SW->>Sim: getPendingTraciCommands()
        SW-->>Bridge: [traci:hold, traci:scenario, ...]
        Bridge->>SUMO: setStop() / setMaxSpeed() / …
        Sim->>ML: syncFastApiMl() batch predict
        ML-->>Sim: ETAs, bunching scores
        Sim->>MQTT: publishTelemetry() snapshot
        MQTT-->>Orch: TelemetryIngestionService
        Orch-->>UI: WebSocket broadcast
    end

    Bridge->>SW: WebSocket disconnect
    SW->>Sim: onTraciDisconnected()
    Sim->>Sim: sourceMode = INTERNAL_PHYSICS
```

### What is downstream of MQTT

Everything downstream of the MQTT publish step — the Spring Orchestrator, ML Service, Planning page, Dispatch page, Analytics, Console map — sees no difference between Internal Physics and SUMO TraCI. The telemetry snapshot format is identical. All features work in both modes.

### Embedded runner vs. standalone bridge

There are two ways to run SUMO with Casatran Studio:

| Path | What runs SUMO | When to use |
|---|---|---|
| **Embedded** (`EmbeddedSumoRunner`) | Node.js spawns `run_live_sumo.py` as a child process | Studio "Start SUMO" button; SUMO must be installed on the same host as the Simulator Worker |
| **Standalone** (`traci_mqtt_bridge.py`) | You run the bridge script manually | SUMO on a different machine; external workflow; debugging with `sumo-gui` |

Both paths produce identical `traci:frame` output and handle all 15 TraCI command types.

---

## Prerequisites

### System requirements

| Requirement | Minimum version | Notes |
|---|---|---|
| Eclipse SUMO | 1.19 | Provides the `traci` and `sumolib` Python packages |
| Python | 3.11 | Required by both bridge scripts |
| `paho-mqtt` | 1.6 | MQTT transport (standalone bridge) |
| `websockets` | 12.0 | WebSocket transport (standalone bridge) |
| Node.js | 20 LTS | Simulator Worker |

### Python packages

```bash
pip install -r scripts/requirements.txt
```

For running the Python test suite:

```bash
pip install pytest hypothesis
```

### Environment variables

| Variable | Required | Description |
|---|---|---|
| `SUMO_HOME` | **Yes** | Path to your SUMO installation root, e.g. `/usr/share/sumo` |
| `PYTHONPATH` | **Yes** | Must include `$SUMO_HOME/tools` for `traci`/`sumolib` imports |
| `SUMO_TOOLS` | Optional | Overrides the tools subdirectory; defaults to `$SUMO_HOME/tools` |
| `MQTT_HOST` | Optional | Overrides `--mqtt-host`; default `127.0.0.1` |
| `MQTT_PORT` | Optional | Overrides `--mqtt-port`; default `1883` |
| `MQTT_BROKER_URL` | Optional | Used by the Simulator Worker for its own MQTT connection; not read by the bridge script |

---

## Installation

### Linux (Ubuntu / Debian)

```bash
sudo add-apt-repository ppa:sumo/stable
sudo apt-get update
sudo apt-get install sumo sumo-tools sumo-doc
```

For RHEL / Fedora / CentOS:

```bash
sudo dnf install sumo sumo-tools
```

After installation, set environment variables. Add these to your `~/.bashrc` or `~/.profile`:

```bash
export SUMO_HOME=/usr/share/sumo
export PYTHONPATH=$PYTHONPATH:$SUMO_HOME/tools
```

Reload your shell or run `source ~/.bashrc`. Verify:

```bash
sumo --version
python3 -c "import traci; print('traci OK')"
```

### Windows

1. Download the installer from [sumo.dlr.de/docs/Downloads.php](https://sumo.dlr.de/docs/Downloads.php) and run it.
2. Add `%SUMO_HOME%\bin` to your `PATH` (the installer offers to do this).
3. Set environment variables in System Properties → Advanced → Environment Variables:

```
SUMO_HOME = C:\Program Files (x86)\Eclipse\Sumo
PYTHONPATH = %PYTHONPATH%;%SUMO_HOME%\tools
```

Verify in PowerShell:

```powershell
sumo --version
python -c "import traci; print('traci OK')"
```

### macOS (Homebrew)

```bash
brew tap dlr-ts/sumo
brew install sumo
```

Add to `~/.zshrc` or `~/.bash_profile`:

```bash
export SUMO_HOME=$(brew --prefix sumo)
export PYTHONPATH=$PYTHONPATH:$SUMO_HOME/tools
```

Verify:

```bash
sumo --version
python3 -c "import traci; print('traci OK')"
```

---

## Step-by-step Workflow

### Step 1 — Start the system

```bash
docker compose up
```

Wait until all services are healthy. The Simulator Worker listens on `:3001`, the Spring Orchestrator on `:8080`, the ML Service on `:8000`, and the Console on `:5173`.

### Step 2 — Export the SUMO scenario bundle

1. Open the Console in your browser at `http://localhost:5173`.
2. Navigate to the **Studio** tab.
3. Click **Export SUMO Scenario** in the top-right of the SUMO panel.
4. Save the downloaded `casabus-sumo-scenario.zip`.

The ZIP contains everything SUMO needs: node and edge XML files, route definitions, bus stop locations, a fleet manifest with current vehicle positions, the bridge script, and helper shell scripts.

### Step 3 — Extract the ZIP to a working directory

```bash
mkdir ~/sumo_casabus
cd ~/sumo_casabus
unzip /path/to/casabus-sumo-scenario.zip
```

You should see all twelve files described in [File Reference](#file-reference).

### Step 4 — Build the road network

SUMO requires a compiled `.net.xml` before it can run. Run `netconvert` once inside the extracted directory:

```bash
cd ~/sumo_casabus
netconvert \
  --node-files=casabus.nod.xml \
  --edge-files=casabus.edg.xml \
  --connection-files=casabus.con.xml \
  --proj.utm=true \
  --junctions.join=true \
  --junctions.join-dist=5 --geometry.remove=false \
  --geometry.remove=false \
  --no-turnarounds.tls=false \
  -o casabus.net.xml
```

Alternatively, use the included helper:

```bash
bash build_and_run_sumo.sh   # Linux / macOS
build_and_run_sumo.bat       # Windows
```

A successful `netconvert` run produces `casabus.net.xml` with no error output.

### Step 5 — Launch the bridge

**WebSocket mode** (recommended — talks directly to the Simulator Worker):

```bash
python3 scripts/traci_mqtt_bridge.py \
    --mode ws \
    --ws   ws://localhost:3001/ws/traci \
    --cfg  ~/sumo_casabus/casabus_traci.sumocfg \
    --net  ~/sumo_casabus/casabus.net.xml \
    --fleet ~/sumo_casabus/casabus_fleet.json
```

**MQTT mode** (for external deployments where the Simulator Worker is on a different host):

```bash
python3 scripts/traci_mqtt_bridge.py \
    --mode mqtt \
    --cfg  ~/sumo_casabus/casabus_traci.sumocfg \
    --net  ~/sumo_casabus/casabus.net.xml \
    --fleet ~/sumo_casabus/casabus_fleet.json \
    --mqtt-host 127.0.0.1 \
    --mqtt-port 1883
```

The bridge prints `[SUMO] Starting sumo…` and then `[Bridge] SUMO started. Fleet: N vehicles.` when it is running. Leave this terminal open.

### Step 6 — Verify in Studio

Go back to the **Studio** tab. Within a few seconds the source mode panel switches from "Internal Physics" to **"SUMO TraCI (N vehicles mapped)"**. The TraCI status row shows the client address, current SUMO step, and last heartbeat timestamp.

If you see the "Scenario out of sync" amber badge, the bridge started while a non-default scenario was active in the Console. This resolves automatically on the next tick as the Simulator Worker sends a `traci:syncConfig` command.

### Step 7 — (Optional) Launch the visual debugger

Add `--gui` to open `sumo-gui` instead of the headless `sumo` binary:

```bash
python3 scripts/traci_mqtt_bridge.py \
    --mode ws --gui \
    --ws   ws://localhost:3001/ws/traci \
    --cfg  ~/sumo_casabus/casabus_traci.sumocfg \
    --net  ~/sumo_casabus/casabus.net.xml \
    --fleet ~/sumo_casabus/casabus_fleet.json
```

The `sumo-gui` window opens. Vehicles appear on the network. When you apply a hold from the Dispatch page, the vehicle physically stops at its current edge in `sumo-gui`.

---

## What Works in SUMO Mode

| Feature | Internal Physics | SUMO TraCI | Notes |
|---|---|---|---|
| Bus positions on Console map | ✅ Identical | ✅ Identical | Positions come from SUMO instead of kinematics |
| Forward / backward headway | ✅ | ✅ | Recomputed from SUMO positions on every frame |
| Congestion index | ✅ | ✅ | Derived from headway variance, same algorithm |
| Segment ETA (XGBoost) | ✅ | ✅ | Same ML feature set regardless of source |
| Terminal ETA | ✅ | ✅ | |
| Bunching detection | ✅ | ✅ | `bunchingStatus`, `bunchingProbability` always populated |
| CP-SAT holding optimizer | ✅ | ✅ **Enhanced** | Holds are physically executed in SUMO (vehicle stops on the road) |
| Hold from Dispatch page | ✅ Logical | ✅ **Physical** | SUMO mode: `traci.vehicle.setStop()` called; vehicle visibly stops |
| Release hold | ✅ | ✅ | `traci.vehicle.resume()` called |
| Corridor incident overlay | ✅ Speed scale only | ✅ **Physical** | SUMO edges get `setMaxSpeed()`; affects actual vehicle speeds |
| Traffic scenario (gridlock, rain…) | ✅ Speed factor | ✅ **Physical** | Edge speed limits set per-edge via TraCI |
| Demand regime | ✅ | ✅ | |
| Speed multiplier | ✅ | ✅ | Adjusts SUMO simulation loop pacing |
| Reset | ✅ | ✅ | Removes all SUMO vehicles; re-inserts fleet from manifest |
| Planning page | ✅ | ✅ | No dependency on simulation source |
| Analytics page | ✅ | ✅ | |
| `sumo-gui` visual debugging | N/A | ✅ | Add `--gui` flag |
| Fallback on disconnect | N/A | ✅ Automatic | Switches to Internal Physics within ≤ 500 ms |

---

## File Reference

The export bundle (`casabus-sumo-scenario.zip`) contains these twelve files:

| File | Purpose |
|---|---|
| `casabus.nod.xml` | SUMO junction and node definitions (one node per bus stop and route endpoint) |
| `casabus.edg.xml` | SUMO edge definitions — one directed edge per stop-to-stop segment in each direction |
| `casabus.con.xml` | Lane connection definitions at intersections |
| `casabus.rou.xml` | Route definitions plus scheduled vehicle departures (non-TraCI mode) |
| `casabus_traci.rou.xml` | Route definitions without scheduled departures; TraCI controls all insertions |
| `casabus.add.xml` | Bus stop locations (SUMO `busStop` elements) |
| `casabus.sumocfg` | SUMO configuration for standalone non-TraCI mode |
| `casabus_traci.sumocfg` | SUMO configuration for TraCI mode (references `casabus_traci.rou.xml`) |
| `casabus_fleet.json` | Fleet manifest: one entry per live bus at export time, with `busId`, `fleetCode`, `routeId`, `direction`, `initialEdgeId`, `initialEdgePosM` |
| `traci_bridge.py` | Alternative bridge (WebSocket only) bundled for standalone use — same command set as `scripts/traci_mqtt_bridge.py` |
| `build_and_run_sumo.sh` | Helper shell script: runs `netconvert` then launches the bridge (Linux / macOS) |
| `build_and_run_sumo.bat` | Equivalent Windows batch file |

> **Note:** `casabus.net.xml` is **not** included in the ZIP — it is produced by `netconvert` in Step 4. It is a compiled binary format and would change every time you re-export, so it is built locally.

---

## Command Reference

The bridge handles all 15 `TraciOutgoingCommand` types defined in `src/server/simulator.ts`. Commands travel from `BusNetworkSimulator.getPendingTraciCommands()` → Simulator Worker → WebSocket (or MQTT) → bridge → SUMO TraCI API.

| Command type | Triggered by | Bridge action |
|---|---|---|
| `traci:syncConfig` | Mode switch or new bridge connection | Sets scenario, intensity, demand, speed multiplier; calls `apply_scenario_edge_speeds()` on all route edges |
| `traci:scenario` | Operator changes Traffic Scenario in Console | Calls `apply_scenario_edge_speeds()` with new scenario |
| `traci:intensity` | Operator changes Traffic Intensity slider | Calls `apply_scenario_edge_speeds()` with new intensity |
| `traci:demand` | Operator changes Demand Regime | Calls `apply_scenario_edge_speeds()` with new demand drag factor |
| `traci:speed` | Operator changes Speed Multiplier | Updates loop pacing (`substeps`, `sleep_sec`) via `compute_loop_pacing()` |
| `traci:hold` | Dispatch hold, CP-SAT optimizer | `traci.vehicle.setStop()` at a safe lane position; falls back to `setSpeed(0)` if near edge end |
| `traci:releaseHold` | Dispatch release | `traci.vehicle.setSpeed(-1.0)` (restore normal control); `traci.vehicle.resume()` if stopped |
| `traci:dwell` | Bus arrives at stop with waiting passengers | Same as `traci:hold` for `dwellSec` duration; ignored if already held |
| `traci:perturb` | Analyst injects artificial delay | `traci.vehicle.setStop()` for `delaySec`; used to study bunching recovery |
| `traci:corridorIncident` | Operator declares corridor incident | Adds to `active_corridor_incidents`; calls `apply_scenario_edge_speeds()` with per-edge speed scale |
| `traci:resolveIncident` | Operator clears corridor incident | Removes from `active_corridor_incidents`; restores base speeds |
| `traci:addVehicle` | New bus inserted into route | `traci.route.add()` + `traci.vehicle.add()` with `depart="now"` |
| `traci:removeVehicle` | Bus pulled from route | `traci.vehicle.remove()` |
| `traci:syncRouteFleet` | Route fleet composition changed | Removes vehicles no longer in roster; adds missing ones |
| `traci:reset` | Operator resets simulation | Removes all vehicles, clears holds and incidents, re-inserts full fleet from manifest, resets step counter to 0 |

### Speed clamping

`apply_scenario_edge_speeds()` always clamps the final target speed to `[1.2, 18.0]` m/s before calling `traci.edge.setMaxSpeed()`. This ensures no edge speed falls below a safe minimum (1.2 m/s ≈ 4.3 km/h) or exceeds the bus type's design limit (18.0 m/s ≈ 64.8 km/h), regardless of intensity or scenario combination.

---

## Switching Back to Internal Physics

### Automatic (bridge disconnect)

Stop the bridge process with `Ctrl+C` or close the terminal. `BusNetworkSimulator.onTraciDisconnected()` fires within one Simulator Worker tick (≤ 500 ms) and sets `sourceMode` back to `INTERNAL_PHYSICS`. The Studio panel updates within 3 seconds (auto-refresh interval).

### Manual (Studio toggle)

In the **Studio** tab, click **Internal Physics** in the source-mode toggle. This immediately sets `sourceMode = INTERNAL_PHYSICS` on the Simulator Worker. The bridge can remain running — incoming `traci:frame` payloads are silently discarded until `EXTERNAL_TRACI` mode is re-enabled.

Clicking **SUMO TraCI** while the bridge is not connected is a no-op. The toggle is disabled with a "Connect SUMO TraCI bridge first" tooltip until a bridge WebSocket client is active.

---

## Graceful Fallback

The system guarantees uninterrupted telemetry in all failure scenarios:

| Failure | What happens |
|---|---|
| Bridge process exits cleanly | `onTraciDisconnected()` fires; mode switches to Internal Physics; last SUMO positions become starting positions for kinematics |
| Bridge process crashes | WebSocket close detected by Simulator Worker; same recovery path as clean exit |
| SUMO crashes inside bridge | Bridge exits with non-zero code; WebSocket disconnects; Simulator Worker recovers |
| MQTT broker restarts (MQTT mode) | Bridge retries connection every 3 s; SUMO continues stepping; telemetry resumes on reconnect |
| ML Service unreachable during SUMO mode | Falls back to in-process XGBoost JSON-trees engine; `mlDiagnostics.engine` reflects `'XGBOOST_JSON_TREES'` |

### How to verify which mode is active

The quickest check is the source-mode label in the **Studio** tab:

- **"Internal Physics"** — kinematic engine running, no SUMO.
- **"SUMO TraCI (N vehicles mapped)"** — live SUMO bridge, N vehicles mapped.

You can also inspect the snapshot directly:

```bash
curl http://localhost:3001/api/snapshot | jq '.config.sourceMode'
# "INTERNAL_PHYSICS" or "EXTERNAL_TRACI"
```

Or check the bridge status endpoint:

```bash
curl http://localhost:8080/api/v1/sumo/status | jq '{connected: .connected, mappedVehicles: .mappedVehicles}'
```

---

## Troubleshooting

### `SUMO_HOME` is not set

**Symptom:** `[WARN] SUMO_TOOLS path /usr/share/sumo/tools does not exist — traci import may fail`

**Cause:** The `SUMO_HOME` environment variable is not set, so the bridge cannot find the `traci` module.

**Fix:**
```bash
export SUMO_HOME=/usr/share/sumo        # adjust to your install path
export PYTHONPATH=$PYTHONPATH:$SUMO_HOME/tools
```
Add these lines to your shell profile to make them permanent. Run `echo $SUMO_HOME` to confirm.

---

### `traci` module not found

**Symptom:** `ModuleNotFoundError: No module named 'traci'` on bridge startup.

**Cause:** Python cannot find the SUMO tools directory. Either `SUMO_HOME` is wrong or `PYTHONPATH` does not include `$SUMO_HOME/tools`.

**Fix:**
```bash
# Verify the directory exists
ls $SUMO_HOME/tools/traci/__init__.py

# Add to PYTHONPATH explicitly
export PYTHONPATH=$SUMO_HOME/tools:$PYTHONPATH

# Then retry
python3 -c "import traci; print(traci.__file__)"
```

---

### `netconvert` not found

**Symptom:** `EmbeddedSumoRunner.start()` returns `{ ok: false, message: 'netconvert not found on PATH' }`, or running Step 4 manually gives `command not found: netconvert`.

**Cause:** SUMO binaries are not on `PATH`. On Linux this usually means the SUMO package installed the binaries to a location not in your user PATH.

**Fix:**
```bash
# Find where netconvert was installed
which netconvert || find /usr -name netconvert 2>/dev/null

# Add the bin directory to PATH
export PATH=$PATH:/usr/share/sumo/bin     # adjust path
```

On Windows, re-run the SUMO installer and ensure "Add to PATH" is checked, or add `%SUMO_HOME%\bin` manually in System Properties.

---

### WebSocket connection refused (ws mode)

**Symptom:** Bridge prints `[Bridge] WebSocket error: [Errno 111] Connection refused` immediately after SUMO starts.

**Cause:** The Simulator Worker on port 3001 is not running, or the `--ws` URL is wrong.

**Fix:**

1. Confirm the Simulator Worker is up:
   ```bash
   curl http://localhost:3001/api/snapshot | jq .config.sourceMode
   ```
2. If `docker compose` is running, check worker logs:
   ```bash
   docker compose logs simulator-worker --tail=30
   ```
3. If running locally, start the worker:
   ```bash
   npm run dev:worker
   ```
4. If the Simulator Worker is on a different host, update `--ws`:
   ```bash
   --ws ws://192.168.1.50:3001/ws/traci
   ```

---

### Vehicles not appearing in SUMO / `sumo-gui` shows empty network

**Symptom:** Bridge starts, the Studio panel shows "SUMO TraCI (0 vehicles mapped)", and `sumo-gui` displays no vehicles.

**Cause (most common):** The fleet manifest path is wrong, or `casabus.net.xml` was not built correctly so SUMO loaded an empty network.

**Fix:**
1. Verify the fleet manifest exists and has vehicles:
   ```bash
   cat ~/sumo_casabus/casabus_fleet.json | python3 -m json.tool | grep fleetCode | head -5
   ```
2. Re-run `netconvert` and check for errors — a network with no edges causes SUMO to start but vehicles cannot be inserted.
3. Re-export the bundle from Studio (the fleet manifest snapshot is taken at export time — if no buses are running, the manifest will be empty).
4. Pass the absolute path to `--fleet`:
   ```bash
   --fleet /home/user/sumo_casabus/casabus_fleet.json
   ```

---

### Holds not working in SUMO mode (vehicle does not stop)

**Symptom:** You click Hold on the Dispatch page; the hold appears in the UI but the vehicle in `sumo-gui` keeps moving.

**Cause:** The hold command is reaching the bridge but `traci.vehicle.setStop()` is failing silently because the vehicle is too close to its current edge end.

**Fix:** The bridge automatically retries using the next edge. If it still fails, the vehicle is placed in `pending_holds` and the stop is applied as soon as the vehicle enters a valid edge. Check bridge stdout for `[CMD] Received command: traci:hold` to confirm the command was received.

If you see no `[CMD]` line, the command is not reaching the bridge:
- In WebSocket mode: confirm the Simulator Worker is correctly flushing `getPendingTraciCommands()` to `/ws/traci` clients.
- In MQTT mode: confirm Mosquitto is running and the bridge is subscribed to `transit/commands/control` (look for `[MQTT] Subscribed to transit/commands/control` in bridge output).

---

### "Scenario out of sync" badge appears in Studio

**Symptom:** An amber badge shows "Scenario out of sync: SUMO running NORMAL_FLOW, console set to DOWNTOWN_GRIDLOCK".

**Cause:** `traciStatus.syncedScenario` (the scenario the bridge last received and applied) differs from `snapshot.config.trafficScenario` (the scenario currently set in the Console). This can happen when the bridge starts up after the Console scenario was already changed, or if a `traci:scenario` command was lost.

**Fix:** This normally resolves itself — the Simulator Worker sends a `traci:syncConfig` on the next tick after the bridge connects, which syncs the scenario. If the badge persists:
- Change the Console scenario away from the current value and back again to force a re-send.
- Or restart the bridge (it receives `traci:syncConfig` immediately on WebSocket connect).

---

### Bridge reconnects but the Console map shows old positions

**Symptom:** After restarting the bridge, vehicles on the Console map jump back to old positions for a few seconds before settling.

**Cause:** When the bridge disconnects, `BusNetworkSimulator` stores the last SUMO positions and continues from them in Internal Physics mode. When the bridge reconnects, `ingestTraciFrame()` immediately replaces positions with fresh SUMO data, which may differ if SUMO was restarted at step 0.

**Fix:** This is expected behaviour when restarting SUMO mid-session. To minimise the jump, restart the bridge without restarting SUMO (`Ctrl+C` and relaunch without `--gui` or config changes — SUMO stays running if the bridge exits but the SUMO process continues). Or export a fresh bundle from Studio first to get a fleet manifest that matches the current vehicle positions.

---

### `sumo-gui` is not available on a headless server

**Symptom:** Bridge launched with `--gui` immediately exits: `Error: Cannot find binary 'sumo-gui'.`

**Cause:** The server does not have a display server or `sumo-gui` is not installed.

**Fix:** Remove the `--gui` flag. The headless `sumo` binary runs without a display. If you need the visual debugger, run the bridge on a local machine that has a display, or use X11 forwarding:

```bash
ssh -X user@server
python3 scripts/traci_mqtt_bridge.py --gui ...
```

---

## ML, Dispatch, and Planning Integration

### ML predictions are unaffected by simulation source

The ML Service (`FastAPI :8000`) receives a batch prediction request from the Simulator Worker on every tick regardless of `sourceMode`. Its inputs are `forwardHeadwaySec`, `backwardHeadwaySec`, `congestionIndex`, `passengerLoad`, and `distanceAlongRouteMeters` — all of which are recomputed from SUMO positions by `ingestTraciFrame()` using the same headway algorithms as Internal Physics mode.

The `mlDiagnostics.engine` field in the snapshot accurately reflects `'FASTAPI_XGBOOST'` or `'XGBOOST_JSON_TREES'` (the in-process fallback) in both modes.

### CP-SAT holds are physically executed in SUMO

When the CP-SAT holding optimizer determines that a vehicle should be held at a stop, it calls `BusNetworkSimulator.applyHold()`. In `EXTERNAL_TRACI` mode this enqueues a `traci:hold` command, which the bridge translates to `traci.vehicle.setStop()`. The vehicle physically stops on the SUMO road network. The holding event is recorded with `mode: 'TRACI'`.

### Dispatch page holds and releases

All hold and release actions from the Dispatch page reach SUMO within one bridge tick (typically 500 ms). The sequence is:

```
Dispatch UI → POST /api/v1/control/hold → Orchestrator → MQTT transit/commands/control → (MQTT mode)
                                                                        ↓ or
Dispatch UI → POST /api/v1/control/hold → Orchestrator → Simulator Worker HTTP → BusNetworkSimulator.applyHold()
  → pendingTraciCommands queue → Simulator Worker /ws/traci flush → bridge → traci.vehicle.setStop()
```

### Corridor incidents affect SUMO road network

Corridor incidents declared from the Console slow the vehicles in SUMO directly — not just visually. When `traci:corridorIncident` is received, `traci.edge.setMaxSpeed()` is called on each affected edge with `baseSpeed × speedScale`. This means vehicles actually queue behind the affected segment, producing realistic bunching recovery data for the ML models.

### Planning page

The Planning page (CP-SAT schedule optimiser) works identically in both modes. It reads the current headway and ETA state from the simulator snapshot, which is populated by either source.

---

*Last updated: see git log for revision history.*
