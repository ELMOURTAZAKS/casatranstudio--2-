#!/usr/bin/env bash
# =============================================================================
# Casatran Studio — SUMO Integration Launcher
# Exports the scenario, builds the road network, and starts the TraCI bridge.
# =============================================================================
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK_DIR="${WORK_DIR:-/tmp/casabus_sumo}"
SIMULATOR_URL="${SIMULATOR_URL:-http://localhost:3001}"
WS_URL="${WS_URL:-ws://localhost:3001/ws/traci}"
GUI="${GUI:-}"

echo "=== Casatran Studio SUMO Launcher ==="

# --- 1. Set up SUMO_HOME / PYTHONPATH from pip install ---
if python3 -c "import sumo" 2>/dev/null; then
  SUMO_SITE=$(python3 -c "import sumo, os; print(os.path.dirname(sumo.__file__))")
  export SUMO_HOME="$SUMO_SITE"
  export PYTHONPATH="$SUMO_HOME/tools:$PYTHONPATH"
  echo "[OK] SUMO_HOME = $SUMO_HOME"
elif [ -n "$SUMO_HOME" ]; then
  export PYTHONPATH="$SUMO_HOME/tools:$PYTHONPATH"
  echo "[OK] Using SUMO_HOME from environment = $SUMO_HOME"
else
  echo "[ERROR] SUMO not found. Run: pip install eclipse-sumo"
  exit 1
fi

# --- 2. Verify traci is importable ---
if ! python3 -c "import traci" 2>/dev/null; then
  echo "[ERROR] traci module not importable. Check PYTHONPATH."
  exit 1
fi
echo "[OK] traci importable"

# --- 3. Install pip deps if needed ---
pip install paho-mqtt websockets -q 2>/dev/null || true

# --- 4. Create work directory ---
mkdir -p "$WORK_DIR"
echo "[OK] Work dir: $WORK_DIR"

# --- 5. Export SUMO scenario from live simulator ---
echo "[...] Exporting SUMO scenario from $SIMULATOR_URL ..."
curl -sf "$SIMULATOR_URL/api/sumo/export" -o "$WORK_DIR/casabus_sumo.zip" || {
  echo "[ERROR] Export failed — is docker compose running?"
  exit 1
}
cd "$WORK_DIR" && unzip -qo casabus_sumo.zip
echo "[OK] Exported 12 scenario files"

# --- 6. Build road network with netconvert (skip if already built) ---
if [ -f "$WORK_DIR/casabus.net.xml" ]; then
  echo "[OK] casabus.net.xml already exists — skipping netconvert (delete it to force rebuild)"
else
  echo "[...] Building casabus.net.xml with netconvert ..."
  netconvert \
    --node-files=casabus.nod.xml \
    --edge-files=casabus.edg.xml \
    --connection-files=casabus.con.xml \
    --proj.utm=true \
    --junctions.join=true \
    --junctions.join-dist=5 \
    --geometry.remove=false \
    -o casabus.net.xml 2>&1 | grep -E "^(Error|Success)" || true
  echo "[OK] casabus.net.xml built"
fi

# --- 7. Launch bridge ---
echo ""
echo "=== Starting SUMO TraCI Bridge ==="
echo "  WebSocket: $WS_URL"
echo "  Press Ctrl+C to stop"
echo ""

BRIDGE_ARGS=(
  "--mode" "ws"
  "--ws" "$WS_URL"
  "--cfg" "casabus_traci.sumocfg"
  "--net" "casabus.net.xml"
  "--fleet" "casabus_fleet.json"
)

if [ -n "$GUI" ]; then
  BRIDGE_ARGS+=("--gui")
fi

exec python3 "$SCRIPT_DIR/traci_mqtt_bridge.py" "${BRIDGE_ARGS[@]}"
