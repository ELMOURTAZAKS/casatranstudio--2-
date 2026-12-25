# UML Diagrams — Casabus Transit Studio

## 1. Use Case Diagram

```mermaid
flowchart LR
    Admin(("Admin"))
    Planner(("Transit Planner"))
    Dispatcher(("Live Dispatcher"))
    MLJob(("Automated ML &\nOptimizer Loop"))

    subgraph Platform["Casabus Transit Studio"]
        UC1["Monitor Live Fleet & Bunching (/live)"]
        UC2["Trigger Manual Stop Hold / Release"]
        UC3["Run CP-SAT Bunching Optimizer Preview & Apply"]
        UC4["Trigger / Resolve Corridor Incidents (/incidents)"]
        UC5["Draft, Validate, Block & Publish Plans (/planning)"]
        UC6["Request CP-SAT Optimal Plan Suggestion"]
        UC7["Commission & Reassign Fleet Buses (/fleet)"]
        UC8["Analyze OTP, CV, EWT & Time-Space (/analytics, /time-space)"]
        UC9["Inspect & Retrain XGBoost from MongoDB (/ml)"]
        UC10["Import/Export GTFS & SUMO Bundles (/studio)"]
        UC11["Manage Operator Roles & Audit Logs (/admin)"]
    end

    Dispatcher --> UC1
    Dispatcher --> UC2
    Dispatcher --> UC3
    Dispatcher --> UC4
    Dispatcher --> UC8

    Planner --> UC5
    Planner --> UC6
    Planner --> UC7
    Planner --> UC8
    Planner --> UC9

    Admin --> UC1
    Admin --> UC3
    Admin --> UC5
    Admin --> UC7
    Admin --> UC9
    Admin --> UC10
    Admin --> UC11

    MLJob --> UC9
    MLJob --> UC3
```

---

## 2. Class Diagram (Relational + MongoDB + Services)

```mermaid
classDiagram
    class DepotEntity {
        +String depotId
        +String name
        +Double lat
        +Double lng
        +Integer capacity
    }
    class RouteEntity {
        +String routeId
        +String shortName
        +String longName
        +Integer scheduledHeadwaySec
        +Double baseSpeedKmh
        +Double totalLengthMeters
    }
    class BusEntity {
        +String busId
        +String fleetCode
        +String routeId
        +String depotId
        +String status
        +Integer capacity
    }
    class DispatchPlanEntity {
        +String planId
        +String routeId
        +Integer version
        +String status
        +Integer scheduledHeadwaySec
        +Integer layoverMin
        +Integer targetFleetCount
        +Integer minRequiredFleet
    }
    class VehicleBlockEntity {
        +String blockId
        +String planId
        +String routeId
        +String assignedBusId
        +String pullOutTime
        +String pullInTime
        +String status
    }
    class IncidentEntity {
        +String incidentId
        +String corridorId
        +String incidentType
        +String severity
        +Double speedScale
        +String status
    }
    class SimulationRunEntity {
        +String id
        +Integer elapsedSimSec
        +String scenario
        +String demandRegime
        +Double headwayCv
        +Double onTimePct
    }
    class HoldingEventEntity {
        +String id
        +String busId
        +String routeId
        +String stopName
        +Integer holdDurationSec
        +String policyMode
    }

    class BusTelemetryDocument {
        +String runId
        +String busId
        +String routeId
        +String tripId
        +Double lat
        +Double lng
        +Double speedKmh
        +Long forwardHeadwaySec
        +Long physicalSpacingMeters
        +String bunchingStatus
        +Instant recordedAt
    }
    class StopPassageDocument {
        +String routeId
        +String busId
        +String stopId
        +Double distMeters
        +Double actualTravelSec
        +Double kinematicBaseSec
        +Double dwellSec
        +Integer waitingPax
        +Instant recordedAt
    }
    class MlPredictionAuditDocument {
        +String runId
        +String routeId
        +String busId
        +String engine
        +Double predictedEtaSec
        +Double actualEtaSec
        +Double bunchingProb
    }

    class TelemetryIngestionService {
        +processTelemetryMessage(topic, payload)
        -persistSnapshot(node, simTimeSec)
        -ingestHoldingEvent(node)
        -ingestStopPassage(node)
        -ingestMlAudit(node)
    }
    class FastApiOptimizationClient {
        +requestHoldingOptimization(payload)
        +requestPlanningOptimization(payload)
        +requestBatchPredictions(payload)
        +triggerMlRetrain(useMongoDb)
    }

    DepotEntity "1" --> "*" BusEntity : houses
    RouteEntity "1" --> "*" BusEntity : serves
    RouteEntity "1" --> "*" DispatchPlanEntity : versions
    DispatchPlanEntity "1" --> "*" VehicleBlockEntity : generates
    BusEntity "0..1" --> "*" VehicleBlockEntity : operates
    SimulationRunEntity "1" ..> "*" BusTelemetryDocument : links via runId
    TelemetryIngestionService --> BusTelemetryDocument : writes
    TelemetryIngestionService --> StopPassageDocument : writes
    TelemetryIngestionService --> MlPredictionAuditDocument : writes
    TelemetryIngestionService --> SimulationRunEntity : writes
    TelemetryIngestionService --> HoldingEventEntity : writes
```

---

## 3. Sequence Diagram A — Telemetry Collection (Simulation → MQTT → MongoDB → UI)

```mermaid
sequenceDiagram
    autonumber
    participant SUMO as Simulator / SUMO TraCI
    participant MQTT as Mosquitto MQTT Broker
    participant SB as Spring TelemetryIngestionService
    participant PG as PostgreSQL
    participant MG as MongoDB
    participant WS as Browser WebSocket (/ws)

    loop Every 500ms tick
        SUMO->>MQTT: PUBLISH transit/telemetry/snapshot (QoS 0)
        MQTT->>SB: Deliver snapshot JSON
        SB->>WS: Broadcast immediately (live map & KPIs)
        alt Every 10 simulated seconds
            SB->>PG: INSERT simulation_runs
            SB->>MG: insertMany(bus_telemetry)
        end
    end

    opt On stop arrival / dwell complete
        SUMO->>MQTT: PUBLISH transit/telemetry/stop_passage
        MQTT->>SB: Deliver stop passage record
        SB->>MG: INSERT stop_passage_events
    end

    opt On hold applied (manual or CP-SAT)
        SUMO->>MQTT: PUBLISH transit/telemetry/holding (QoS 1)
        MQTT->>SB: Deliver holding event
        SB->>PG: INSERT holding_events
    end
```

---

## 4. Sequence Diagram B — XGBoost Training & Live Inference

```mermaid
sequenceDiagram
    autonumber
    participant UI as ML Diagnostics (/ml)
    participant SB as Spring MlController
    participant ML as FastAPI ml_service
    participant LOADER as mongo_loader.py
    participant MG as MongoDB
    participant SIM as Simulator Engine

    UI->>SB: POST /api/ml/retrain { useMongoDb: true }
    SB->>ML: POST /train { use_mongodb: true }
    ML->>LOADER: load_training_matrices_from_mongo()
    LOADER->>MG: Query stop_passage_events & bus_telemetry
    alt >= 200 ETA & >= 200 bunch samples
        MG-->>LOADER: Real labeled simulation frames
        LOADER-->>ML: (X_eta, y_eta, X_bunch, y_bunch, "MONGODB")
    else Insufficient / offline
        LOADER-->>ML: None (fall back honestly to sim_trajectories.json / synthetic)
    end
    ML->>ML: Fit XGBRegressor (ETA residual) & XGBClassifier (bunching prob)
    ML-->>SB: { ok, source_kind, training_source, eta_samples, bunch_samples }
    SB-->>UI: Display exact model source & sample counts

    loop Periodic inference batch
        SIM->>ML: POST /predict/batch (segment kinematics + headway features)
        ML-->>SIM: { engine: "FASTAPI_XGBOOST", segment_eta_sec, bunching_prob }
        SIM->>MQTT: PUBLISH transit/telemetry/ml_audit
    end
```

---

## 5. Sequence Diagram C — Real-Time CP-SAT Bus Bunching Optimization

```mermaid
sequenceDiagram
    autonumber
    participant UI as Live Map / CP-SAT Modal
    participant SB as Spring DispatchController
    participant ML as FastAPI /optimize/holdings
    participant MQTT as Mosquitto (transit/commands/control)
    participant SIM as Simulator / SUMO TraCI

    UI->>SB: POST /api/v1/dispatch/optimize { routeId, maxHoldSec, apply: false }
    SB->>ML: POST /optimize/holdings (direction-sorted buses + next_stop_id)
    Note over ML: Direction leader upper_bound = 0s.<br/>Followers staggered via min_headway_sec<br/>so 3-bus convoy fans out (e.g. 0s / 35s / 70s).
    ML-->>SB: { solver: "OR_TOOLS_CP_SAT", decisions[] with target_stop_id }
    SB-->>UI: Preview before/after headway CV & stop-anchored holds

    UI->>SB: POST /api/v1/dispatch/optimize { ..., apply: true }
    SB->>ML: Re-solve / confirm
    loop Each decision with hold >= 10s
        SB->>MQTT: PUBLISH { type: "control:applyHold", busId, holdSec } (QoS 1)
    end
    MQTT->>SIM: Apply stop-anchored hold at upcoming stop
    SIM-->>UI: Live snapshot confirms regulating status
```

---

## 6. Sequence Diagram D — CP-SAT Planning Optimization Suggestion

```mermaid
sequenceDiagram
    autonumber
    participant UI as Planning Page (/planning)
    participant SB as Spring PlanningController
    participant ML as FastAPI /optimize/planning
    participant MG as MongoDB
    participant PG as PostgreSQL

    UI->>SB: POST /api/v1/planning/routes/{routeId}/optimize
    SB->>ML: Forward cycle time, fleet cap, demand & service span
    ML->>MG: fetch_route_historical_stats(routeId)
    MG-->>ML: Observed excess delay & headway CV
    Note over ML: OR-Tools CP-SAT minimizes<br/>wait time + fleet cost + slack<br/>s.t. fleet * headway >= 2*(oneWay + layover)
    ML-->>SB: { solver, suggested_headway_min, suggested_layover_min, suggested_fleet_count }
    SB-->>UI: Populate draft inputs + explain rationale
    UI->>PG: Save Draft -> Validate Blocks -> Assign Physical Buses -> Publish
```
