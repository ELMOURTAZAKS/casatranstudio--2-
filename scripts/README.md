# Casabus Transit Studio — SUMO Bridge Scripts

This directory contains the Python scripts that connect a live Eclipse SUMO microscopic traffic simulation to Casatran Studio.

| Script | Purpose |
|---|---|
| `traci_mqtt_bridge.py` | **Standalone bridge** — connect SUMO to Studio via MQTT or WebSocket. This is the script end-users run. |
| `run_live_sumo.py` | Embedded runner used by `EmbeddedSumoRunner` (Node.js spawns this directly). Do not run it manually. |

---

## Prerequisites

### 1. Eclipse SUMO 1.19+

Install SUMO for your platform:

- **Linux (Ubuntu/Debian)**
  ```bash
  sudo add-apt-repository ppa:sumo/stable
  sudo apt-get update && sudo apt-get install sumo sumo-tools sumo-doc
  ```
- **macOS (Homebrew)**
  ```bash
  brew tap dlr-ts/sumo
  brew install sumo
  ```
- **Windows**  
  Download the installer from https://sumo.dlr.de/docs/Downloads.php and run it. Add `%SUMO_HOME%\bin` to your `PATH`.

After installation, set the `SUMO_HOME` and `PYTHONPATH` environment variables so Python can find `traci` and `sumolib`:

```bash
# Linux / macOS
export SUMO_HOME=/usr/share/sumo        # adjust to your install path
export PYTHONPATH=$PYTHONPATH:$SUMO_HOME/tools

# Windows (PowerShell)
$env:SUMO_HOME = "C:\Program Files (x86)\Eclipse\Sumo"
$env:PYTHONPATH = "$env:PYTHONPATH;$env:SUMO_HOME\tools"
```

### 2. Python 3.11+

Verify with:
```bash
python3 --version
```

### 3. pip dependencies

```bash
pip install -r scripts/requirements.txt
```

This installs `paho-mqtt>=1.6` and `websockets>=12.0`. The `traci` and `sumolib` packages come from SUMO itself (see above).

---

## Workflow

### Step 1 — Export the SUMO scenario bundle

1. Open **Casatran Studio** in your browser (default: `http://localhost:5173`).
2. Navigate to the **Studio** tab.
3. Click **Export SUMO Scenario** (top-right of the SUMO panel).
4. Save `casabus-sumo-scenario.zip`.

### Step 2 — Unzip the bundle

```bash
mkdir ~/sumo_casabus && cd ~/sumo_casabus
unzip /path/to/casabus-sumo-scenario.zip
```

You will find these files:

| File | Description |
|---|---|
| `casabus.nod.xml` | SUMO junction/node definitions |
| `casabus.edg.xml` | SUMO edge/road definitions |
| `casabus.con.xml` | SUMO lane connection definitions |
| `casabus.rou.xml` | Routes + scheduled vehicle departures |
| `casabus_traci.rou.xml` | Routes without scheduled departures (TraCI controls insertions) |
| `casabus.add.xml` | Bus stop locations |
| `casabus.sumocfg` | SUMO config (non-TraCI mode) |
| `casabus_traci.sumocfg` | SUMO config for TraCI mode |
| `casabus_fleet.json` | Fleet manifest (live bus positions at export time) |
| `traci_bridge.py` | Alternative bridge (WebSocket only) bundled for standalone use |
| `build_and_run_sumo.sh` | Helper shell script (Linux/macOS) |
| `build_and_run_sumo.bat` | Helper batch file (Windows) |

### Step 3 — Build the road network

SUMO needs a compiled `.net.xml` before it can run. Run `netconvert` once inside the unzipped directory:

```bash
cd ~/sumo_casabus
netconvert \
  --node-files=casabus.nod.xml \
  --edge-files=casabus.edg.xml \
  --connection-files=casabus.con.xml \
  --proj.utm=true \
  --junctions.join=true \
  --junctions.join-dist=5 --geometry.remove=false \
  -o casabus.net.xml
```

Or simply run the included helper script:
```bash
bash build_and_run_sumo.sh
```

### Step 4 — Launch the bridge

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

**Visual debugger** — add `--gui` to launch `sumo-gui` instead of headless `sumo`:
```bash
python3 scripts/traci_mqtt_bridge.py --mode ws --gui \
    --ws ws://localhost:3001/ws/traci \
    --cfg ~/sumo_casabus/casabus_traci.sumocfg \
    --net ~/sumo_casabus/casabus.net.xml \
    --fleet ~/sumo_casabus/casabus_fleet.json
```

### Step 5 — Verify in Studio

Go back to the **Studio** tab. The source-mode panel should switch to  
**"SUMO TraCI (N vehicles mapped)"** within a few seconds.

### Step 6 — Apply a hold

Go to the **Dispatch** page, select a bus, and click **Hold**. If you launched with `--gui`, you will see the vehicle stop physically in the `sumo-gui` window.

### Step 7 — Switch back to Internal Physics

Click the **Internal Physics** toggle in the Studio panel. SUMO continues running but the simulator uses its own kinematics again.

---

## Command-line reference

```
usage: traci_mqtt_bridge.py [-h] [--mode {mqtt,ws}] [--ws WS]
                            [--cfg CFG] [--net NET] [--fleet FLEET]
                            [--mqtt-host MQTT_HOST] [--mqtt-port MQTT_PORT]
                            [--gui]

optional arguments:
  --mode {mqtt,ws}      Transport mode: mqtt (default) or ws
  --ws WS               Simulator Worker WebSocket URL (ws mode only)
                        Default: ws://localhost:3001/ws/traci
  --cfg CFG             SUMO TraCI config file
                        Default: casabus_traci.sumocfg
  --net NET             Compiled SUMO network file
                        Default: casabus.net.xml
  --fleet FLEET         Fleet manifest JSON
                        Default: casabus_fleet.json
  --mqtt-host MQTT_HOST Mosquitto host (mqtt mode only)
                        Default: $MQTT_HOST or 127.0.0.1
  --mqtt-port MQTT_PORT Mosquitto port (mqtt mode only)
                        Default: $MQTT_PORT or 1883
  --gui                 Launch sumo-gui instead of headless sumo
```

---

## Environment variables

| Variable | Required | Description |
|---|---|---|
| `SUMO_HOME` | Yes | Path to SUMO installation root (e.g. `/usr/share/sumo`) |
| `SUMO_TOOLS` | Optional | Path to SUMO tools directory; defaults to `$SUMO_HOME/tools` |
| `PYTHONPATH` | Yes | Must include `$SUMO_HOME/tools` for `traci`/`sumolib` imports |
| `MQTT_HOST` | Optional | Overrides `--mqtt-host`; default `127.0.0.1` |
| `MQTT_PORT` | Optional | Overrides `--mqtt-port`; default `1883` |
| `MQTT_BROKER_URL` | Optional | Used by the Simulator Worker; not read by this script |

---

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `casabus.net.xml not found` or `traci.start() failed` | `netconvert` was not run yet | Run the `netconvert` command in Step 3 above |
| `traci not found` or `ModuleNotFoundError: No module named 'traci'` | SUMO tools not on PYTHONPATH | Set `SUMO_HOME` and add `$SUMO_HOME/tools` to `PYTHONPATH` |
| `Cannot reach MQTT broker` warning, retrying every 3 s | Mosquitto is not running | Start Mosquitto: `sudo systemctl start mosquitto` or `mosquitto -v` |
| Studio panel stays on "Internal Physics" (WebSocket mode) | Bridge not connecting to port 3001 | Ensure the Simulator Worker is running (`npm run dev:worker`) and the `--ws` URL is correct |
| Vehicles not appearing in `sumo-gui` | `casabus_fleet.json` path wrong, or `netconvert` produced an empty network | Re-export the bundle from Studio, re-run `netconvert`, pass the correct `--fleet` path |
| "Scenario out of sync" badge appears in Studio | Studio scenario was changed after the bridge started | Either change the scenario back in Studio, or send a `traci:syncConfig` command (happens automatically on the next tick when the Simulator Worker flushes pending commands) |
| Bridge exits with non-zero code on SUMO step failure | SUMO process crashed (e.g. invalid route) | Check SUMO output for route/edge errors; re-export a fresh bundle |
