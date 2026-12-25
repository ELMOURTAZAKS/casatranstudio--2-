"""Loader-level tests for honest planning data-source resolution.

Validates: Requirements 8.1, 8.4 (persisted telemetry statistics,
exported trajectory statistics, request-parameters-only degraded path).
"""
from __future__ import annotations

import json
import os
import sys

sys.path.insert(
    0,
    os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..")),
)

import numpy as np  # noqa: E402
import pytest  # noqa: E402

from ml_service import mongo_loader  # noqa: E402


class _FakeCursor:
    def __init__(self, docs):
        self._docs = list(docs)

    def sort(self, key, direction):
        return self

    def limit(self, n):
        return self

    def __iter__(self):
        return iter(self._docs)


class _FakeTelemetryCollection:
    def __init__(self, docs):
        self._docs = list(docs)

    def find(self, query, projection):
        return _FakeCursor(self._docs)

    def count_documents(self, query):
        return len(self._docs)


class _FakeDatabase:
    def __init__(self, docs, name="casabus_db"):
        self.name = name
        self._docs = docs
        self.collections = {"bus_telemetry": _FakeTelemetryCollection(docs)}

    def __getitem__(self, name):
        if name not in self.collections:
            raise KeyError(name)
        return self.collections[name]


class _FakeClient:
    def __init__(self, db):
        self._db = db
        self.admin = type("Admin", (), {"command": staticmethod(lambda c: None)})()
        self.closed = False

    def __getitem__(self, name):
        return self._db

    def close(self):
        self.closed = True


def _headway_docs(values):
    return [{"forwardHeadwaySec": float(v), "speedKmh": 18.0} for v in values]


def test_fetch_route_historical_stats_enriches_mongo_success(monkeypatch):
    headways = [420.0, 480.0, 540.0, 600.0] * 6  # 24 docs >= MIN_PLANNING_SAMPLES
    db = _FakeDatabase(_headway_docs(headways))
    client = _FakeClient(db)
    monkeypatch.setattr(mongo_loader, "_connect", lambda: (client, db, None))

    stats = mongo_loader.fetch_route_historical_stats("routeA")

    assert stats is not None
    assert stats["data_source"] == "MONGODB"
    assert stats["stats_available"] is True
    assert stats["sample_count"] == 24
    assert isinstance(stats["sample_count"], int)
    arr = np.asarray(headways)
    assert stats["mean_headway_sec"] == pytest.approx(round(float(arr.mean()), 1))
    assert stats["headway_cv_pct"] > 0
    assert stats["mean_excess_delay_sec"] >= 0


def test_fetch_planning_history_labels_mongo_statistics(monkeypatch):
    monkeypatch.setattr(
        mongo_loader,
        "fetch_route_historical_stats",
        lambda route_id: {
            "sample_count": 87,
            "mean_headway_sec": 470.0,
            "headway_cv_pct": 21.0,
            "mean_excess_delay_sec": 60.0,
            "data_source": "MONGODB",
            "stats_available": True,
        },
    )

    history = mongo_loader.fetch_planning_history("routeA")

    assert history["kind"] == "MONGODB"
    assert history["stats_available"] is True
    assert history["sample_count"] == 87
    assert history["stats"]["headway_cv_pct"] == 21.0
    assert history["reason"] is None
    assert history["unavailable_reason_code"] is None


def test_fetch_planning_history_falls_back_to_trajectory_statistics(monkeypatch):
    monkeypatch.setattr(mongo_loader, "fetch_route_historical_stats", lambda route_id: None)
    monkeypatch.setattr(
        mongo_loader,
        "fetch_trajectory_planning_stats",
        lambda: {
            "sample_count": 3977,
            "mean_headway_sec": 512.4,
            "headway_cv_pct": 27.3,
            "mean_excess_delay_sec": 104.0,
            "data_source": "SIM_TRAJECTORIES",
            "stats_available": True,
        },
    )

    history = mongo_loader.fetch_planning_history("routeA")

    assert history["kind"] == "SIM_TRAJECTORIES"
    assert history["stats_available"] is True
    assert history["sample_count"] == 3977
    assert history["stats"]["mean_excess_delay_sec"] == 104.0
    assert "persisted telemetry statistics unavailable" in history["reason"]


def test_fetch_planning_history_labels_configured_but_empty_history(monkeypatch):
    monkeypatch.setattr(mongo_loader, "fetch_route_historical_stats", lambda route_id: None)
    monkeypatch.setattr(mongo_loader, "fetch_trajectory_planning_stats", lambda: None)
    monkeypatch.setattr(
        mongo_loader,
        "_route_history_unavailability",
        lambda route_id: {
            "code": "INSUFFICIENT_SAMPLES",
            "message": (
                "MongoDB configured but route routeA has only 3 persisted "
                "telemetry documents (needs at least 20 recent headway samples)"
            ),
            "configured": True,
            "connected": True,
        },
    )

    history = mongo_loader.fetch_planning_history("routeA")

    assert history["kind"] is None
    assert history["stats_available"] is False
    assert history["stats"] is None
    assert history["sample_count"] is None
    assert history["unavailable_reason_code"] == "INSUFFICIENT_SAMPLES"
    assert history["configured"] is True
    assert "persisted telemetry documents" in history["reason"]
    assert "no exported trajectory statistics available" in history["reason"]


def test_fetch_planning_history_labels_unconfigured_mongo(monkeypatch):
    monkeypatch.setattr(mongo_loader, "fetch_route_historical_stats", lambda route_id: None)
    monkeypatch.setattr(mongo_loader, "fetch_trajectory_planning_stats", lambda: None)
    monkeypatch.setattr(
        mongo_loader,
        "_route_history_unavailability",
        lambda route_id: {
            "code": "NOT_CONFIGURED",
            "message": (
                "MONGODB_URI not configured; no persisted telemetry statistics "
                "available for planning"
            ),
            "configured": False,
            "connected": False,
        },
    )

    history = mongo_loader.fetch_planning_history("routeA")

    assert history["kind"] is None
    assert history["stats_available"] is False
    assert history["unavailable_reason_code"] == "NOT_CONFIGURED"
    assert history["configured"] is False
    assert "MONGODB_URI not configured" in history["reason"]


def _trajectory_artifact(tmp_path, headways):
    rows = [[0.0] * 11 for _ in headways]
    for row, hw in zip(rows, headways):
        row[mongo_loader._TRAJECTORY_FORWARD_HEADWAY_INDEX] = float(hw)
    payload = {
        "training_source": "Casabus Simulator Rollouts",
        "X_eta": rows,
        "y_eta": [0.0] * len(rows),
    }
    path = tmp_path / "sim_trajectories.json"
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def test_fetch_trajectory_planning_stats_computes_from_artifact(monkeypatch, tmp_path):
    headways = [300.0, 500.0, 700.0] * 10  # 30 rows >= MIN_PLANNING_SAMPLES
    monkeypatch.setattr(
        mongo_loader,
        "_TRAJECTORY_ARTIFACT_PATH",
        _trajectory_artifact(tmp_path, headways),
    )

    stats = mongo_loader.fetch_trajectory_planning_stats()

    assert stats is not None
    assert stats["data_source"] == "SIM_TRAJECTORIES"
    assert stats["stats_available"] is True
    assert stats["sample_count"] == 30
    arr = np.asarray(headways)
    assert stats["mean_headway_sec"] == pytest.approx(round(float(arr.mean()), 1))
    expected_cv = round(float(arr.std() / arr.mean() * 100.0), 1)
    assert stats["headway_cv_pct"] == pytest.approx(expected_cv)
    expected_excess = round(float(np.maximum(0.0, arr - 480.0).mean()), 1)
    assert stats["mean_excess_delay_sec"] == pytest.approx(expected_excess)


def test_fetch_trajectory_planning_stats_absent_artifact(monkeypatch, tmp_path):
    monkeypatch.setattr(
        mongo_loader,
        "_TRAJECTORY_ARTIFACT_PATH",
        tmp_path / "missing.json",
    )

    assert mongo_loader.fetch_trajectory_planning_stats() is None


def test_route_history_unavailability_reports_code_and_message(monkeypatch):
    db = _FakeDatabase(_headway_docs([480.0] * 3))
    client = _FakeClient(db)
    monkeypatch.setattr(mongo_loader, "_connect", lambda: (client, db, None))

    unavailability = mongo_loader._route_history_unavailability("routeA")

    assert unavailability["code"] == "INSUFFICIENT_SAMPLES"
    assert unavailability["configured"] is True
    assert unavailability["connected"] is True
    assert "3 persisted telemetry documents" in unavailability["message"]


def test_route_history_unavailability_reports_unreachable(monkeypatch):
    monkeypatch.setattr(
        mongo_loader,
        "_connect",
        lambda: (None, None, "connection timed out"),
    )
    monkeypatch.setenv("MONGODB_URI", "mongodb://unreachable:27017")

    unavailability = mongo_loader._route_history_unavailability("routeA")

    assert unavailability["code"] == "UNREACHABLE"
    assert unavailability["configured"] is True
    assert "connection timed out" in unavailability["message"]
