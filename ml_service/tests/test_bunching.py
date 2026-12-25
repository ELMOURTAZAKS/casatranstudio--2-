"""Unit tests for the deterministic corridor bunching detector.

Validates: Requirements 5.1, 5.2, 5.3
"""
from __future__ import annotations

import os
import sys

sys.path.insert(
    0,
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")),
)

from ml_service.bunching import (  # noqa: E402
    BunchingThresholds,
    DETECTOR_SOURCE,
    detect_corridor_bunching,
)


def _bus(bus_id, route, direction, progress, **extra):
    return {
        "bus_id": bus_id,
        "route_id": route,
        "direction": direction,
        "progress_m": progress,
        "speed_mps": 6.5,
        "scheduled_headway_sec": 600,
        "observed_headway_sec": 600,
        **extra,
    }


def test_corridor_isolation_never_flags_across_route_or_direction():
    # Two corridors each hold a genuinely bunched pair at identical positions.
    # Cross-corridor buses sit at near-identical progress values on purpose:
    # none of them may ever be paired together.
    fleet = [
        _bus("A1", "routeA", "OUTBOUND", 10_000),
        _bus("A2", "routeA", "OUTBOUND", 9_970, observed_headway_sec=200),
        _bus("B1", "routeB", "OUTBOUND", 10_001),
        _bus("B2", "routeB", "OUTBOUND", 9_971, observed_headway_sec=200),
        # Opposite direction of the SAME route as the first corridor: buses
        # sit at near-identical progress values to the OUTBOUND ones.
        _bus("C1", "routeA", "INBOUND", 10_002),
        _bus("C2", "routeA", "INBOUND", 9_972, observed_headway_sec=200),
        _bus("D1", "routeB", "INBOUND", 10_003),
        _bus("D2", "routeB", "INBOUND", 9_973, observed_headway_sec=200),
    ]
    out = detect_corridor_bunching(fleet)

    assert out["source"] == DETECTOR_SOURCE
    pairs = out["bunched_pairs"]
    assert pairs, "expected the in-corridor bunched pairs to be flagged"

    for pair in pairs:
        trailing = pair["bus_id"]
        leader = pair["paired_bus_id"]
        trailing_bus = next(b for b in fleet if b["bus_id"] == trailing)
        leader_bus = next(b for b in fleet if b["bus_id"] == leader)
        assert trailing_bus["route_id"] == leader_bus["route_id"]
        assert trailing_bus["direction"] == leader_bus["direction"]
        assert pair["route_id"] == trailing_bus["route_id"]
        assert pair["direction"] == trailing_bus["direction"]

    flagged_ids = {p["bus_id"] for p in pairs}
    assert flagged_ids == {"A2", "B2", "C2", "D2"}

    corridor_keys = {c["corridor_key"] for c in out["corridor_states"]}
    assert corridor_keys == {
        "routeA|OUTBOUND",
        "routeB|OUTBOUND",
        "routeA|INBOUND",
        "routeB|INBOUND",
    }
    for corridor in out["corridor_states"]:
        assert corridor["bus_count"] == 2
        assert corridor["bunched_pair_count"] == 1


def test_missing_corridor_fields_isolate_the_bus():
    fleet = [
        _bus("A1", "routeA", "OUTBOUND", 10_000),
        {"bus_id": "X1", "progress_m": 9_970, "observed_headway_sec": 10},
        {"bus_id": "X2", "route_id": "routeA", "direction": "OUTBOUND"},
    ]
    out = detect_corridor_bunching(fleet)
    assert out["bunched_pairs"] == []
    assert out["bus_states"]["A1"]["severity"] == "NONE"
    assert out["bus_states"]["X1"]["severity"] == "NONE"
    assert out["bus_states"]["X2"]["severity"] == "NONE"
    assert out["corridor_states"][0]["bus_count"] == 1


def test_threshold_severity_mapping_and_boundaries():
    # Leader far ahead so spacing alone never triggers; only the headway ratio
    # path is exercised. Scheduled headway fixed at 600 s.
    base = {"scheduled_headway_sec": 600}
    cases = [
        # observed headway -> expected severity
        (300.0, "SEVERE"),   # ratio exactly 0.5 (boundary, inclusive)
        (200.0, "SEVERE"),   # ratio 0.333
        (450.0, "WARNING"),  # ratio exactly 0.75 (boundary, inclusive)
        (440.0, "WARNING"),  # ratio ~0.733
        (480.0, "NONE"),     # ratio 0.8, above the warning bound
        (600.0, "NONE"),     # ratio 1.0
    ]
    for observed, expected in cases:
        fleet = [
            _bus("L", "routeA", "OUTBOUND", 10_000, **base),
            _bus("T", "routeA", "OUTBOUND", 5_000, observed_headway_sec=observed, **base),
        ]
        state = detect_corridor_bunching(fleet)["bus_states"]["T"]
        assert state["severity"] == expected, (observed, state)
        assert state["paired_bus_id"] == "L"
        assert state["headway_deviation_sec"] == round(observed - 600.0, 2)
        assert state["source"] == DETECTOR_SOURCE

    # Spacing-only path: headway ratio kept at 1.0 so only spacing decides.
    spacing_cases = [
        (50.0, "SEVERE"),    # boundary, inclusive
        (30.0, "SEVERE"),
        (120.0, "WARNING"),  # boundary, inclusive
        (100.0, "WARNING"),
        (200.0, "NONE"),
    ]
    for spacing, expected in spacing_cases:
        fleet = [
            _bus("L", "routeA", "OUTBOUND", 10_000),
            _bus("T", "routeA", "OUTBOUND", 10_000 - spacing),
        ]
        state = detect_corridor_bunching(fleet)["bus_states"]["T"]
        assert state["severity"] == expected, (spacing, state)
        assert state["physical_spacing_m"] == round(spacing, 2)

    # Both metrics comfortably above every threshold -> nothing flagged.
    fleet = [
        _bus("L", "routeA", "OUTBOUND", 10_000),
        _bus("T", "routeA", "OUTBOUND", 9_800, observed_headway_sec=600),
    ]
    out = detect_corridor_bunching(fleet)
    assert out["bunched_pairs"] == []
    assert out["bus_states"]["T"]["severity"] == "NONE"
    # Unflagged states keep the evaluated upstream neighbour for context.
    assert out["bus_states"]["T"]["paired_bus_id"] == "L"


def test_leader_and_unflagged_states_keep_shape():
    fleet = [
        _bus("L1", "routeA", "OUTBOUND", 10_000),
        _bus("M1", "routeA", "OUTBOUND", 9_900, observed_headway_sec=200),
        _bus("T1", "routeA", "OUTBOUND", 9_800, observed_headway_sec=590),
    ]
    states = detect_corridor_bunching(fleet)["bus_states"]
    for bus_id in ("L1", "M1", "T1"):
        state = states[bus_id]
        assert state["source"] == DETECTOR_SOURCE
        assert set(state) == {
            "source",
            "severity",
            "bus_id",
            "paired_bus_id",
            "route_id",
            "direction",
            "corridor_key",
            "physical_spacing_m",
            "headway_ratio",
            "headway_deviation_sec",
        }
    assert states["L1"]["severity"] == "NONE"
    assert states["M1"]["severity"] == "SEVERE"
    assert states["M1"]["paired_bus_id"] == "L1"
    assert states["T1"]["paired_bus_id"] == "M1"
    # Ordering is leader-to-tail: each trailing bus pairs with the bus ahead.
    assert states["T1"]["physical_spacing_m"] == 100.0


def test_custom_thresholds_and_env_overrides(monkeypatch):
    fleet = [
        _bus("L", "routeA", "OUTBOUND", 10_000),
        _bus("T", "routeA", "OUTBOUND", 9_940),  # 60 m spacing
    ]
    tight = BunchingThresholds(severe_spacing_m=10.0, warning_spacing_m=40.0)
    assert detect_corridor_bunching(fleet, tight)["bus_states"]["T"]["severity"] == "NONE"

    loose = BunchingThresholds(severe_spacing_m=100.0)
    assert detect_corridor_bunching(fleet, loose)["bus_states"]["T"]["severity"] == "SEVERE"

    monkeypatch.setenv("BUNCHING_SEVERE_HEADWAY_RATIO", "0.9")
    monkeypatch.setenv("BUNCHING_WARNING_SPACING_M", "500.0")
    from_env = BunchingThresholds.from_env()
    assert from_env.severe_headway_ratio == 0.9
    assert from_env.warning_spacing_m == 500.0
    assert from_env.severe_spacing_m == 50.0

    env_fleet = [
        _bus("L", "routeA", "OUTBOUND", 10_000, scheduled_headway_sec=600),
        _bus("T", "routeA", "OUTBOUND", 9_500, observed_headway_sec=570,
             scheduled_headway_sec=600),  # ratio 0.95, spacing 500 m
    ]
    state = detect_corridor_bunching(env_fleet, from_env)["bus_states"]["T"]
    assert state["severity"] == "WARNING"  # spacing exactly at env warning bound


def test_batch_payload_carries_detector_state_alongside_classifier_risk():
    # Function-level check of the /predict/batch payload path. The XGBoost
    # boosters are stubbed with deterministic zero-residual predictors so the
    # test exercises the real response assembly without model artifacts.
    ml_app = __import__("ml_service.app", fromlist=["app"])

    class _FakeBooster:
        def predict(self, dmatrix):
            return [0.0] * dmatrix.num_row()

    ml_app._eta_booster = _FakeBooster()
    ml_app._bunch_booster = _FakeBooster()

    def seg(base):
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

    req = ml_app.BatchPredictRequest(items=[
        ml_app.BusBatchItem(
            bus_id="L1",
            segments=[seg(60.0)],
            bunch_features=ml_app.BunchFeatureInput(
                headway_ratio=1.0,
                physical_spacing_m=900.0,
                closing_speed_kmh=0.0,
                queue_imbalance=0.0,
                stop_q_factor=0.1,
                congestion_idx=1.0,
                demand_factor=1.0,
            ),
            route_id="routeA",
            direction="OUTBOUND",
            progress_m=10_000.0,
        ),
        ml_app.BusBatchItem(
            bus_id="T1",
            segments=[seg(80.0)],
            bunch_features=ml_app.BunchFeatureInput(
                headway_ratio=0.3,
                physical_spacing_m=40.0,
                closing_speed_kmh=4.0,
                queue_imbalance=2.0,
                stop_q_factor=0.1,
                congestion_idx=1.2,
                demand_factor=1.0,
            ),
            route_id="routeA",
            direction="OUTBOUND",
            progress_m=9_960.0,
            observed_headway_sec=150.0,
            scheduled_headway_sec=600.0,
        ),
        # Bus without corridor fields: response must still include a NONE
        # detector state for it (backward-compatible payload shape).
        ml_app.BusBatchItem(
            bus_id="X1",
            segments=[seg(30.0)],
            bunch_features=ml_app.BunchFeatureInput(
                headway_ratio=1.2,
                physical_spacing_m=1500.0,
                closing_speed_kmh=-2.0,
                queue_imbalance=0.0,
                stop_q_factor=0.1,
                congestion_idx=1.0,
                demand_factor=1.0,
            ),
        ),
    ])

    payload = ml_app.predict_batch(req)

    assert payload["engine"] == "FASTAPI_XGBOOST"
    assert payload["bunching_source"] == DETECTOR_SOURCE
    assert payload["corridor_bunching"] == [{
        "route_id": "routeA",
        "direction": "OUTBOUND",
        "corridor_key": "routeA|OUTBOUND",
        "bus_count": 2,
        "bunched_pair_count": 1,
    }]

    by_id = {r["bus_id"]: r for r in payload["results"]}
    for bus_id in ("L1", "T1", "X1"):
        result = by_id[bus_id]
        # Existing classifier-facing fields kept intact.
        assert "segment_eta_sec" in result and result["segment_eta_sec"]
        assert "bunching_prob" in result
        assert result["bunching_risk"]["source"] == "XGBOOST_CLASSIFIER"
        # New authoritative deterministic detector state.
        bunching = result["bunching"]
        assert bunching["source"] == DETECTOR_SOURCE
        assert bunching["bus_id"] == bus_id

    trailing = by_id["T1"]["bunching"]
    assert trailing["severity"] == "SEVERE"
    assert trailing["paired_bus_id"] == "L1"
    assert trailing["route_id"] == "routeA"
    assert trailing["direction"] == "OUTBOUND"
    assert trailing["corridor_key"] == "routeA|OUTBOUND"
    assert trailing["physical_spacing_m"] == 40.0
    assert trailing["headway_ratio"] == 0.25
    assert trailing["headway_deviation_sec"] == -450.0

    assert by_id["L1"]["bunching"]["severity"] == "NONE"
    assert by_id["X1"]["bunching"]["severity"] == "NONE"

    pair = payload["bunched_pairs"][0]
    assert pair["bus_id"] == "T1" and pair["paired_bus_id"] == "L1"
    assert pair["severity"] == "SEVERE"
