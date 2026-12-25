"""Provenance tests for every ML Service endpoint path.

Validates: Requirements 11.1 (engine provenance on prediction, training, and
optimization responses) and the fallback labeling paths: unloaded boosters,
missing OR-Tools, synthetic training sources, and /status training-source
labeling. Handler functions are called directly with stubbed boosters /
solvers, mirroring the approach used by ``test_bunching.py``.
"""
from __future__ import annotations

import sys
import types
from pathlib import Path

sys.path.insert(
    0,
    str(Path(__file__).resolve().parents[2]),
)

import pytest  # noqa: E402

from ml_service import provenance as provenance_module  # noqa: E402
from ml_service.bunching import DETECTOR_SOURCE  # noqa: E402
from ml_service.mongo_loader import MongoStatus  # noqa: E402
from ml_service.provenance import (  # noqa: E402
    ENGINE_FASTAPI_XGBOOST,
    ENGINE_KINEMATIC_FALLBACK,
    MODEL_SOURCE_SYNTHETIC_FALLBACK,
    MODEL_SOURCE_XGBOOST_JSON_TREES,
    SOLVER_DISCRETE_PLANNING_SOLVER,
    SOLVER_HEURISTIC_FALLBACK,
    SOLVER_OR_TOOLS_CP_SAT,
    TRAINING_SOURCE_MONGODB,
    TRAINING_SOURCE_SIM_TRAJECTORIES,
    TRAINING_SOURCE_SYNTHETIC_FALLBACK,
    normalize_training_source,
    optimization_provenance,
    planning_data_source,
    training_provenance,
)


class _FakeBooster:
    def predict(self, dmatrix):
        return [0.0] * dmatrix.num_row()


class _NoOpBooster:
    """Booster whose predictions never run (presence is all that matters)."""


def _seg(base: float) -> dict:
    return {
        "kinematic_base_sec": base,
        "seg_dist_m": 300.0,
        "live_speed_mps": 7.0,
        "link_speed_mps": 7.5,
        "congestion_idx": 1.0,
        "demand_factor": 1.0,
        "stop_q_factor": 0.1,
        "waiting_pax": 5,
        "load_ratio": 0.5,
        "forward_headway_sec": 400.0,
        "is_next_stop": 1.0,
    }


def _bunch_features(**overrides) -> dict:
    payload = {
        "headway_ratio": 0.3,
        "physical_spacing_m": 40.0,
        "closing_speed_kmh": 4.0,
        "queue_imbalance": 2.0,
        "stop_q_factor": 0.1,
        "congestion_idx": 1.2,
        "demand_factor": 1.0,
    }
    payload.update(overrides)
    return payload


def _batch_request(ml_app, items):
    return ml_app.BatchPredictRequest(items=items)


def _bus_item(ml_app, bus_id, route_id=None, direction=None, **extra):
    payload = {
        "bus_id": bus_id,
        "segments": [_seg(60.0), _seg(90.0)],
        "bunch_features": ml_app.BunchFeatureInput(**_bunch_features()),
    }
    payload.update(extra)
    if route_id is not None:
        payload["route_id"] = route_id
    if direction is not None:
        payload["direction"] = direction
    return ml_app.BusBatchItem(**payload)


_META_MONGO = {
    "training_source": "MONGODB (casabus_db)",
    "source_kind": "MONGODB",
    "training_samples": 4200,
    "eta_samples": 2100,
    "bunch_samples": 2100,
    "xgboost_version": "2.1.0",
}

_META_SYNTHETIC = {
    "training_source": "Casabus Kinematic Rollouts (Synthetic Fallback)",
    "source_kind": "SYNTHETIC_FALLBACK",
    "training_samples": 16000,
    "eta_samples": 8000,
    "bunch_samples": 8000,
    "xgboost_version": "2.1.0",
}


@pytest.fixture(autouse=True)
def _isolated_app_state(monkeypatch):
    ml_app = __import__("ml_service.app", fromlist=["app"])
    saved = (
        ml_app._eta_booster,
        ml_app._bunch_booster,
        dict(ml_app._meta),
    )
    # Tests fully control booster/metadata state: loading must not retrain.
    monkeypatch.setattr(ml_app, "load_or_train_models", lambda: None)
    yield ml_app
    ml_app._eta_booster, ml_app._bunch_booster, ml_app._meta = saved
    # Forget any cached OR-Tools probe (fake-module installs included).
    provenance_module.reset_ortools_cache()


@pytest.fixture()
def ml_app(_isolated_app_state):
    return _isolated_app_state


def _loaded_state(ml_app, meta):
    ml_app._eta_booster = _NoOpBooster()
    ml_app._bunch_booster = _NoOpBooster()
    ml_app._meta = dict(meta)


def _unloaded_state(ml_app):
    ml_app._eta_booster = None
    ml_app._bunch_booster = None
    ml_app._meta = dict(_META_MONGO)


# ---------------------------------------------------------------------------
# /health and /status provenance
# ---------------------------------------------------------------------------


def test_health_provenance_with_loaded_boosters(ml_app):
    _loaded_state(ml_app, _META_MONGO)
    payload = ml_app.health()

    assert payload["engine"] == ENGINE_FASTAPI_XGBOOST
    assert payload["fallback"] is False
    prov = payload["provenance"]
    assert prov["engine"] == ENGINE_FASTAPI_XGBOOST
    assert prov["fallback"] is False
    assert prov["model_source"] == MODEL_SOURCE_XGBOOST_JSON_TREES
    assert prov["training_source"] == TRAINING_SOURCE_MONGODB
    assert prov["training_samples"] == 4200
    assert prov["eta_booster_loaded"] is True
    assert prov["bunch_booster_loaded"] is True
    # Backward-compatible keys remain present.
    for key in ("ok", "xgboostVersion", "numTreesEta", "trainingSource", "sourceKind"):
        assert key in payload


def test_health_provenance_marks_unloaded_boosters_as_fallback(ml_app):
    _unloaded_state(ml_app)
    payload = ml_app.health()

    assert payload["engine"] == ENGINE_KINEMATIC_FALLBACK
    assert payload["fallback"] is True
    prov = payload["provenance"]
    assert prov["engine"] == ENGINE_KINEMATIC_FALLBACK
    assert prov["fallback"] is True
    assert prov["boosters_loaded"] is False
    assert prov["eta_booster_loaded"] is False
    assert prov["bunch_booster_loaded"] is False
    assert prov["model_source"] is None
    assert "boosters" in prov["reason"]


def test_health_provenance_labels_synthetic_model_source(ml_app):
    _loaded_state(ml_app, _META_SYNTHETIC)
    prov = ml_app.health()["provenance"]

    # Boosters did run, so the engine stays XGBOOST, but the model source and
    # fallback flag expose the synthetic training data honestly.
    assert prov["engine"] == ENGINE_FASTAPI_XGBOOST
    assert prov["model_source"] == MODEL_SOURCE_SYNTHETIC_FALLBACK
    assert prov["training_source"] == TRAINING_SOURCE_SYNTHETIC_FALLBACK
    assert "synthetic" in prov["reason"]


def test_status_provenance_reports_training_source_and_solver_state(ml_app, monkeypatch):
    _loaded_state(ml_app, _META_MONGO)
    monkeypatch.setattr(
        ml_app,
        "get_mongo_status",
        lambda: MongoStatus(
            configured=False,
            connected=False,
            database="casabus_db",
            bus_telemetry_count=0,
            stop_passage_count=0,
            ml_audit_count=0,
        ),
    )
    payload = ml_app.status()

    prov = payload["provenance"]
    assert prov["prediction"]["engine"] == ENGINE_FASTAPI_XGBOOST
    assert prov["prediction"]["model_source"] == MODEL_SOURCE_XGBOOST_JSON_TREES
    training = prov["training"]
    assert training["training_source"] == TRAINING_SOURCE_MONGODB
    assert training["training_source_label"] == "MONGODB (casabus_db)"
    assert training["fallback"] is False
    assert training["training_samples"] == 4200
    assert training["eta_samples"] == 2100
    assert training["bunch_samples"] == 2100
    solver = prov["solver"]
    assert solver["fallback"] == (not provenance_module.ortools_available())
    if provenance_module.ortools_available():
        assert solver["solver"] == SOLVER_OR_TOOLS_CP_SAT
    else:
        assert solver["solver"] is None
        assert "ortools" in solver["reason"].lower()
    # Legacy keys kept.
    assert payload["modelMeta"]["source_kind"] == "MONGODB"
    assert "mongodb" in payload


def test_status_provenance_labels_unknown_metadata_source(ml_app, monkeypatch):
    _loaded_state(ml_app, {"training_source": "UNLOADED", "source_kind": "NONE"})
    monkeypatch.setattr(
        ml_app,
        "get_mongo_status",
        lambda: MongoStatus(
            configured=False,
            connected=False,
            database=None,
            bus_telemetry_count=0,
            stop_passage_count=0,
            ml_audit_count=0,
        ),
    )
    prov = ml_app.status()["provenance"]

    assert normalize_training_source("NONE") == "UNKNOWN"
    assert prov["prediction"]["training_source"] == "UNKNOWN"
    assert prov["training"]["training_source"] == "UNKNOWN"
    assert prov["prediction"]["model_source"] == MODEL_SOURCE_XGBOOST_JSON_TREES
    assert "metadata" in prov["prediction"]["reason"]


# ---------------------------------------------------------------------------
# /predict/batch provenance
# ---------------------------------------------------------------------------


def _two_bus_items(ml_app):
    return [
        _bus_item(ml_app, "L1", route_id="routeA", direction="OUTBOUND", progress_m=10_000.0),
        _bus_item(
            ml_app,
            "T1",
            route_id="routeA",
            direction="OUTBOUND",
            progress_m=9_960.0,
            observed_headway_sec=150.0,
            scheduled_headway_sec=600.0,
        ),
    ]


def test_predict_batch_provenance_with_loaded_boosters(ml_app):
    _loaded_state(ml_app, _META_MONGO)
    ml_app._eta_booster = _FakeBooster()
    ml_app._bunch_booster = _FakeBooster()

    payload = ml_app.predict_batch(_batch_request(ml_app, _two_bus_items(ml_app)))

    assert payload["engine"] == ENGINE_FASTAPI_XGBOOST
    assert payload["fallback"] is False
    prov = payload["provenance"]
    assert prov["engine"] == ENGINE_FASTAPI_XGBOOST
    assert prov["model_source"] == MODEL_SOURCE_XGBOOST_JSON_TREES
    assert prov["training_source"] == TRAINING_SOURCE_MONGODB
    assert prov["reason"] is None

    for result in payload["results"]:
        assert result["provenance"] == prov
        assert result["bunching_risk"]["source"] == "XGBOOST_CLASSIFIER"
        assert result["bunching_risk"]["fallback"] is False
        assert result["bunching_prob"] == pytest.approx(0.01)
        assert result["segment_eta_sec"] == [60.0, 90.0]
        assert result["bunching"]["source"] == DETECTOR_SOURCE

    trailing = {r["bus_id"]: r for r in payload["results"]}["T1"]
    assert trailing["bunching"]["severity"] == "SEVERE"
    assert trailing["bunching"]["paired_bus_id"] == "L1"
    assert payload["bunching_source"] == DETECTOR_SOURCE


def test_predict_batch_provenance_marks_unloaded_boosters(ml_app):
    _unloaded_state(ml_app)

    payload = ml_app.predict_batch(_batch_request(ml_app, _two_bus_items(ml_app)))

    # No engine that did not run is claimed.
    assert payload["engine"] == ENGINE_KINEMATIC_FALLBACK
    assert payload["fallback"] is True
    prov = payload["provenance"]
    assert prov["engine"] == ENGINE_KINEMATIC_FALLBACK
    assert prov["fallback"] is True
    assert prov["eta_engine"] == ENGINE_KINEMATIC_FALLBACK
    assert prov["bunching_classifier_source"] == "UNLOADED_XGBOOST_CLASSIFIER"
    assert "unloaded" in prov["reason"]

    by_id = {r["bus_id"]: r for r in payload["results"]}
    for result in payload["results"]:
        assert result["provenance"] == prov
        # Kinematic fallback ETA: segment ETA equals the kinematic base.
        assert result["segment_eta_sec"] == [60.0, 90.0]
        assert result["bunching_prob"] is None
        assert result["bunching_risk"]["source"] == "UNLOADED_XGBOOST_CLASSIFIER"
        assert result["bunching_risk"]["fallback"] is True
        assert result["bunching_risk"]["probability"] is None
    # Deterministic detector state survives the fallback path untouched.
    assert by_id["T1"]["bunching"]["severity"] == "SEVERE"
    assert by_id["T1"]["bunching"]["paired_bus_id"] == "L1"
    assert payload["bunching_source"] == DETECTOR_SOURCE
    assert payload["bunched_pairs"][0]["bus_id"] == "T1"


# ---------------------------------------------------------------------------
# /train provenance
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "kind,label,fallback",
    [
        ("MONGODB", "MONGODB (casabus_db)", False),
        ("SIM_TRAJECTORIES", "Casabus Simulator Rollouts", False),
        ("SYNTHETIC_FALLBACK", "Casabus Kinematic Rollouts (Synthetic Fallback)", True),
    ],
)
def test_retrain_attaches_training_provenance(ml_app, monkeypatch, kind, label, fallback):
    meta = {
        "training_source": label,
        "source_kind": kind,
        "training_samples": 5000,
        "eta_samples": 2500,
        "bunch_samples": 2500,
        "eta_trees": 48,
        "bunch_trees": 36,
        "xgboost_version": "2.1.0",
        "trained_at": "2024-01-01T00:00:00+00:00",
    }
    monkeypatch.setattr(ml_app, "train_and_export", lambda use_mongodb: dict(meta))

    payload = ml_app.retrain(ml_app.TrainRequest(use_mongodb=False))

    prov = payload["provenance"]
    assert prov["engine"] == "FASTAPI_XGBOOST_TRAINER"
    assert prov["training_source"] == kind
    assert prov["source_kind"] == kind
    assert prov["training_source_label"] == label
    assert prov["fallback"] is fallback
    assert prov["training_samples"] == 5000
    assert prov["eta_samples"] == 2500
    assert prov["bunch_samples"] == 2500
    if fallback:
        assert "synthetic" in prov["reason"]
    else:
        assert prov["reason"]
    # Legacy training-source keys remain top-level for existing clients.
    assert payload["training_source"] == label
    assert payload["source_kind"] == kind
    assert payload["training_samples"] == 5000


def test_training_provenance_unit_labels_every_source_kind():
    prov = training_provenance({"source_kind": "SIM_TRAJECTORIES"})
    assert prov["training_source"] == TRAINING_SOURCE_SIM_TRAJECTORIES
    assert prov["fallback"] is False
    prov = training_provenance(None)
    assert prov["training_source"] == "UNKNOWN"
    assert prov["fallback"] is False


# ---------------------------------------------------------------------------
# /optimize/holdings and /optimize/planning provenance
# ---------------------------------------------------------------------------


def _holding_request(ml_app):
    return ml_app.CorridorHoldingOptimizationRequest(
        corridor_id="routeA|OUTBOUND",
        scheduled_headway_sec=600,
        buses=[
            ml_app.BusHoldingOptimizationInput(
                bus_id="L1",
                route_id="routeA",
                scheduled_headway_sec=600,
                current_headway_sec=600,
                scheduled_arrival_sec=1000,
                estimated_arrival_sec=1000,
                passenger_load=30,
                waiting_passengers=10,
                next_stop_id="stop_12",
                next_stop_name="Herói",
            ),
            ml_app.BusHoldingOptimizationInput(
                bus_id="T1",
                route_id="routeA",
                scheduled_headway_sec=600,
                current_headway_sec=120,
                scheduled_arrival_sec=1060,
                estimated_arrival_sec=1060,
                passenger_load=45,
                waiting_passengers=22,
                next_stop_id="stop_12",
                next_stop_name="Herói",
            ),
        ],
    )


def _planning_request(ml_app, **overrides):
    payload = {
        "route_id": "routeA",
        "one_way_cycle_time_min": 45,
        "current_headway_min": 8,
        "current_layover_min": 6,
        "current_fleet_count": 4,
        "available_fleet_count": 8,
        "demand_multiplier": 1.2,
    }
    payload.update(overrides)
    return ml_app.PlanningOptimizationRequest(**payload)


def _install_fake_ortools(monkeypatch):
    """Make the optimizer's in-function ortools import resolve to a stub."""
    ortools_mod = types.ModuleType("ortools")
    sat_mod = types.ModuleType("ortools.sat")
    py_mod = types.ModuleType("ortools.sat.python")
    cp_mod = types.ModuleType("ortools.sat.python.cp_model")

    class _Expr:
        """Minimal linear-expression stand-in supporting optimizer arithmetic."""

        def __add__(self, other):
            return self

        def __radd__(self, other):
            return self

        def __sub__(self, other):
            return self

        def __rsub__(self, other):
            return self

        def __mul__(self, other):
            return self

        def __rmul__(self, other):
            return self

        def __eq__(self, other):
            return ("constraint",)

        def __ge__(self, other):
            return ("constraint",)

        __hash__ = object.__hash__

    class _Var(_Expr):
        pass

    class _CpModel:
        def NewIntVar(self, lo, hi, name):
            return _Var()

        def Add(self, expr):
            return None

        def AddMultiplicationEquality(self, target, exprs):
            return None

        def AddAbsEquality(self, target, expr):
            return None

        def Minimize(self, objective):
            return None

    class _CpSolver:
        def __init__(self):
            self.parameters = types.SimpleNamespace(max_time_in_seconds=0.0)

        def Solve(self, model):
            return 4  # OPTIMAL

        def Value(self, var):
            return 6

    cp_mod.CpModel = _CpModel
    cp_mod.CpSolver = _CpSolver
    cp_mod.OPTIMAL = 4
    cp_mod.FEASIBLE = 2
    ortools_mod.sat = sat_mod
    sat_mod.python = py_mod
    py_mod.cp_model = cp_mod
    for name, mod in (
        ("ortools", ortools_mod),
        ("ortools.sat", sat_mod),
        ("ortools.sat.python", py_mod),
        ("ortools.sat.python.cp_model", cp_mod),
    ):
        monkeypatch.setitem(sys.modules, name, mod)
    provenance_module.reset_ortools_cache()
    return cp_mod


def test_holdings_provenance_labels_cp_sat_when_solver_present(ml_app, monkeypatch):
    _install_fake_ortools(monkeypatch)

    payload = ml_app.optimize_holdings(_holding_request(ml_app))

    assert payload["solver"] == SOLVER_OR_TOOLS_CP_SAT
    assert payload["status"] == "OPTIMIZED"
    prov = payload["provenance"]
    assert prov["solver"] == SOLVER_OR_TOOLS_CP_SAT
    assert prov["status"] == "OPTIMIZED"
    assert prov["fallback"] is False
    assert prov["ortools_available"] is True
    assert "CP-SAT solved" in prov["reason"]
    # Decision shape (stop-anchored) is untouched.
    assert payload["decisions"]
    for decision in payload["decisions"]:
        assert decision["target_stop_id"] == "stop_12"
        assert decision["target_stop_name"] == "Herói"
        assert "recommended_hold_sec" in decision


def test_holdings_provenance_labels_heuristic_fallback_when_ortools_missing(ml_app, monkeypatch):
    monkeypatch.delitem(sys.modules, "ortools", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python.cp_model", raising=False)
    provenance_module.reset_ortools_cache()

    payload = ml_app.optimize_holdings(_holding_request(ml_app))

    assert payload["solver"] == SOLVER_HEURISTIC_FALLBACK
    prov = payload["provenance"]
    assert prov["solver"] == SOLVER_HEURISTIC_FALLBACK
    assert prov["fallback"] is True
    assert prov["ortools_available"] is False
    assert "ortools" in prov["reason"].lower()
    assert payload["decisions"]
    # Leader keeps zero hold even in the fallback path.
    leader = next(d for d in payload["decisions"] if d["bus_id"] == "L1")
    assert leader["recommended_hold_sec"] == 0


def _mongo_planning_history():
    return {
        "kind": "MONGODB",
        "stats_available": True,
        "stats": {
            "sample_count": 120,
            "mean_headway_sec": 470.0,
            "headway_cv_pct": 21.0,
            "mean_excess_delay_sec": 60.0,
            "data_source": "MONGODB",
            "stats_available": True,
        },
        "sample_count": 120,
        "reason": None,
        "unavailable_reason_code": None,
        "configured": True,
        "connected": True,
    }


def _trajectory_planning_history():
    return {
        "kind": "SIM_TRAJECTORIES",
        "stats_available": True,
        "stats": {
            "sample_count": 3977,
            "mean_headway_sec": 512.4,
            "headway_cv_pct": 27.3,
            "mean_excess_delay_sec": 104.0,
            "data_source": "SIM_TRAJECTORIES",
            "stats_available": True,
        },
        "sample_count": 3977,
        "reason": (
            "persisted telemetry statistics unavailable; exported simulator "
            "trajectory statistics applied"
        ),
        "unavailable_reason_code": None,
        "configured": True,
        "connected": True,
    }


def _unavailable_planning_history(
    code="INSUFFICIENT_SAMPLES",
    message=(
        "MongoDB configured but route routeA has only 3 persisted telemetry "
        "documents (needs at least 20 recent headway samples)"
    ),
    configured=True,
    connected=True,
):
    return {
        "kind": None,
        "stats_available": False,
        "stats": None,
        "sample_count": None,
        "reason": message + "; no exported trajectory statistics available",
        "unavailable_reason_code": code,
        "configured": configured,
        "connected": connected,
    }


def test_planning_provenance_labels_cp_sat_and_mongo_history(ml_app, monkeypatch):
    _install_fake_ortools(monkeypatch)
    monkeypatch.setattr(
        ml_app, "fetch_planning_history", lambda route_id: _mongo_planning_history()
    )

    payload = ml_app.optimize_planning(_planning_request(ml_app))

    assert payload["solver"] == SOLVER_OR_TOOLS_CP_SAT
    assert payload["status"] == "OPTIMAL"
    prov = payload["provenance"]
    assert prov["solver"] == SOLVER_OR_TOOLS_CP_SAT
    assert prov["status"] == "OPTIMAL"
    assert prov["fallback"] is False
    assert prov["data_source"]["kind"] == TRAINING_SOURCE_MONGODB
    assert prov["data_source"]["fallback"] is False
    assert prov["data_source"]["stats_available"] is True
    assert prov["data_source"]["sample_count"] == 120
    assert prov["data_source"]["history_applied"] is True
    assert prov["data_source"]["reason"] is None
    assert payload["mongo_stats_used"] is True
    assert payload["data_source"] == TRAINING_SOURCE_MONGODB
    assert payload["history_applied"] is True
    assert payload["history_sample_count"] == 120
    assert payload["degraded_reason"] is None
    assert payload["historical_delay_applied_sec"] == 60
    assert payload["historical_headway_cv_applied_pct"] == 21.0
    assert payload["history_detail"]["delay_sec_source"] == "HISTORY"
    assert payload["history_detail"]["headway_cv_source"] == "HISTORY"
    # Rationale stays consistent with the Mongo data source.
    assert "persisted telemetry" in payload["rationale"]
    assert "120" in payload["rationale"]
    # Legacy suggestion fields remain.
    for key in (
        "suggested_headway_min",
        "suggested_layover_min",
        "suggested_fleet_count",
        "round_trip_cycle_min",
        "rationale",
    ):
        assert key in payload


def test_planning_provenance_labels_exported_trajectory_statistics(ml_app, monkeypatch):
    monkeypatch.delitem(sys.modules, "ortools", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python.cp_model", raising=False)
    provenance_module.reset_ortools_cache()
    monkeypatch.setattr(
        ml_app,
        "fetch_planning_history",
        lambda route_id: _trajectory_planning_history(),
    )

    payload = ml_app.optimize_planning(_planning_request(ml_app))

    assert payload["solver"] == SOLVER_DISCRETE_PLANNING_SOLVER
    assert payload["data_source"] == TRAINING_SOURCE_SIM_TRAJECTORIES
    assert payload["data_source_label"] == "exported simulator trajectory statistics"
    assert payload["history_applied"] is True
    assert payload["history_sample_count"] == 3977
    assert payload["degraded_reason"] is None
    assert payload["mongo_stats_used"] is False
    assert payload["historical_delay_applied_sec"] == 104
    assert payload["history_note"] == (
        "persisted telemetry statistics unavailable; exported simulator "
        "trajectory statistics applied"
    )
    assert "exported simulator trajectory" in payload["rationale"]
    assert "3977" in payload["rationale"]
    prov = payload["provenance"]
    assert prov["solver"] == SOLVER_DISCRETE_PLANNING_SOLVER
    assert prov["fallback"] is True
    assert prov["data_source"]["kind"] == TRAINING_SOURCE_SIM_TRAJECTORIES
    assert prov["data_source"]["fallback"] is False
    assert prov["data_source"]["history_applied"] is True
    assert prov["data_source"]["sample_count"] == 3977
    assert "persisted telemetry statistics unavailable" in prov["data_source"]["reason"]


def test_planning_provenance_labels_empty_mongo_history_as_request_parameters(ml_app, monkeypatch):
    monkeypatch.delitem(sys.modules, "ortools", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python", raising=False)
    monkeypatch.delitem(sys.modules, "ortools.sat.python.cp_model", raising=False)
    provenance_module.reset_ortools_cache()
    # Mongo configured but route history is empty: labeled REQUEST_PARAMETERS
    # with the degraded reason naming the missing persisted samples.
    monkeypatch.setattr(
        ml_app,
        "fetch_planning_history",
        lambda route_id: _unavailable_planning_history(),
    )

    payload = ml_app.optimize_planning(_planning_request(ml_app))
    prov = payload["provenance"]

    assert payload["solver"] == SOLVER_DISCRETE_PLANNING_SOLVER
    assert payload["data_source"] == "REQUEST_PARAMETERS"
    assert payload["history_applied"] is False
    assert payload["history_sample_count"] is None
    assert payload["mongo_stats_used"] is False
    assert payload["historical_delay_applied_sec"] is None
    assert payload["historical_headway_cv_applied_pct"] is None
    assert payload["degraded_reason"] == (
        "MongoDB configured but route routeA has only 3 persisted telemetry "
        "documents (needs at least 20 recent headway samples); no exported "
        "trajectory statistics available"
    )
    assert payload["history_detail"]["unavailable_reason_code"] == "INSUFFICIENT_SAMPLES"
    assert payload["history_detail"]["configured"] is True
    assert payload["history_detail"]["connected"] is True
    assert payload["history_detail"]["delay_sec_source"] == "DEFAULT"
    assert "request parameters only" in payload["rationale"]
    # The degraded rationale never claims persisted-telemetry tuning.
    assert "persisted telemetry" not in payload["rationale"]

    prov = payload["provenance"]
    assert prov["solver"] == SOLVER_DISCRETE_PLANNING_SOLVER
    assert prov["fallback"] is True
    assert prov["ortools_available"] is False
    assert "ortools" in prov["reason"].lower()
    assert prov["data_source"]["kind"] == "REQUEST_PARAMETERS"
    assert prov["data_source"]["fallback"] is True
    assert prov["data_source"]["stats_available"] is False
    assert prov["data_source"]["sample_count"] is None
    assert prov["data_source"]["history_applied"] is False
    assert "persisted telemetry documents" in prov["data_source"]["reason"]
    assert "request parameters only" in prov["data_source"]["reason"]


def test_planning_provenance_labels_unconfigured_mongo_as_request_parameters(ml_app, monkeypatch):
    monkeypatch.setattr(
        ml_app,
        "fetch_planning_history",
        lambda route_id: _unavailable_planning_history(
            code="NOT_CONFIGURED",
            message=(
                "MONGODB_URI not configured; no persisted telemetry statistics "
                "available for planning"
            ),
            configured=False,
            connected=False,
        ),
    )

    payload = ml_app.optimize_planning(_planning_request(ml_app))
    prov = payload["provenance"]

    assert payload["data_source"] == "REQUEST_PARAMETERS"
    assert payload["history_applied"] is False
    assert payload["mongo_stats_used"] is False
    assert payload["history_detail"]["configured"] is False
    assert payload["history_detail"]["connected"] is False
    assert payload["history_detail"]["unavailable_reason_code"] == "NOT_CONFIGURED"
    assert "not configured" in payload["degraded_reason"]
    assert "request parameters only" in payload["rationale"]
    assert prov["data_source"]["kind"] == "REQUEST_PARAMETERS"
    assert "MONGODB_URI not configured" in prov["data_source"]["reason"]


def test_planning_request_history_overrides_mongo_stats_labeled_honestly(ml_app, monkeypatch):
    _install_fake_ortools(monkeypatch)
    monkeypatch.setattr(
        ml_app, "fetch_planning_history", lambda route_id: _mongo_planning_history()
    )

    payload = ml_app.optimize_planning(
        _planning_request(
            ml_app,
            historical_delay_mean_sec=120.0,
            historical_headway_cv_pct=30.0,
        )
    )
    prov = payload["provenance"]

    # Mongo statistics existed, so the kind stays MONGODB, but the flags and
    # rationale admit that request history produced the tuning values.
    assert payload["data_source"] == TRAINING_SOURCE_MONGODB
    assert payload["mongo_stats_used"] is True
    assert payload["history_applied"] is False
    assert payload["historical_delay_applied_sec"] is None
    assert payload["history_detail"]["delay_sec_source"] == "REQUEST"
    assert payload["history_detail"]["headway_cv_source"] == "REQUEST"
    assert payload["history_detail"]["delay_sec"] == 120.0
    assert payload["history_detail"]["headway_cv_pct"] == 30.0
    assert payload["history_input_detail"]["request_history_supplied"] is True
    assert "request-supplied history" in payload["rationale"]
    assert prov["data_source"]["kind"] == TRAINING_SOURCE_MONGODB
    assert prov["data_source"]["history_applied"] is False
    assert prov["data_source"]["sample_count"] == 120
    assert "took precedence" in prov["data_source"]["reason"]


def test_planning_data_source_unit_kinds_and_honesty():
    mongo = planning_data_source(
        mongo_stats_used=True, sample_count=140, history_applied=True
    )
    assert mongo["kind"] == TRAINING_SOURCE_MONGODB
    assert mongo["fallback"] is False
    assert mongo["reason"] is None

    trajectory = planning_data_source(
        trajectory_stats_used=True, sample_count=3977, history_applied=True
    )
    assert trajectory["kind"] == TRAINING_SOURCE_SIM_TRAJECTORIES
    assert trajectory["fallback"] is False
    assert "exported simulator trajectory statistics" in trajectory["reason"]

    request_only = planning_data_source(
        unavailable_reason="MONGODB_URI not configured; no persisted telemetry statistics"
    )
    assert request_only["kind"] == "REQUEST_PARAMETERS"
    assert request_only["fallback"] is True
    assert "request parameters only" in request_only["reason"]
    assert "MONGODB_URI not configured" in request_only["reason"]

    request_history = planning_data_source(request_supplied_history=True)
    assert request_history["kind"] == "REQUEST_PARAMETERS"
    assert "planning request" in request_history["reason"]

    overridden = planning_data_source(
        mongo_stats_used=True,
        request_history_overrode=True,
        history_applied=False,
    )
    assert overridden["kind"] == TRAINING_SOURCE_MONGODB
    assert "took precedence" in overridden["reason"]


def test_optimization_provenance_unit_mapping():
    primary = optimization_provenance(solver=SOLVER_OR_TOOLS_CP_SAT, status="OPTIMAL")
    assert primary["fallback"] is False
    assert primary["reason"] == "OR-Tools CP-SAT solved the model"

    heuristic = optimization_provenance(solver=SOLVER_HEURISTIC_FALLBACK, status="OPTIMIZED")
    assert heuristic["fallback"] is True
    assert "heuristic" in heuristic["reason"]

    planner = optimization_provenance(
        solver=SOLVER_DISCRETE_PLANNING_SOLVER,
        status="FEASIBLE",
        data_source=planning_data_source(
            mongo_stats_used=False, request_supplied_history=False
        ),
    )
    assert planner["fallback"] is True
    assert planner["data_source"]["fallback"] is True
