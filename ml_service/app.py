"""
Casabus Transit Studio — FastAPI ML (XGBoost) & Optimization (OR-Tools CP-SAT) Service.

Run locally:
  pip install -r ml_service/requirements.txt
  uvicorn ml_service.app:app --host 127.0.0.1 --port 8000
"""
from __future__ import annotations

import json
import os
from typing import List, Optional

import numpy as np
import xgboost as xgb
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from ml_service.bunching import (
    BunchingThresholds,
    DETECTOR_SOURCE,
    attach_bunching_state,
    detect_corridor_bunching,
)
from ml_service.mongo_loader import (
    fetch_planning_history,
    fetch_route_historical_stats,
    get_mongo_status,
)
from ml_service.optimizer import solve_holding_optimization, solve_planning_optimization
from ml_service.provenance import (
    CLASSIFIER_SOURCE_UNLOADED,
    CLASSIFIER_SOURCE_XGBOOST,
    ENGINE_FASTAPI_XGBOOST,
    ENGINE_KINEMATIC_FALLBACK,
    health_provenance,
    optimization_provenance,
    planning_data_source,
    prediction_provenance,
    status_provenance,
    training_provenance,
)
from ml_service.train_models import (
    ARTIFACTS_DIR,
    BUNCH_FEATURES,
    ETA_FEATURES,
    train_and_export,
)

app = FastAPI(title="Casabus XGBoost & CP-SAT Service", version="2.0.0")


# ---------------------------------------------------------------------------
# Pure scalar helper — testable without HTTP or model state
# ---------------------------------------------------------------------------

def compute_segment_eta(
    kinematic_base_sec: float,
    seg_dist_m: float,
    live_speed_mps: float,
    link_speed_mps: float,
    congestion_idx: float,
    demand_factor: float,
    stop_q_factor: float = 1.0,
    waiting_pax: float = 0.0,
    load_ratio: float = 0.5,
    forward_headway_sec: float = 300.0,
    is_next_stop: float = 1.0,
    *,
    eta_booster: "xgb.Booster | None" = None,
) -> float:
    """Return Segment ETA for one bus–segment feature vector.

    When *eta_booster* is ``None`` (ML models unavailable) the result degrades
    honestly to the kinematic-fallback path: ``max(3.0, max(2.0, kinematic_base_sec))``.
    When a booster is supplied the result is:
        ``max(3.0, max(2.0, kinematic_base_sec + max(0.0, residual)))``

    Both paths guarantee:
      * ``segment_eta_sec >= 0``           — never negative
      * ``segment_eta_sec >= kinematic_base_sec - 0.005``  — non-negative residual
        only (the 0.005 tolerance accounts for the two-decimal rounding in the
        final ``round(..., 2)`` step).

    **Validates: Requirements 3.1**
    """
    feature_row = [
        kinematic_base_sec,
        seg_dist_m,
        live_speed_mps,
        link_speed_mps,
        congestion_idx,
        demand_factor,
        stop_q_factor,
        waiting_pax,
        load_ratio,
        forward_headway_sec,
        is_next_stop,
    ]
    if eta_booster is not None:
        d = xgb.DMatrix(
            np.asarray([feature_row], dtype=np.float32),
            feature_names=ETA_FEATURES,
        )
        raw_residual = float(eta_booster.predict(d)[0])
        base = kinematic_base_sec + max(0.0, raw_residual)
    else:
        base = kinematic_base_sec
    return round(max(3.0, max(2.0, base)), 2)

_allowed_origins = [
    o.strip()
    for o in os.getenv(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:3000,http://127.0.0.1:3000,http://localhost:8080",
    ).split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)

_eta_booster: xgb.Booster | None = None
_bunch_booster: xgb.Booster | None = None
_meta: dict = {
    "eta_trees": 48,
    "bunch_trees": 36,
    "max_depth": 4,
    "training_samples": 0,
    "training_source": "UNLOADED",
    "source_kind": "NONE",
}


def load_or_train_models():
    global _eta_booster, _bunch_booster, _meta
    eta_path = ARTIFACTS_DIR / "xgb_link_eta.json"
    bunch_path = ARTIFACTS_DIR / "xgb_bunching.json"
    meta_path = ARTIFACTS_DIR / "model_meta.json"

    try:
        if not eta_path.exists() or not bunch_path.exists():
            _meta = train_and_export(use_mongodb=True)
        eta_b = xgb.Booster()
        eta_b.load_model(str(eta_path))
        bunch_b = xgb.Booster()
        bunch_b.load_model(str(bunch_path))
        _eta_booster = eta_b
        _bunch_booster = bunch_b
        if meta_path.exists():
            _meta = json.loads(meta_path.read_text(encoding="utf-8"))
    except Exception:
        _meta = train_and_export(use_mongodb=False)
        eta_b = xgb.Booster()
        eta_b.load_model(str(eta_path))
        bunch_b = xgb.Booster()
        bunch_b.load_model(str(bunch_path))
        _eta_booster = eta_b
        _bunch_booster = bunch_b


@app.on_event("startup")
def on_startup():
    load_or_train_models()


class SegmentFeatureInput(BaseModel):
    kinematic_base_sec: float
    seg_dist_m: float
    live_speed_mps: float
    link_speed_mps: float
    congestion_idx: float
    demand_factor: float
    stop_q_factor: float
    waiting_pax: float
    load_ratio: float
    forward_headway_sec: float
    is_next_stop: float


class BunchFeatureInput(BaseModel):
    headway_ratio: float
    physical_spacing_m: float
    closing_speed_kmh: float
    queue_imbalance: float
    stop_q_factor: float
    congestion_idx: float
    demand_factor: float


class BusBatchItem(BaseModel):
    bus_id: str
    segments: List[SegmentFeatureInput]
    bunch_features: BunchFeatureInput
    # Corridor identity + positioning for the deterministic bunching detector.
    # All optional so existing payloads keep validating unchanged.
    route_id: Optional[str] = None
    direction: Optional[str] = None
    progress_m: Optional[float] = None
    speed_mps: Optional[float] = None
    observed_headway_sec: Optional[float] = None
    scheduled_headway_sec: Optional[float] = None


class BatchPredictRequest(BaseModel):
    items: List[BusBatchItem]


class TrainRequest(BaseModel):
    use_mongodb: bool = True


class BusHoldingOptimizationInput(BaseModel):
    bus_id: str
    route_id: str
    scheduled_headway_sec: int
    current_headway_sec: int
    scheduled_arrival_sec: int
    estimated_arrival_sec: int
    passenger_load: int = 20
    waiting_passengers: int = 15
    max_hold_sec: int = 90
    min_headway_sec: int = 60
    next_stop_id: Optional[str] = None
    next_stop_name: Optional[str] = None


class CorridorHoldingOptimizationRequest(BaseModel):
    corridor_id: str
    scheduled_headway_sec: int
    buses: List[BusHoldingOptimizationInput]


class PlanningOptimizationRequest(BaseModel):
    route_id: str
    one_way_cycle_time_min: int
    current_headway_min: int = 8
    current_layover_min: int = 6
    current_fleet_count: int = 4
    available_fleet_count: int = 8
    demand_multiplier: float = 1.0
    historical_delay_mean_sec: Optional[float] = None
    historical_headway_cv_pct: Optional[float] = None
    target_headway_min: Optional[int] = None
    service_start: str = "05:30"
    service_end: str = "22:30"


@app.get("/health")
def health():
    if _eta_booster is None or _bunch_booster is None:
        load_or_train_models()
    provenance = health_provenance(
        eta_booster=_eta_booster,
        bunch_booster=_bunch_booster,
        model_meta=_meta,
    )
    return {
        "ok": True,
        "engine": provenance["engine"],
        "fallback": provenance["fallback"],
        "reason": provenance["reason"],
        "xgboostVersion": xgb.__version__,
        "numTreesEta": _meta.get("eta_trees", 48),
        "numTreesBunching": _meta.get("bunch_trees", 36),
        "maxDepth": _meta.get("max_depth", 4),
        "trainingSource": _meta.get("training_source", "UNKNOWN"),
        "sourceKind": _meta.get("source_kind", "UNKNOWN"),
        "provenance": provenance,
    }


@app.get("/status")
def status():
    mongo = get_mongo_status()
    return {
        **health(),
        "provenance": status_provenance(
            eta_booster=_eta_booster,
            bunch_booster=_bunch_booster,
            model_meta=_meta,
        ),
        "modelMeta": _meta,
        "mongodb": {
            "configured": mongo.configured,
            "connected": mongo.connected,
            "database": mongo.database,
            "busTelemetryCount": mongo.bus_telemetry_count,
            "stopPassageCount": mongo.stop_passage_count,
            "mlAuditCount": mongo.ml_audit_count,
            "error": mongo.error,
        },
    }


@app.post("/predict/batch")
def predict_batch(req: BatchPredictRequest):
    if _eta_booster is None or _bunch_booster is None:
        load_or_train_models()
    eta_booster = _eta_booster
    bunch_booster = _bunch_booster
    provenance = prediction_provenance(
        eta_booster=eta_booster,
        bunch_booster=bunch_booster,
        model_meta=_meta,
    )

    all_seg_rows: list[list[float]] = []
    seg_counts: list[int] = []
    bunch_rows: list[list[float]] = []

    for item in req.items:
        seg_counts.append(len(item.segments))
        for s in item.segments:
            all_seg_rows.append([
                s.kinematic_base_sec,
                s.seg_dist_m,
                s.live_speed_mps,
                s.link_speed_mps,
                s.congestion_idx,
                s.demand_factor,
                s.stop_q_factor,
                s.waiting_pax,
                s.load_ratio,
                s.forward_headway_sec,
                s.is_next_stop,
            ])
        bf = item.bunch_features
        bunch_rows.append([
            bf.headway_ratio,
            bf.physical_spacing_m,
            bf.closing_speed_kmh,
            bf.queue_imbalance,
            bf.stop_q_factor,
            bf.congestion_idx,
            bf.demand_factor,
        ])

    seg_preds: list[float] = []
    if all_seg_rows:
        if eta_booster is not None:
            d_eta = xgb.DMatrix(np.asarray(all_seg_rows, dtype=np.float32), feature_names=ETA_FEATURES)
            raw_residuals = [float(x) for x in eta_booster.predict(d_eta)]
            seg_preds = [
                max(2.0, all_seg_rows[i][0] + max(0.0, raw_residuals[i]))
                for i in range(len(all_seg_rows))
            ]
        else:
            # Unloaded booster fallback: never claim an engine that did not
            # run. Segment ETA degrades to the kinematic base travel time.
            seg_preds = [max(2.0, row[0]) for row in all_seg_rows]

    bunch_probs: list[float] = []
    if bunch_rows and bunch_booster is not None:
        d_bunch = xgb.DMatrix(np.asarray(bunch_rows, dtype=np.float32), feature_names=BUNCH_FEATURES)
        bunch_probs = [float(x) for x in bunch_booster.predict(d_bunch)]

    results = []
    cursor = 0
    for idx, item in enumerate(req.items):
        cnt = seg_counts[idx]
        item_segs = seg_preds[cursor : cursor + cnt]
        cursor += cnt
        if idx < len(bunch_probs):
            classifier_prob = round(
                float(np.clip(bunch_probs[idx], 0.01, 0.99)),
                4,
            )
            bunching_risk: dict = {
                "source": CLASSIFIER_SOURCE_XGBOOST,
                "probability": classifier_prob,
                "fallback": False,
            }
        else:
            # Classifier booster unavailable: report the absence honestly
            # instead of emitting a fabricated probability.
            classifier_prob = None
            bunching_risk = {
                "source": CLASSIFIER_SOURCE_UNLOADED,
                "probability": None,
                "fallback": True,
                "reason": provenance["reason"],
            }
        results.append({
            "bus_id": item.bus_id,
            "segment_eta_sec": [round(max(3.0, v), 2) for v in item_segs],
            "terminal_eta_sec": round(sum(max(3.0, v) for v in item_segs), 2) if item_segs else None,
            "bunching_prob": classifier_prob,
            "bunching_risk": bunching_risk,
            "provenance": provenance,
        })

    # Deterministic corridor detector runs ahead of the classifier: its output is
    # the authoritative live bunching state (severity + pair identifiers),
    # while the XGBoost probability above stays as forward-looking risk.
    detector_payloads = [
        {
            "bus_id": item.bus_id,
            "route_id": item.route_id,
            "direction": item.direction,
            "progress_m": item.progress_m,
            "speed_mps": item.speed_mps,
            "observed_headway_sec": item.observed_headway_sec,
            "scheduled_headway_sec": item.scheduled_headway_sec,
        }
        for item in req.items
    ]
    detection = detect_corridor_bunching(detector_payloads, BunchingThresholds.from_env())
    attach_bunching_state(results, detector_payloads, detection)

    return {
        "engine": provenance["engine"],
        "fallback": provenance["fallback"],
        "reason": provenance["reason"],
        "provenance": provenance,
        "bunching_source": DETECTOR_SOURCE,
        "corridor_bunching": detection["corridor_states"],
        "bunched_pairs": detection["bunched_pairs"],
        "results": results,
    }


@app.post("/train")
def retrain(req: TrainRequest | None = None):
    use_mongo = req.use_mongodb if req is not None else True
    info = train_and_export(use_mongodb=use_mongo)
    load_or_train_models()
    return {
        "ok": True,
        **info,
        "provenance": training_provenance(info),
    }


@app.post("/optimize/holdings")
def optimize_holdings(req: CorridorHoldingOptimizationRequest):
    result = solve_holding_optimization(
        corridor_id=req.corridor_id,
        scheduled_headway_sec=req.scheduled_headway_sec,
        buses=[b.model_dump() for b in req.buses],
    )
    result["provenance"] = optimization_provenance(
        solver=result.get("solver"),
        status=result.get("status"),
    )
    return result


@app.post("/optimize/planning")
def optimize_planning(req: PlanningOptimizationRequest):
    # Resolve history inputs with honest data-source labels (Task 4.4):
    # persisted Mongo telemetry statistics, exported trajectory statistics,
    # or request-parameters-only with a degraded reason.
    history = fetch_planning_history(req.route_id)
    stats = history.get("stats") if history.get("stats_available") else None

    request_delay = req.historical_delay_mean_sec
    request_cv = req.historical_headway_cv_pct
    if request_delay is not None:
        delay_sec, delay_source = float(request_delay), "REQUEST"
    elif stats is not None:
        delay_sec, delay_source = float(stats["mean_excess_delay_sec"]), "HISTORY"
    else:
        delay_sec, delay_source = 90.0, "DEFAULT"
    if request_cv is not None:
        cv_pct, cv_source = float(request_cv), "REQUEST"
    elif stats is not None:
        cv_pct, cv_source = float(stats["headway_cv_pct"]), "HISTORY"
    else:
        cv_pct, cv_source = 24.0, "DEFAULT"

    history_kind = history.get("kind")
    mongo_stats_used = history_kind == "MONGODB" and stats is not None
    trajectory_stats_used = history_kind == "SIM_TRAJECTORIES" and stats is not None
    history_applied = delay_source == "HISTORY" or cv_source == "HISTORY"
    request_history_supplied = (
        request_delay is not None or request_cv is not None
    )

    result = solve_planning_optimization(
        route_id=req.route_id,
        one_way_cycle_time_min=req.one_way_cycle_time_min,
        current_headway_min=req.current_headway_min,
        current_layover_min=req.current_layover_min,
        current_fleet_count=req.current_fleet_count,
        available_fleet_count=req.available_fleet_count,
        demand_multiplier=req.demand_multiplier,
        historical_delay_mean_sec=delay_sec,
        historical_headway_cv_pct=cv_pct,
        target_headway_min=req.target_headway_min,
        service_start=req.service_start,
        service_end=req.service_end,
        history={
            "kind": history_kind,
            "stats_available": stats is not None,
            "sample_count": history.get("sample_count"),
            "delay_applied": delay_source == "HISTORY",
            "cv_applied": cv_source == "HISTORY",
            "delay_source": delay_source,
            "cv_source": cv_source,
            "request_history_supplied": request_history_supplied,
            "unavailable_reason": history.get("reason"),
        },
    )
    result["mongo_stats_used"] = mongo_stats_used
    result["history_detail"] = {
        "kind": history_kind,
        "stats_available": stats is not None,
        "sample_count": history.get("sample_count"),
        "delay_sec_source": delay_source,
        "headway_cv_source": cv_source,
        "delay_sec": round(delay_sec, 2),
        "headway_cv_pct": round(cv_pct, 2),
        "unavailable_reason": history.get("reason"),
        "unavailable_reason_code": history.get("unavailable_reason_code"),
        "configured": history.get("configured"),
        "connected": history.get("connected"),
    }
    result["provenance"] = optimization_provenance(
        solver=result.get("solver"),
        status=result.get("status"),
        data_source=planning_data_source(
            mongo_stats_used=mongo_stats_used,
            trajectory_stats_used=trajectory_stats_used,
            request_supplied_history=request_history_supplied,
            stats_available=stats is not None,
            sample_count=(
                int(history["sample_count"])
                if stats is not None and history.get("sample_count") is not None
                else None
            ),
            history_applied=history_applied,
            request_history_overrode=request_history_supplied,
            unavailable_reason=history.get("reason"),
        ),
    )
    return result
