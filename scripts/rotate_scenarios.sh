#!/usr/bin/env bash
# rotate_scenarios.sh
# Cycles through all demand regimes and traffic scenarios while the simulator
# is running so MongoDB collects labelled training data for XGBoost retraining.
#
# Publishes WsClientMessage commands to MQTT transit/commands/control.
# Each phase runs for PHASE_SEC seconds of real time (not sim time).
#
# Usage: bash scripts/rotate_scenarios.sh [PHASE_SEC]
#   default PHASE_SEC=120 (2 min per phase → ~18 min total for full sweep)

set -euo pipefail

PHASE_SEC="${1:-120}"
BROKER="localhost"
PORT="1883"
TOPIC="transit/commands/control"

pub() {
  docker exec casabus_mqtt mosquitto_pub \
    -h "$BROKER" -p "$PORT" \
    -t "$TOPIC" -m "$1"
}

log() {
  echo "[$(date '+%H:%M:%S')] $*"
}

echo "========================================================"
echo "  Casabus Scenario Rotation — ${PHASE_SEC}s per phase"
echo "  Total estimated time: $((PHASE_SEC * 9)) seconds"
echo "========================================================"

# ── Phase 1: MORNING_PEAK + NORMAL_FLOW (baseline — already running)
log "Phase 1/9: MORNING_PEAK + NORMAL_FLOW"
pub '{"type":"sim:setDemand","demandRegime":"MORNING_PEAK"}'
pub '{"type":"sim:setScenario","scenario":"NORMAL_FLOW","intensity":1.0}'
sleep "$PHASE_SEC"

# ── Phase 2: MORNING_PEAK + DOWNTOWN_GRIDLOCK
log "Phase 2/9: MORNING_PEAK + DOWNTOWN_GRIDLOCK"
pub '{"type":"sim:setScenario","scenario":"DOWNTOWN_GRIDLOCK","intensity":1.3}'
sleep "$PHASE_SEC"

# ── Phase 3: MORNING_PEAK + RAIN_SLOWDOWN
log "Phase 3/9: MORNING_PEAK + RAIN_SLOWDOWN"
pub '{"type":"sim:setScenario","scenario":"RAIN_SLOWDOWN","intensity":1.1}'
sleep "$PHASE_SEC"

# ── Phase 4: MIDDAY + NORMAL_FLOW
log "Phase 4/9: MIDDAY + NORMAL_FLOW"
pub '{"type":"sim:setDemand","demandRegime":"MIDDAY"}'
pub '{"type":"sim:setScenario","scenario":"NORMAL_FLOW","intensity":1.0}'
sleep "$PHASE_SEC"

# ── Phase 5: MIDDAY + HUB_EVENT_SURGE
log "Phase 5/9: MIDDAY + HUB_EVENT_SURGE"
pub '{"type":"sim:setScenario","scenario":"HUB_EVENT_SURGE","intensity":1.4}'
sleep "$PHASE_SEC"

# ── Phase 6: EVENING_SURGE + NORMAL_FLOW
log "Phase 6/9: EVENING_SURGE + NORMAL_FLOW"
pub '{"type":"sim:setDemand","demandRegime":"EVENING_SURGE"}'
pub '{"type":"sim:setScenario","scenario":"NORMAL_FLOW","intensity":1.0}'
sleep "$PHASE_SEC"

# ── Phase 7: EVENING_SURGE + CORRIDOR_INCIDENT
log "Phase 7/9: EVENING_SURGE + CORRIDOR_INCIDENT"
pub '{"type":"sim:setScenario","scenario":"CORRIDOR_INCIDENT","intensity":1.2}'
sleep "$PHASE_SEC"

# ── Phase 8: OFF_PEAK + NORMAL_FLOW
log "Phase 8/9: OFF_PEAK + NORMAL_FLOW"
pub '{"type":"sim:setDemand","demandRegime":"OFF_PEAK"}'
pub '{"type":"sim:setScenario","scenario":"NORMAL_FLOW","intensity":1.0}'
sleep "$PHASE_SEC"

# ── Phase 9: MORNING_PEAK + NORMAL_FLOW — return to production default
log "Phase 9/9: Back to MORNING_PEAK + NORMAL_FLOW"
pub '{"type":"sim:setDemand","demandRegime":"MORNING_PEAK"}'
pub '{"type":"sim:setScenario","scenario":"NORMAL_FLOW","intensity":1.0}'
sleep "$PHASE_SEC"

log "Rotation complete. Triggering model retrain on MongoDB..."
curl -s -X POST -H "Content-Type: application/json" \
  -d '{"use_mongodb":true}' http://localhost:8000/train \
  | python3 -c "
import sys, json
d = json.load(sys.stdin)
print(f'  source  : {d[\"training_source\"]}')
print(f'  eta     : {d[\"eta_samples\"]} samples')
print(f'  bunching: {d[\"bunch_samples\"]} samples')
print(f'  total   : {d[\"training_samples\"]} samples')
print(f'  ok      : {d[\"ok\"]}')
"

log "Done. New model is live."
