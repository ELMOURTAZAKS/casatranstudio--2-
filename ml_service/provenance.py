"""
Engine provenance builders for the ML Service.

Requirement 11.1: every prediction, training, and optimization response
carries provenance identifying the engine that actually produced it. When a
capability degrades (unloaded boosters, missing OR-Tools, synthetic training
data), the provenance object labels the fallback explicitly instead of
silently claiming the primary engine.

Labels produced by this module:
  - Prediction engine: ``FASTAPI_XGBOOST`` when both boosters ran, otherwise
    ``KINEMATIC_FALLBACK`` (Segment ETA falls back to the kinematic base and
    the bunching classifier risk is unavailable).
  - Model source: ``XGBOOST_JSON_TREES`` (boosters loaded from exported JSON
    artifacts trained on persisted telemetry or exported trajectories) or
    ``SYNTHETIC_FALLBACK`` (boosters retrained on synthetic kinematic data).
  - Training source: ``MONGODB`` / ``SIM_TRAJECTORIES`` /
    ``SYNTHETIC_FALLBACK`` (never an invented source), plus sample counts.
  - Optimization solver: ``OR_TOOLS_CP_SAT`` with its CP-SAT status, or the
    honest fallback labels ``HEURISTIC_FALLBACK`` /
    ``DISCRETE_PLANNING_SOLVER`` emitted by ``optimizer.py``.
  - Planning data source: ``MONGODB`` (persisted telemetry statistics),
    ``SIM_TRAJECTORIES`` (exported rollout statistics), or
    ``REQUEST_PARAMETERS`` (no history; degraded reason included), plus
    whether historical delay/CV actually influenced the solve.

This module is pure (no I/O, no model state); ``app.py`` supplies snapshots.
"""
from __future__ import annotations

from typing import Any, Mapping, Optional

ENGINE_FASTAPI_XGBOOST = "FASTAPI_XGBOOST"
ENGINE_KINEMATIC_FALLBACK = "KINEMATIC_FALLBACK"

MODEL_SOURCE_XGBOOST_JSON_TREES = "XGBOOST_JSON_TREES"
MODEL_SOURCE_SYNTHETIC_FALLBACK = "SYNTHETIC_FALLBACK"

TRAINING_SOURCE_MONGODB = "MONGODB"
TRAINING_SOURCE_SIM_TRAJECTORIES = "SIM_TRAJECTORIES"
TRAINING_SOURCE_SYNTHETIC_FALLBACK = "SYNTHETIC_FALLBACK"
TRAINING_SOURCE_UNKNOWN = "UNKNOWN"

# Planning-optimizer data-source kinds (Requirements 8.1 / 8.4): persisted
# telemetry statistics, exported trajectory statistics, or request parameters.
PLANNING_SOURCE_REQUEST_PARAMETERS = "REQUEST_PARAMETERS"

TRAINER_ENGINE = "FASTAPI_XGBOOST_TRAINER"

SOLVER_OR_TOOLS_CP_SAT = "OR_TOOLS_CP_SAT"
SOLVER_HEURISTIC_FALLBACK = "HEURISTIC_FALLBACK"
SOLVER_DISCRETE_PLANNING_SOLVER = "DISCRETE_PLANNING_SOLVER"

CLASSIFIER_SOURCE_XGBOOST = "XGBOOST_CLASSIFIER"
CLASSIFIER_SOURCE_UNLOADED = "UNLOADED_XGBOOST_CLASSIFIER"

_SOLVER_FALLBACK_REASONS = {
    SOLVER_HEURISTIC_FALLBACK: (
        "ortools CP-SAT unavailable or infeasible; staggered deterministic "
        "heuristic fallback applied"
    ),
    SOLVER_DISCRETE_PLANNING_SOLVER: (
        "ortools CP-SAT unavailable; deterministic discrete planning search "
        "fallback applied"
    ),
}

_ortools_available: Optional[bool] = None


def ortools_available() -> bool:
    """Report whether the OR-Tools CP-SAT runtime is importable (cached)."""
    global _ortools_available
    if _ortools_available is None:
        try:
            from ortools.sat.python import cp_model  # noqa: F401

            _ortools_available = True
        except Exception:
            _ortools_available = False
    return _ortools_available


def reset_ortools_cache() -> None:
    """Test hook: forget the cached OR-Tools availability probe."""
    global _ortools_available
    _ortools_available = None


def normalize_training_source(source_kind: Any) -> str:
    """Map a raw ``source_kind`` to a canonical training-source label."""
    raw = str(source_kind or "").strip().upper()
    if raw in (
        TRAINING_SOURCE_MONGODB,
        TRAINING_SOURCE_SIM_TRAJECTORIES,
        TRAINING_SOURCE_SYNTHETIC_FALLBACK,
    ):
        return raw
    return TRAINING_SOURCE_UNKNOWN


def _booster_flags(
    eta_booster: Any, bunch_booster: Any
) -> tuple[bool, bool]:
    return eta_booster is not None, bunch_booster is not None


def model_source_label(training_source: str) -> str:
    """Label how the loaded boosters were produced."""
    if training_source == TRAINING_SOURCE_SYNTHETIC_FALLBACK:
        return MODEL_SOURCE_SYNTHETIC_FALLBACK
    if training_source in (
        TRAINING_SOURCE_MONGODB,
        TRAINING_SOURCE_SIM_TRAJECTORIES,
    ):
        return MODEL_SOURCE_XGBOOST_JSON_TREES
    # Boosters exist but their metadata is missing: they still ran from the
    # exported JSON artifacts, so label the artifact origin honestly.
    return MODEL_SOURCE_XGBOOST_JSON_TREES


def prediction_provenance(
    *,
    eta_booster: Any,
    bunch_booster: Any,
    model_meta: Optional[Mapping[str, Any]],
) -> dict[str, Any]:
    """Provenance for /predict/batch responses (top level and per bus)."""
    meta = dict(model_meta or {})
    eta_loaded, bunch_loaded = _booster_flags(eta_booster, bunch_booster)
    both_loaded = eta_loaded and bunch_loaded
    training_source = normalize_training_source(meta.get("source_kind"))
    source_label = str(meta.get("training_source") or "") or None

    provenance: dict[str, Any] = {
        "engine": ENGINE_FASTAPI_XGBOOST if both_loaded else ENGINE_KINEMATIC_FALLBACK,
        "fallback": not both_loaded,
        "eta_booster_loaded": eta_loaded,
        "bunch_booster_loaded": bunch_loaded,
        "eta_engine": (
            ENGINE_FASTAPI_XGBOOST if eta_loaded else ENGINE_KINEMATIC_FALLBACK
        ),
        "bunching_classifier_source": (
            CLASSIFIER_SOURCE_XGBOOST if bunch_loaded else CLASSIFIER_SOURCE_UNLOADED
        ),
        "training_source": training_source,
        "training_source_label": source_label,
        "training_samples": meta.get("training_samples"),
        "eta_samples": meta.get("eta_samples"),
        "bunch_samples": meta.get("bunch_samples"),
        "xgboost_version": meta.get("xgboost_version"),
    }

    if both_loaded:
        provenance["model_source"] = model_source_label(training_source)
        if training_source == TRAINING_SOURCE_SYNTHETIC_FALLBACK:
            provenance["reason"] = (
                "boosters retrained on synthetic kinematic fallback data "
                "(no persisted telemetry or exported trajectories)"
            )
        elif training_source == TRAINING_SOURCE_UNKNOWN:
            provenance["reason"] = (
                "model metadata unavailable; boosters ran from exported JSON "
                "artifacts of unknown training source"
            )
        else:
            provenance["reason"] = None
    else:
        missing = []
        if not eta_loaded:
            missing.append("segment ETA booster")
        if not bunch_loaded:
            missing.append("bunching classifier booster")
        provenance["model_source"] = None
        provenance["reason"] = (
            "unloaded XGBoost boosters (" + " and ".join(missing) + "); "
            "segment ETA falls back to the kinematic base and the bunching "
            "classifier risk is unavailable"
        )
    return provenance


def training_provenance(
    model_meta: Optional[Mapping[str, Any]],
) -> dict[str, Any]:
    """Provenance for /train responses (Requirement 11.2 fields included)."""
    meta = dict(model_meta or {})
    training_source = normalize_training_source(meta.get("source_kind"))
    fallback = training_source == TRAINING_SOURCE_SYNTHETIC_FALLBACK
    reasons = {
        TRAINING_SOURCE_MONGODB: "trained on persisted MongoDB telemetry",
        TRAINING_SOURCE_SIM_TRAJECTORIES: (
            "trained on exported simulator trajectories"
        ),
        TRAINING_SOURCE_SYNTHETIC_FALLBACK: (
            "no persisted telemetry or exported trajectories available; "
            "trained on synthetic kinematic fallback data"
        ),
    }
    return {
        "engine": TRAINER_ENGINE,
        "training_source": training_source,
        "training_source_label": str(meta.get("training_source") or "") or None,
        "source_kind": training_source,
        "fallback": fallback,
        "reason": reasons.get(training_source, "training source not reported"),
        "training_samples": meta.get("training_samples"),
        "eta_samples": meta.get("eta_samples"),
        "bunch_samples": meta.get("bunch_samples"),
        "eta_trees": meta.get("eta_trees"),
        "bunch_trees": meta.get("bunch_trees"),
        "xgboost_version": meta.get("xgboost_version"),
        "trained_at": meta.get("trained_at"),
        "artifacts": [
            "xgb_link_eta.json",
            "xgb_bunching.json",
        ],
    }


def optimization_provenance(
    *,
    solver: str,
    status: str,
    reason: Optional[str] = None,
    data_source: Optional[Mapping[str, Any]] = None,
) -> dict[str, Any]:
    """Provenance for /optimize/holdings and /optimize/planning responses."""
    solver_label = str(solver or "")
    fallback = solver_label != SOLVER_OR_TOOLS_CP_SAT
    resolved_reason = reason or (
        _SOLVER_FALLBACK_REASONS.get(solver_label)
        if fallback
        else "OR-Tools CP-SAT solved the model"
    )
    provenance: dict[str, Any] = {
        "solver": solver_label,
        "status": str(status or ""),
        "fallback": fallback,
        "reason": resolved_reason,
        "ortools_available": ortools_available(),
    }
    if data_source is not None:
        provenance["data_source"] = dict(data_source)
    return provenance


_PLANNING_SOURCE_LABELS = {
    TRAINING_SOURCE_MONGODB: "persisted MongoDB telemetry statistics",
    TRAINING_SOURCE_SIM_TRAJECTORIES: "exported simulator trajectory statistics",
    PLANNING_SOURCE_REQUEST_PARAMETERS: "request parameters only",
}


def planning_data_source(
    *,
    mongo_stats_used: bool = False,
    trajectory_stats_used: bool = False,
    request_supplied_history: bool = False,
    stats_available: bool = False,
    sample_count: Optional[int] = None,
    history_applied: bool = False,
    request_history_overrode: bool = False,
    unavailable_reason: Optional[str] = None,
) -> dict[str, Any]:
    """Label where the planning optimizer's history inputs came from.

    Kinds are exactly the three honest planning data sources: ``MONGODB``
    (persisted telemetry statistics), ``SIM_TRAJECTORIES`` (exported
    rollout statistics), or ``REQUEST_PARAMETERS`` (no history; degraded
    reason explains what was missing). ``history_applied`` reports whether
    historical delay/CV actually moved objective weights or feasibility
    bounds, and never claims Mongo-derived tuning when none occurred.
    """
    if mongo_stats_used:
        reason = None
        if request_history_overrode and not history_applied:
            reason = (
                "persisted telemetry statistics were available but "
                "request-supplied historical parameters took precedence"
            )
        return {
            "kind": TRAINING_SOURCE_MONGODB,
            "label": _PLANNING_SOURCE_LABELS[TRAINING_SOURCE_MONGODB],
            "fallback": False,
            "stats_available": True,
            "sample_count": sample_count,
            "history_applied": history_applied,
            "reason": reason,
        }
    if trajectory_stats_used:
        return {
            "kind": TRAINING_SOURCE_SIM_TRAJECTORIES,
            "label": _PLANNING_SOURCE_LABELS[TRAINING_SOURCE_SIM_TRAJECTORIES],
            "fallback": False,
            "stats_available": True,
            "sample_count": sample_count,
            "history_applied": history_applied,
            "reason": (
                "persisted telemetry statistics unavailable; exported "
                "simulator trajectory statistics applied"
            ),
        }
    if request_supplied_history:
        reason = (
            "history supplied in the planning request; "
            + (unavailable_reason or (
                "no persisted telemetry statistics or exported trajectory "
                "statistics available for the route"
            ))
        )
    else:
        prefix = f"{unavailable_reason}; " if unavailable_reason else ""
        reason = (
            prefix
            + "suggestion computed from request parameters only (no persisted "
            "telemetry statistics or exported trajectory statistics applied)"
        )
    return {
        "kind": PLANNING_SOURCE_REQUEST_PARAMETERS,
        "label": _PLANNING_SOURCE_LABELS[PLANNING_SOURCE_REQUEST_PARAMETERS],
        "fallback": True,
        "stats_available": stats_available,
        "sample_count": None,
        "history_applied": False,
        "reason": reason,
    }


def health_provenance(
    *,
    eta_booster: Any,
    bunch_booster: Any,
    model_meta: Optional[Mapping[str, Any]],
) -> dict[str, Any]:
    """Engine availability summary for /health."""
    eta_loaded, bunch_loaded = _booster_flags(eta_booster, bunch_booster)
    both_loaded = eta_loaded and bunch_loaded
    meta = dict(model_meta or {})
    training_source = normalize_training_source(meta.get("source_kind"))
    provenance = {
        "engine": ENGINE_FASTAPI_XGBOOST if both_loaded else ENGINE_KINEMATIC_FALLBACK,
        "fallback": not both_loaded,
        "boosters_loaded": both_loaded,
        "eta_booster_loaded": eta_loaded,
        "bunch_booster_loaded": bunch_loaded,
        "model_source": (
            model_source_label(training_source) if both_loaded else None
        ),
        "training_source": training_source,
        "training_source_label": str(meta.get("training_source") or "") or None,
        "training_samples": meta.get("training_samples"),
        "xgboost_version": meta.get("xgboost_version"),
        "reason": None,
    }
    if not both_loaded:
        provenance["reason"] = (
            "XGBoost boosters are not loaded; predictions degrade to the "
            "kinematic fallback engine"
        )
    elif training_source == TRAINING_SOURCE_SYNTHETIC_FALLBACK:
        provenance["reason"] = (
            "boosters were retrained on synthetic kinematic fallback data"
        )
    elif training_source == TRAINING_SOURCE_UNKNOWN:
        provenance["reason"] = (
            "model metadata unavailable; boosters loaded from exported JSON artifacts"
        )
    return provenance


def status_provenance(
    *,
    eta_booster: Any,
    bunch_booster: Any,
    model_meta: Optional[Mapping[str, Any]],
) -> dict[str, Any]:
    """Model + training-source provenance block for /status."""
    return {
        "prediction": prediction_provenance(
            eta_booster=eta_booster,
            bunch_booster=bunch_booster,
            model_meta=model_meta,
        ),
        "training": training_provenance(model_meta),
        "solver": {
            "solver": SOLVER_OR_TOOLS_CP_SAT if ortools_available() else None,
            "fallback": not ortools_available(),
            "reason": (
                "OR-Tools CP-SAT available"
                if ortools_available()
                else "ortools not installed; optimization falls back to "
                "deterministic heuristic solvers"
            ),
        },
    }
