"""
MongoDB dataset loader for Casabus XGBoost training and historical planning statistics.

Reads real telemetry collected from the simulation via MQTT -> Spring Boot -> MongoDB:
  - bus_telemetry          (speed, headway, physical spacing, load, bunching status)
  - stop_passage_events    (ground-truth segment travel time, kinematic baseline, dwell)
  - ml_prediction_audits   (predicted vs observed ETA drift audit trail)

Returns None honestly when MONGODB_URI is unset, unreachable, or has fewer than
MIN_SAMPLES records so callers can report the real training source.
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

MIN_ETA_SAMPLES = 200
MIN_BUNCH_SAMPLES = 200
MIN_PLANNING_SAMPLES = 20

# Demand factor lookup — mirrors simulator DEMAND_RATES and mlPredictor DEMAND_MULTIPLIER.
# Used to convert the `demandRegime` field (now published by the simulator to MongoDB)
# into the numeric feature the XGBoost ETA model was trained on.
_DEMAND_FACTOR_MAP: dict[str, float] = {
    'OFF_PEAK': 0.65,
    'MIDDAY': 1.0,
    'MORNING_PEAK': 1.5,
    'EVENING_SURGE': 1.75,
}

# Planning data-source kinds (Requirement 8.1 / 8.4 honest labeling).
PLANNING_SOURCE_MONGODB = "MONGODB"
PLANNING_SOURCE_SIM_TRAJECTORIES = "SIM_TRAJECTORIES"

# Exported simulator rollout corpus used for model training; its ETA feature
# matrix keeps ``forward_headway_sec`` at index 9 (train_models.ETA_FEATURES
# order), which is also the planning-relevant headway signal.
_TRAJECTORY_ARTIFACT_PATH = (
    Path(__file__).resolve().parent / "artifacts" / "sim_trajectories.json"
)
_TRAJECTORY_FORWARD_HEADWAY_INDEX = 9
_SCHEDULED_HEADWAY_BASELINE_SEC = 480.0


@dataclass
class MongoStatus:
    configured: bool
    connected: bool
    database: str | None
    bus_telemetry_count: int
    stop_passage_count: int
    ml_audit_count: int
    error: str | None = None


def _connect():
    uri = (os.getenv("MONGODB_URI") or os.getenv("SPRING_DATA_MONGODB_URI") or "").strip()
    if not uri:
        return None, None, "MONGODB_URI not configured"
    db_name = (os.getenv("MONGODB_DB_NAME") or "casabus_db").strip()
    try:
        from pymongo import MongoClient

        client = MongoClient(uri, serverSelectionTimeoutMS=2500, connectTimeoutMS=2500)
        client.admin.command("ping")
        return client, client[db_name], None
    except Exception as exc:
        return None, None, str(exc)


def get_mongo_status() -> MongoStatus:
    client, db, err = _connect()
    if db is None:
        return MongoStatus(
            configured=bool((os.getenv("MONGODB_URI") or os.getenv("SPRING_DATA_MONGODB_URI") or "").strip()),
            connected=False,
            database=os.getenv("MONGODB_DB_NAME") or "casabus_db",
            bus_telemetry_count=0,
            stop_passage_count=0,
            ml_audit_count=0,
            error=err,
        )
    try:
        return MongoStatus(
            configured=True,
            connected=True,
            database=db.name,
            bus_telemetry_count=int(db["bus_telemetry"].estimated_document_count()),
            stop_passage_count=int(db["stop_passage_events"].estimated_document_count()),
            ml_audit_count=int(db["ml_prediction_audits"].estimated_document_count()),
        )
    except Exception as exc:
        return MongoStatus(
            configured=True,
            connected=False,
            database=db.name,
            bus_telemetry_count=0,
            stop_passage_count=0,
            ml_audit_count=0,
            error=str(exc),
        )
    finally:
        if client is not None:
            client.close()


def load_training_matrices_from_mongo(
    limit: int = 12000,
) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, dict[str, Any]] | None:
    """
    Build XGBoost feature matrices directly from MongoDB collections.
    Returns None if MongoDB is unavailable or has insufficient labeled samples.
    """
    client, db, err = _connect()
    if db is None:
        return None

    try:
        stop_docs = list(
            db["stop_passage_events"]
            .find({}, {"_id": 0})
            .sort("recordedAt", -1)
            .limit(limit)
        )
        tele_docs = list(
            db["bus_telemetry"]
            .find({}, {"_id": 0})
            .sort("recordedAt", -1)
            .limit(limit)
        )

        if len(stop_docs) < MIN_ETA_SAMPLES or len(tele_docs) < MIN_BUNCH_SAMPLES:
            return None

        eta_rows: list[list[float]] = []
        eta_targets: list[float] = []
        for doc in stop_docs:
            dist_m = max(120.0, float(doc.get("distMeters") or 650.0))
            kin_sec = max(5.0, float(doc.get("kinematicBaseSec") or dist_m / 6.0))
            actual_sec = max(kin_sec, float(doc.get("actualTravelSec") or kin_sec))
            dwell_sec = max(0.0, float(doc.get("dwellSec") or 0.0))
            congestion = max(0.85, float(doc.get("congestionIdx") or 1.0))
            waiting_pax = max(0.0, float(doc.get("waitingPax") or 0.0))
            pax_load = max(0.0, float(doc.get("passengerLoad") or 25.0))
            fwd_hw = max(30.0, float(doc.get("forwardHeadwaySec") or 480.0))
            link_speed = max(1.8, dist_m / max(5.0, kin_sec))
            demand_factor = _DEMAND_FACTOR_MAP.get(
                str(doc.get("demandRegime") or "MIDDAY"), 1.0
            )

            # Skip anomalous samples: if actual travel time is > 10× kinematic,
            # the bus was stopped or the data is corrupt — exclude from training.
            if actual_sec > kin_sec * 10:
                continue

            eta_rows.append([
                kin_sec,
                dist_m,
                link_speed,
                link_speed,
                congestion,
                demand_factor,
                0.08,
                waiting_pax,
                min(1.0, pax_load / 85.0),
                fwd_hw,
                0.0,
            ])
            eta_targets.append(max(0.0, actual_sec + dwell_sec - kin_sec))

        bunch_rows: list[list[float]] = []
        bunch_targets: list[int] = []
        for doc in tele_docs:
            fwd_hw = max(10.0, float(doc.get("forwardHeadwaySec") or 480.0))
            spacing_m = max(10.0, float(doc.get("physicalSpacingMeters") or 1200.0))
            speed_kmh = max(0.0, float(doc.get("speedKmh") or 18.0))
            load = max(0.0, float(doc.get("passengerLoad") or 20.0))
            status = str(doc.get("bunchingStatus") or "NOMINAL").upper()

            # Use the route's actual scheduled headway for the ratio, not a hardcoded 480s.
            # This fixes the systematic bias where L19 (390s) and L900 (600s) were
            # all normalized against 480s, learning wrong threshold boundaries.
            scheduled_hw = max(60.0, float(doc.get("scheduledHeadwaySec") or 480.0))
            hw_ratio = min(2.0, fwd_hw / scheduled_hw)
            closing_est = max(-8.0, (24.0 - speed_kmh) * 0.4)
            queue_imb = max(0.0, (load - 25.0) * 0.3)

            bunch_rows.append([
                hw_ratio,
                spacing_m,
                closing_est,
                queue_imb,
                0.08,
                1.15 if speed_kmh < 14.0 else 1.0,
                1.0,
            ])
            bunch_targets.append(1 if status in ("BUNCHED", "CONVERGING") else 0)

        meta = {
            "database": db.name,
            "eta_samples": len(eta_rows),
            "bunch_samples": len(bunch_rows),
        }
        return (
            np.asarray(eta_rows, dtype=np.float32),
            np.asarray(eta_targets, dtype=np.float32),
            np.asarray(bunch_rows, dtype=np.float32),
            np.asarray(bunch_targets, dtype=np.int32),
            meta,
        )
    except Exception:
        return None
    finally:
        if client is not None:
            client.close()


def fetch_route_historical_stats(route_id: str) -> dict[str, float] | None:
    """
    Aggregate observed corridor headway CV & excess delay from MongoDB for CP-SAT planning.
    """
    client, db, _ = _connect()
    if db is None:
        return None
    try:
        docs = list(
            db["bus_telemetry"]
            .find({"routeId": route_id}, {"forwardHeadwaySec": 1, "speedKmh": 1, "_id": 0})
            .sort("recordedAt", -1)
            .limit(400)
        )
        if len(docs) < 20:
            return None
        headways = np.asarray(
            [max(30.0, float(d.get("forwardHeadwaySec") or 480.0)) for d in docs],
            dtype=np.float64,
        )
        mean_hw = float(np.mean(headways))
        cv_pct = float((np.std(headways) / mean_hw) * 100.0) if mean_hw > 0 else 22.0
        excess_delay = float(np.mean(np.maximum(0.0, headways - 480.0)))
        return {
            "sample_count": int(len(docs)),
            "mean_headway_sec": round(mean_hw, 1),
            "headway_cv_pct": round(cv_pct, 1),
            "mean_excess_delay_sec": round(excess_delay, 1),
            # Honest data-source labeling (Task 4.4): these aggregates really
            # came from a successful persisted-telemetry query.
            "data_source": PLANNING_SOURCE_MONGODB,
            "stats_available": True,
        }
    except Exception:
        return None
    finally:
        if client is not None:
            client.close()


def _route_history_unavailability(route_id: str) -> dict[str, Any]:
    """
    Explain *why* persisted planning statistics are missing.

    Distinguishes Mongo-not-configured, Mongo-unreachable, and
    configured-but-empty history so the planning response can carry an
    honest degraded reason instead of a single collapsed flag.
    """
    uri_configured = bool(
        (os.getenv("MONGODB_URI") or os.getenv("SPRING_DATA_MONGODB_URI") or "").strip()
    )
    client, db, err = _connect()
    if db is None:
        if not uri_configured:
            return {
                "code": "NOT_CONFIGURED",
                "message": (
                    "MONGODB_URI not configured; no persisted telemetry "
                    "statistics available for planning"
                ),
                "configured": False,
                "connected": False,
            }
        return {
            "code": "UNREACHABLE",
            "message": f"MongoDB history unreachable: {err}",
            "configured": True,
            "connected": False,
        }
    try:
        count = int(db["bus_telemetry"].count_documents({"routeId": route_id}))
        if count >= MIN_PLANNING_SAMPLES:
            code = "INSUFFICIENT_RECENT_SAMPLES"
            message = (
                f"route {route_id} has {count} persisted telemetry documents "
                f"but fewer than {MIN_PLANNING_SAMPLES} recent headway samples"
            )
        else:
            code = "INSUFFICIENT_SAMPLES"
            message = (
                f"MongoDB configured but route {route_id} has only {count} "
                f"persisted telemetry documents (needs at least "
                f"{MIN_PLANNING_SAMPLES} recent headway samples)"
            )
        return {
            "code": code,
            "message": message,
            "configured": True,
            "connected": True,
        }
    except Exception as exc:
        return {
            "code": "UNREACHABLE",
            "message": f"MongoDB history query failed: {exc}",
            "configured": True,
            "connected": False,
        }
    finally:
        if client is not None:
            client.close()


def fetch_trajectory_planning_stats() -> dict[str, Any] | None:
    """
    Derive planning headway statistics from the exported trajectory corpus.

    The rollout artifact persists the ETA feature matrix used to train the
    boosters; its ``forward_headway_sec`` column yields route-agnostic
    observed headway dispersion (CV) and excess-delay aggregates suitable
    for CP-SAT planning when persisted telemetry is unavailable.
    """
    path = Path(_TRAJECTORY_ARTIFACT_PATH)
    if not path.exists():
        return None
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
        rows = payload.get("X_eta") or []
        headways = [
            float(row[_TRAJECTORY_FORWARD_HEADWAY_INDEX])
            for row in rows
            if isinstance(row, (list, tuple)) and len(row) > _TRAJECTORY_FORWARD_HEADWAY_INDEX
        ]
        if len(headways) < MIN_PLANNING_SAMPLES:
            return None
        arr = np.asarray(headways, dtype=np.float64)
        mean_hw = float(arr.mean())
        cv_pct = float((arr.std() / mean_hw) * 100.0) if mean_hw > 0 else 22.0
        excess_delay = float(
            np.maximum(0.0, arr - _SCHEDULED_HEADWAY_BASELINE_SEC).mean()
        )
        return {
            "sample_count": int(len(headways)),
            "mean_headway_sec": round(mean_hw, 1),
            "headway_cv_pct": round(cv_pct, 1),
            "mean_excess_delay_sec": round(excess_delay, 1),
            "data_source": PLANNING_SOURCE_SIM_TRAJECTORIES,
            "stats_available": True,
        }
    except Exception:
        return None


def fetch_planning_history(route_id: str) -> dict[str, Any]:
    """
    Resolve the planning optimizer's history inputs with honest labels.

    Returns a descriptor (never None) whose ``kind`` is one of
    ``MONGODB`` (persisted telemetry statistics), ``SIM_TRAJECTORIES``
    (exported rollout statistics), or ``None`` (request-parameters-only,
    with a degraded reason explaining what was missing).
    """
    stats = fetch_route_historical_stats(route_id)
    if stats is not None:
        return {
            "kind": PLANNING_SOURCE_MONGODB,
            "stats_available": True,
            "stats": dict(stats),
            "sample_count": int(stats.get("sample_count") or 0),
            "reason": None,
            "unavailable_reason_code": None,
            "configured": True,
            "connected": True,
        }

    trajectory_stats = fetch_trajectory_planning_stats()
    if trajectory_stats is not None:
        return {
            "kind": PLANNING_SOURCE_SIM_TRAJECTORIES,
            "stats_available": True,
            "stats": dict(trajectory_stats),
            "sample_count": int(trajectory_stats.get("sample_count") or 0),
            "reason": (
                "persisted telemetry statistics unavailable; exported "
                "simulator trajectory statistics applied"
            ),
            "unavailable_reason_code": None,
            "configured": True,
            "connected": True,
        }

    unavailability = _route_history_unavailability(route_id)
    reason = str(unavailability["message"])
    reason += "; no exported trajectory statistics available"
    return {
        "kind": None,
        "stats_available": False,
        "stats": None,
        "sample_count": None,
        "reason": reason,
        "unavailable_reason_code": unavailability["code"],
        "configured": bool(unavailability["configured"]),
        "connected": bool(unavailability["connected"]),
    }
