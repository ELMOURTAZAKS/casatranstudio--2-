# Data, ML, and Optimization Flow

## 1. Telemetry Ingestion Pipeline

```
Simulator Worker
    │
    ├─ transit/telemetry/snapshot  (QoS 0, ~500 ms)
    ├─ transit/telemetry/stop_passage  (QoS 0)
    └─ transit/telemetry/ml_audit  (QoS 0)
         │
         ▼
Orchestrator — TelemetryIngestionService
    │
    ├─ Immediate: broadcast to WebSocket /ws (never waits for persistence)
    │
    ├─ Throttled (every 10 simulated seconds):
    │   ├─ Persist simulation_runs KPIs to PostgreSQL
    │   │   (bunched pair count, headway CV, per-corridor corridor_kpis JSON)
    │   └─ Persist bus_telemetry documents to MongoDB
    │
    ├─ On stop_passage: persist stop_passage_events to MongoDB
    └─ On ml_audit: persist ml_prediction_audits to MongoDB
```

If MongoDB is unavailable, the broadcast path continues uninterrupted. The `/api/v1/telemetry/status` endpoint reports `telemetryStore.connected: false` while `broadcasting: true` remains set.

---

## 2. MQTT Topic Taxonomy

| Topic | Producer | Consumer | QoS | Payload Contents |
| --- | --- | --- | --- | --- |
| `transit/telemetry/snapshot` | Simulator Worker / TraCI bridge | Orchestrator `TelemetryIngestionService` | 0 | Live bus positions, speeds, headways, corridor KPIs, simulation clock |
| `transit/telemetry/stop_passage` | Simulator Worker | Orchestrator `TelemetryIngestionService` | 0 | Per-stop arrival, dwell, waiting passengers, congestion index |
| `transit/telemetry/ml_audit` | Simulator Worker | Orchestrator `TelemetryIngestionService` | 0 | Predicted vs. actual Segment ETA and Terminal ETA, engine label |
| `transit/commands/control` | Orchestrator `SimulationCommandService` | Simulator Worker / TraCI bridge | 1 | Mutating simulation controls |

---

## 3. MongoDB Collections (Telemetry and Training Corpus)

### `bus_telemetry`

Indexed on `(runId, recordedAt)`, `(routeId, recordedAt)`, `(busId, recordedAt)`.

Fields include: `busId`, `routeId`, `direction`, `corridor_key`, `lat`, `lng`, `speedKmh`, `forwardHeadwaySec`, `physicalSpacingMeters`, `bunchingStatus`, `passengerLoad`, `sumoEdgeId`, `simTimeSec`, `runId`, `recordedAt`.

The `direction` and `corridor_key` fields are populated by `TelemetryIngestionService` from each snapshot frame and are always present on new documents. `corridor_key` has the form `routeId|direction` (e.g., `L05|OUTBOUND`).

Used by:
- XGBoost **bunching classifier** training (features: `headway_ratio`, `physical_spacing_m`, `closing_speed_kmh`, `queue_imbalance`, `stop_q_factor`, `congestion_idx`, `demand_factor`)
- Historical route statistics (`headway_cv_pct`, `mean_excess_delay_sec`) for CP-SAT planning optimization

### `stop_passage_events`

Indexed on `(routeId, recordedAt)`.

Fields include: `busId`, `routeId`, `direction`, `stopId`, `runId`, `simTimeSec`, `actualTravelSec`, `kinematicBaseSec`, `dwellSec`, `waitingPassengers`, `congestionIdx`, `recordedAt`.

Used by:
- XGBoost **ETA residual regressor** training (`y_eta = actualTravelSec - kinematicBaseSec`)

### `ml_prediction_audits`

Tracks predicted-vs-actual Segment ETA and Terminal ETA across engines to support drift detection.

Fields include: `busId`, `routeId`, `direction`, `stopId`, `runId`, `simTimeSec`, `predictedSegmentEtaSec`, `actualSegmentEtaSec`, `predictedTerminalEtaSec`, `actualTerminalEtaSec`, `engine`, `recordedAt`.

### `operator_action_logs`

Tracks every authorized mutation and RBAC denial with actor identity and action details.

Fields include: `actorUid`, `actorEmail`, `actorRole`, `actionType`, `targetId`, `endpoint`, `details`, `recordedAt`.

---

## 4. Corridor Bunching Detection Algorithm

Implemented in `ml_service/bunching.py` (`detect_corridor_bunching`).

### Corridor Isolation

Buses are grouped strictly by `(route_id, direction)`. Buses on INBOUND and OUTBOUND of the same route are never compared. Buses without a valid `route_id`, `direction`, or `progress_m` position are excluded from pairwise evaluation and receive severity `NONE`.

### Ordering

Within each corridor, buses are sorted by `progress_m` in descending order (most advanced toward the terminal first). This yields a leader-to-tail ordering for the direction of travel.

### Pairwise Evaluation

For each consecutive `(leader, trailer)` pair in the ordered corridor:

1. **Physical spacing**: `spacing_m = max(0, leader.progress_m - trailer.progress_m)`
2. **Scheduled headway**: taken from `trailer.scheduled_headway_sec` if present, then `leader.scheduled_headway_sec`, then the configured default (480 s).
3. **Observed headway**: taken from `trailer.observed_headway_sec` or `trailer.current_headway_sec` if present; otherwise derived as `spacing_m / trailer.speed_mps` using the configured default speed (6.5 m/s) if the trailer speed is missing.
4. **Headway ratio**: `observed_headway_sec / scheduled_headway_sec`.
5. **Headway deviation**: `observed_headway_sec - scheduled_headway_sec` (negative means the gap has closed).

### Severity Thresholds

| Condition | Severity |
| --- | --- |
| `headway_ratio ≤ 0.5` **or** `spacing_m ≤ 50 m` | `SEVERE` |
| `headway_ratio ≤ 0.75` **or** `spacing_m ≤ 120 m` | `WARNING` |
| Neither condition met | `NONE` |

Thresholds are configurable through environment variables: `BUNCHING_SEVERE_HEADWAY_RATIO`, `BUNCHING_WARNING_HEADWAY_RATIO`, `BUNCHING_SEVERE_SPACING_M`, `BUNCHING_WARNING_SPACING_M`.

### Output

```python
{
  "source": "CORRIDOR_DETECTOR",
  "bus_states": {                       # bus_id → state for every input bus
    "BUS-02": {
      "source": "CORRIDOR_DETECTOR",
      "severity": "WARNING",
      "bus_id": "BUS-02",
      "paired_bus_id": "BUS-01",
      "route_id": "L05",
      "direction": "OUTBOUND",
      "corridor_key": "L05|OUTBOUND",
      "physical_spacing_m": 95.5,
      "headway_ratio": 0.46,
      "headway_deviation_sec": -260
    }
  },
  "bunched_pairs": [ ... ],             # only WARNING/SEVERE pairs
  "corridor_states": [                  # one entry per corridor
    {
      "route_id": "L05",
      "direction": "OUTBOUND",
      "corridor_key": "L05|OUTBOUND",
      "bus_count": 3,
      "bunched_pair_count": 1
    }
  ]
}
```

The detector runs before the XGBoost classifier in `/predict/batch`. Its output is attached to each bus result as the `bunching` field. The XGBoost classifier's risk probability field is kept alongside it for forward-looking risk assessment.

---

## 5. Terminal ETA Aggregation

Implemented in `ml_service/terminal_eta.py` (`compute_terminal_eta`).

### Definition

Terminal ETA is the total predicted time remaining from a bus's current position to the last stop of its corridor. It is a pure sum over every remaining stop in the corridor's direction-ordered stop sequence:

```
terminal_eta_sec = Σ (segment_eta_sec[i] + dwell_sec[i])  for i = next_stop_index to last_stop - 1
                 + segment_eta_sec[last_stop]
```

The terminal's own dwell is excluded (the trip ends on arrival, not departure).

### Direction-Aware Stop Sequences

- **OUTBOUND**: aggregation walks the canonical stop sequence in ascending order (origin → terminal).
- **INBOUND**: aggregation walks the mirrored, reversed stop sequence. The INBOUND sequence is never derived by reversing the OUTBOUND sequence at query time; it is a separately stored ordered sequence in `route_stops` whose `direction` column is `INBOUND`. The `mirror_sequence()` function in `terminal_eta.py` describes how the INBOUND sequence is built from the OUTBOUND sequence during corridor setup.

INBOUND and OUTBOUND sequences are never mixed in a single aggregation. The bus's `direction` field determines which sequence is consulted.

### Zero-at-Terminal Boundary

When `next_stop_index >= len(ordered_stops)`, the bus is at or past the terminal. The function returns:

```python
TerminalEtaResult(terminal_eta_sec=0.0, remaining_stop_count=0, ...)
```

### Aggregation Math (example)

For a bus at stop index 3 on a 7-stop OUTBOUND corridor with the following remaining stops:

| Stop | segment_eta_sec | dwell_sec |
| --- | --- | --- |
| S04 | 45.0 | 20.0 |
| S05 | 38.0 | 15.0 |
| S06 | 52.0 | 18.0 |
| S07 (terminal) | 41.0 | — |

```
terminal_eta_sec = (45 + 20) + (38 + 15) + (52 + 18) + 41 = 229 s
travel_component_sec = 45 + 38 + 52 + 41 = 176 s
dwell_component_sec = 20 + 15 + 18 = 53 s
```

### Property Guarantees

- `terminal_eta_sec >= segment_eta_sec` of the next stop (Terminal ETA dominance).
- For a bus at stop `k` versus a bus at stop `k+1` on the same corridor, `terminal_eta(k) >= terminal_eta(k+1)` (monotonicity along stop progression).
- `terminal_eta_sec == 0` when the bus is at or past the last stop.
- For symmetric mirrored corridors, the total travel component is the same in both directions.

---

## 6. XGBoost Models

### ETA Residual Regressor (`xgb_link_eta.json`)

Predicts the non-negative delay residual added on top of the kinematic travel time for one bus–segment:

```
segment_eta_sec = max(3.0, kinematic_base_sec + max(0.0, XGBRegressor(features)))
```

**Features (11):** `kinematic_base_sec`, `seg_dist_m`, `live_speed_mps`, `link_speed_mps`, `congestion_idx`, `demand_factor`, `stop_q_factor`, `waiting_pax`, `load_ratio`, `forward_headway_sec`, `is_next_stop`.

When the booster is unloaded, the result degrades to the kinematic base (`max(3.0, kinematic_base_sec)`).

### Bunching Risk Classifier (`xgb_bunching.json`)

Predicts `P(bunching)` for a bus–segment before physical convergence occurs.

**Features (7):** `headway_ratio`, `physical_spacing_m`, `closing_speed_kmh`, `queue_imbalance`, `stop_q_factor`, `congestion_idx`, `demand_factor`.

The deterministic corridor detector (`bunching.py`) runs first and provides the authoritative live severity level. The XGBoost classifier's probability is included in the response for forward-looking risk tracking.

### Training Data Precedence

| Priority | Source | Condition |
| --- | --- | --- |
| 1 | `MONGODB` | `use_mongodb=true` and `stop_passage_events >= 200` and `bus_telemetry >= 200` |
| 2 | `SIM_TRAJECTORIES` | Exported simulator rollouts at `ml_service/artifacts/sim_trajectories.json` |
| 3 | `SYNTHETIC_FALLBACK` | Kinematic synthetic rollout generator (last resort) |

The training source is always reported in the response provenance.

---

## 7. Engine Provenance

Every prediction, training, and optimization response from the ML Service carries a `provenance` object. The Orchestrator forwards it unmodified.

### Prediction Provenance Fields

| Field | Values | Meaning |
| --- | --- | --- |
| `engine` | `FASTAPI_XGBOOST` / `KINEMATIC_FALLBACK` | Whether XGBoost ran or fell back to kinematic |
| `fallback` | `true` / `false` | True when any booster was missing |
| `eta_booster_loaded` | boolean | ETA regressor status |
| `bunch_booster_loaded` | boolean | Bunching classifier status |
| `model_source` | `XGBOOST_JSON_TREES` / `SYNTHETIC_FALLBACK` / `null` | How the loaded boosters were produced |
| `training_source` | `MONGODB` / `SIM_TRAJECTORIES` / `SYNTHETIC_FALLBACK` / `UNKNOWN` | Where training data came from |
| `reason` | string / `null` | Explanation when fallback or unknown |

### Optimization (Holding) Provenance Fields

| Field | Values | Meaning |
| --- | --- | --- |
| `solver` | `OR_TOOLS_CP_SAT` / `HEURISTIC_FALLBACK` | Solver that ran |
| `fallback` | `true` / `false` | True when OR-Tools CP-SAT was not used |
| `status` | `OPTIMIZED` / `FALLBACK` | CP-SAT solver status |
| `ortools_available` | boolean | Whether `ortools` is installed |
| `reason` | string | Explanation of solver choice or fallback |

### Planning Data Source Fields

| Field | Values | Meaning |
| --- | --- | --- |
| `kind` | `MONGODB` / `SIM_TRAJECTORIES` / `REQUEST_PARAMETERS` | Input data origin |
| `fallback` | `true` / `false` | True when no historical statistics were applied |
| `history_applied` | boolean | Whether historical delay/CV actually influenced the solve |
| `reason` | string / `null` | Explanation when degraded or overridden |

### Fallback Labels

| Label | Meaning |
| --- | --- |
| `KINEMATIC_FALLBACK` | XGBoost boosters are unloaded; Segment ETA falls back to `max(3.0, kinematic_base_sec)` |
| `HEURISTIC_FALLBACK` | OR-Tools CP-SAT unavailable; staggered deterministic heuristic applied |
| `DISCRETE_PLANNING_SOLVER` | OR-Tools CP-SAT unavailable; deterministic discrete planning search applied |
| `SYNTHETIC_FALLBACK` | Training data not available; models trained on synthetic kinematic data |
| `REQUEST_PARAMETERS` | No historical telemetry statistics available; planning suggestion from request parameters only |

---

## 8. Holding Optimization (CP-SAT)

Implemented in `ml_service/optimizer.py` (`solve_holding_optimization`).

The solver operates per corridor `(routeId, direction)`. INBOUND and OUTBOUND buses are never mixed in one solver call.

### Algorithm

1. **Sort** buses from leader (most advanced `progress_m`) to tail.
2. **Pin the corridor leader**: the leader's hold upper bound is fixed at 0 s.
3. **Pairwise minimum headway constraint**: for each consecutive pair `(i-1, i)`, the CP-SAT model enforces `departure[i] >= departure[i-1] + min_headway_sec`.
4. **Objective**: minimize a weighted sum of:
   - Per-bus passenger-weighted delay: `hold[i] × (onboard_pax + waiting_pax)`
   - Headway deviation from scheduled: `|departure[i] - departure[i-1] - scheduled_headway_sec|`
5. **Stop anchoring**: each decision includes `target_stop_id` and `target_stop_name` so the MQTT command anchors the hold at the upcoming control stop, not mid-link.

### Decision Output (per bus)

```json
{
  "bus_id": "BUS-02",
  "recommended_hold_sec": 35,
  "target_stop_id": "S04",
  "target_stop_name": "Avenue Mohammed V",
  "expected_post_hold_headway_sec": 440
}
```

The corridor leader always has `recommended_hold_sec: 0`.

### Fallback

When OR-Tools CP-SAT is unavailable or returns an infeasible model, a staggered deterministic heuristic is applied and the response labels the solver as `HEURISTIC_FALLBACK`.

---

## 9. Planning Optimization (CP-SAT)

Implemented in `ml_service/optimizer.py` (`solve_planning_optimization`).

### Inputs

- `one_way_cycle_time_min`, `available_fleet_count`, `demand_multiplier`, `service_start`, `service_end`
- Historical corridor statistics read from MongoDB via `mongo_loader.fetch_route_historical_stats` when available: `headway_cv_pct`, `mean_excess_delay_sec`

### CP-SAT Model Variables

- `headway_min ∈ [4, 25]` (integer minutes)
- `layover_min ∈ [min_layover, min_layover + 6]` (integer minutes)
- `fleet_count ∈ [2, available_fleet_count]` (integer)

### Hard Feasibility Constraint

```
fleet_count × headway_min ≥ 2 × (one_way_cycle_time_min + layover_min)
```

This guarantees that the available fleet covers the full round-trip cycle.

### Objective

Minimize a weighted combination of:
- Expected waiting time (`headway / 2`)
- Deviation from the planner's target headway
- Fleet operating cost
- Excess layover
- Idle slack

### Output

```json
{
  "headway_min": 8,
  "layover_min": 6,
  "fleet_count": 5,
  "block_count": 5,
  "utilization_pct": 87.5,
  "estimated_daily_trips": 90,
  "rationale": "8-minute headway fits 5 buses over the 60-minute round trip plus 6-minute recovery",
  "status": "OPTIMIZED",
  "solver": "OR_TOOLS_CP_SAT"
}
```

---

## 10. Prediction-vs-Actual ML Audit Flow

```
Simulator Worker
    │
    ├─ Bus departs a stop
    ├─ Compares predicted Segment ETA (issued at previous stop)
    │   with actual travel time just measured
    └─ Publishes transit/telemetry/ml_audit
         │
         ▼
Orchestrator — TelemetryIngestionService
    │
    └─ Persists to ml_prediction_audits (MongoDB)
         │
         ▼
ML Service — mongo_loader.py
    │
    └─ Read during retraining:
        ├─ Drift metrics: mean absolute error, bias per engine label
        ├─ Feature importance recalculation
        └─ Training corpus update for next XGBoost fit
```

Each audit document records `predictedSegmentEtaSec`, `actualSegmentEtaSec`, `predictedTerminalEtaSec`, `actualTerminalEtaSec`, and the `engine` label. This allows comparing `FASTAPI_XGBOOST` predictions against `KINEMATIC_FALLBACK` predictions over time to track when model retraining improves accuracy.

---

## 11. Supporting Python Tooling

Pinned in `ml_service/requirements.txt`:

| Package | Role |
| --- | --- |
| `pandas` | Mongo-sourced training matrix construction, feature engineering |
| `scikit-learn` | Time-ordered backtesting metrics, bunching-probability calibration, train/test splits |
| `optuna` | XGBoost hyperparameter search during retraining (`n_estimators`, `max_depth`, `learning_rate`, `subsample`) |
| `simpy` | Offline discrete-event replay of persisted trajectories for holding policy validation |
| `networkx` | Direction-aware stop adjacency graphs, terminal traversal, corridor stop sequence construction |
| `hypothesis` | Property-based tests in `ml_service/tests/test_properties.py` |
| `pytest`, `pytest-asyncio`, `httpx`, `pytest-cov` | Test infrastructure |
| `ruff`, `mypy` | Linting and type checking for the new pure modules (`terminal_eta.py`, `bunching.py`, `provenance.py`) |

LightGBM is a benchmark-only experiment and MLflow is an optional retrain-run reporting layer. Neither is part of the served inference path.
