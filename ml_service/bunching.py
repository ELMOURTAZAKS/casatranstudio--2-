"""
Deterministic, direction-aware corridor bunching detector.

Bunching is evaluated strictly inside a corridor identified by
``(route_id, direction)``. Buses travelling opposite directions of the same
route, or buses of different routes, are never compared.

For each corridor the buses are ordered leader-to-tail along the direction of
travel (descending ``progress_m``). Every consecutive (leader, trailing) pair
is evaluated against configurable headway-ratio and physical-spacing
thresholds; a pair at or below a severe threshold is flagged SEVERE, a pair at
or below a warning threshold is flagged WARNING.

This module is pure (no I/O, no model inference): the same detector feeds the
ML Service ``/predict/batch`` live bunching state ahead of the XGBoost
forward-looking classifier, and the Orchestrator's per-corridor KPI
derivation.
"""
from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any, Iterable, Mapping, Optional

DETECTOR_SOURCE = "CORRIDOR_DETECTOR"

SEVERITY_SEVERE = "SEVERE"
SEVERITY_WARNING = "WARNING"
SEVERITY_NONE = "NONE"

_DIRECTION_ALIASES = {
    "INBOUND": "INBOUND",
    "I": "INBOUND",
    "0": "INBOUND",
    "OUTBOUND": "OUTBOUND",
    "O": "OUTBOUND",
    "1": "OUTBOUND",
}


def _env_float(name: str, default: float) -> float:
    raw = os.getenv(name)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        return float(raw)
    except ValueError:
        return default


@dataclass(frozen=True)
class BunchingThresholds:
    """Thresholds for the deterministic corridor detector.

    Defaults match Requirement 5.2: headway ratio <= 0.5 severe, <= 0.75
    warning; spacing <= 50 m severe, <= 120 m warning. Every value can be
    overridden through environment variables (see ``from_env``).
    """

    severe_headway_ratio: float = 0.5
    warning_headway_ratio: float = 0.75
    severe_spacing_m: float = 50.0
    warning_spacing_m: float = 120.0
    default_scheduled_headway_sec: float = 480.0
    default_speed_mps: float = 6.5

    @classmethod
    def from_env(cls) -> "BunchingThresholds":
        return cls(
            severe_headway_ratio=_env_float("BUNCHING_SEVERE_HEADWAY_RATIO", 0.5),
            warning_headway_ratio=_env_float("BUNCHING_WARNING_HEADWAY_RATIO", 0.75),
            severe_spacing_m=_env_float("BUNCHING_SEVERE_SPACING_M", 50.0),
            warning_spacing_m=_env_float("BUNCHING_WARNING_SPACING_M", 120.0),
            default_scheduled_headway_sec=_env_float(
                "BUNCHING_DEFAULT_SCHEDULED_HEADWAY_SEC", 480.0
            ),
            default_speed_mps=_env_float("BUNCHING_DEFAULT_SPEED_MPS", 6.5),
        )


def _normalize_direction(raw: Optional[str]) -> Optional[str]:
    if raw is None:
        return None
    key = str(raw).strip().upper()
    return _DIRECTION_ALIASES.get(key, key or None)


def _as_float(value: Any) -> Optional[float]:
    if value is None:
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    if parsed != parsed:  # NaN guard
        return None
    return parsed


def corridor_key(route_id: Optional[str], direction: Optional[str]) -> str:
    return f"{route_id or 'UNKNOWN'}|{direction or 'UNKNOWN'}"


def _bus_field(bus: Mapping[str, Any], *names: str) -> Optional[Any]:
    for name in names:
        if name in bus and bus[name] is not None:
            return bus[name]
    return None


def _none_state(bus: Mapping[str, Any]) -> dict[str, Any]:
    route_id = _bus_field(bus, "route_id", "routeId")
    direction = _normalize_direction(_bus_field(bus, "direction"))
    return {
        "source": DETECTOR_SOURCE,
        "severity": SEVERITY_NONE,
        "bus_id": bus.get("bus_id") or bus.get("busId"),
        "paired_bus_id": None,
        "route_id": route_id,
        "direction": direction,
        "corridor_key": corridor_key(route_id, direction),
        "physical_spacing_m": None,
        "headway_ratio": None,
        "headway_deviation_sec": None,
    }


def _severity_for(
    headway_ratio: Optional[float],
    spacing_m: Optional[float],
    thresholds: BunchingThresholds,
) -> str:
    if headway_ratio is not None and headway_ratio <= thresholds.severe_headway_ratio:
        return SEVERITY_SEVERE
    if spacing_m is not None and spacing_m <= thresholds.severe_spacing_m:
        return SEVERITY_SEVERE
    if headway_ratio is not None and headway_ratio <= thresholds.warning_headway_ratio:
        return SEVERITY_WARNING
    if spacing_m is not None and spacing_m <= thresholds.warning_spacing_m:
        return SEVERITY_WARNING
    return SEVERITY_NONE


def detect_corridor_bunching(
    buses: Iterable[Mapping[str, Any]],
    thresholds: Optional[BunchingThresholds] = None,
) -> dict[str, Any]:
    """Evaluate deterministic bunching state across all supplied buses.

    Each bus mapping understands (snake_case preferred, camelCase tolerated):
      - ``bus_id`` (required)
      - ``route_id``, ``direction`` (corridor identity; missing values isolate
        the bus so it is never compared with any other bus)
      - ``progress_m`` or ``position_m`` (meters travelled along the corridor
        direction; buses without it cannot be ordered and stay isolated with
        severity NONE)
      - ``scheduled_headway_sec`` (optional per-bus override)
      - ``observed_headway_sec`` (optional; otherwise derived from the physical
        spacing and the trailing bus speed)
      - ``speed_mps`` (optional trailing-bus speed used for that derivation)

    Returns a dict with:
      - ``source``: always ``CORRIDOR_DETECTOR``
      - ``bus_states``: bus_id -> detector state (severity NONE entries keep
        the shape so consumers can rely on field presence)
      - ``bunched_pairs``: one entry per flagged (leader, trailing) pair
      - ``corridor_states``: per-corridor summary (bus count, flagged pairs)
    """
    effective = thresholds if thresholds is not None else BunchingThresholds.from_env()

    corridors: dict[tuple[Optional[str], Optional[str]], list[dict[str, Any]]] = {}
    bus_states: dict[str, dict[str, Any]] = {}
    ordered_bus_ids: list[str] = []

    for raw in buses:
        bus = dict(raw)
        bus_id = bus.get("bus_id") or bus.get("busId")
        if bus_id is None:
            continue
        bus_id = str(bus_id)
        route_id = _bus_field(bus, "route_id", "routeId")
        direction = _normalize_direction(_bus_field(bus, "direction"))
        progress = _as_float(_bus_field(bus, "progress_m", "progressM", "position_m", "distance_along_route_m"))

        bus["bus_id"] = bus_id
        bus["_route_id"] = route_id
        bus["_direction"] = direction
        bus["_progress_m"] = progress

        if route_id is None or direction is None or progress is None:
            # Unidentifiable or unpositioned buses are never compared with any
            # other bus: strict corridor isolation requires dropping them out of
            # pairwise evaluation entirely.
            bus_states[bus_id] = _none_state(bus)
            continue

        corridors.setdefault((route_id, direction), []).append(bus)
        ordered_bus_ids.append(bus_id)

    bunched_pairs: list[dict[str, Any]] = []
    corridor_states: list[dict[str, Any]] = []

    for (route_id, direction), members in corridors.items():
        ordered = sorted(members, key=lambda b: b["_progress_m"], reverse=True)
        key = corridor_key(route_id, direction)
        corridor_pairs = 0

        for leader, trailer in zip(ordered, ordered[1:]):
            spacing_m = max(0.0, leader["_progress_m"] - trailer["_progress_m"])

            scheduled = _as_float(
                _bus_field(trailer, "scheduled_headway_sec", "scheduledHeadwaySec")
            )
            if scheduled is None:
                scheduled = _as_float(
                    _bus_field(leader, "scheduled_headway_sec", "scheduledHeadwaySec")
                )
            if scheduled is None or scheduled <= 0:
                scheduled = effective.default_scheduled_headway_sec

            observed = _as_float(
                _bus_field(trailer, "observed_headway_sec", "current_headway_sec")
            )
            if observed is None or observed < 0:
                speed = _as_float(_bus_field(trailer, "speed_mps", "speedMps"))
                if speed is None or speed <= 0:
                    speed = effective.default_speed_mps
                observed = spacing_m / speed

            headway_ratio = observed / scheduled if scheduled > 0 else None
            headway_deviation_sec = observed - scheduled
            severity = _severity_for(headway_ratio, spacing_m, effective)

            pair_state = {
                "source": DETECTOR_SOURCE,
                "severity": severity,
                "bus_id": trailer["bus_id"],
                "paired_bus_id": leader["bus_id"],
                "route_id": route_id,
                "direction": direction,
                "corridor_key": key,
                "physical_spacing_m": round(spacing_m, 2),
                "headway_ratio": round(headway_ratio, 4) if headway_ratio is not None else None,
                "headway_deviation_sec": round(headway_deviation_sec, 2),
            }

            bus_states[trailer["bus_id"]] = pair_state
            bus_states.setdefault(leader["bus_id"], _none_state(leader))
            if severity in (SEVERITY_SEVERE, SEVERITY_WARNING):
                bunched_pairs.append(pair_state)
                corridor_pairs += 1

        for bus in ordered:
            bus_states.setdefault(bus["bus_id"], _none_state(bus))

        corridor_states.append(
            {
                "route_id": route_id,
                "direction": direction,
                "corridor_key": key,
                "bus_count": len(ordered),
                "bunched_pair_count": corridor_pairs,
            }
        )

    for bus_id in ordered_bus_ids:
        bus_states.setdefault(bus_id, {
            "source": DETECTOR_SOURCE,
            "severity": SEVERITY_NONE,
            "bus_id": bus_id,
            "paired_bus_id": None,
            "route_id": None,
            "direction": None,
            "corridor_key": None,
            "physical_spacing_m": None,
            "headway_ratio": None,
            "headway_deviation_sec": None,
        })

    return {
        "source": DETECTOR_SOURCE,
        "bus_states": bus_states,
        "bunched_pairs": bunched_pairs,
        "corridor_states": sorted(
            corridor_states,
            key=lambda c: (c["route_id"], c["direction"]),
        ),
    }


def attach_bunching_state(
    results: list[dict[str, Any]],
    buses: Iterable[Mapping[str, Any]],
    detection: Optional[dict[str, Any]] = None,
    thresholds: Optional[BunchingThresholds] = None,
) -> list[dict[str, Any]]:
    """Attach the deterministic detector state to per-bus batch results.

    ``results`` entries are mutated in place: each gains a ``bunching`` field
    carrying the authoritative live corridor state. Existing fields (Segment
    ETA arrays, the XGBoost classifier probability) are left untouched so the
    classifier risk remains visible alongside the detector state.
    """
    if detection is None:
        detection = detect_corridor_bunching(buses, thresholds)
    states = detection["bus_states"]
    for result in results:
        bus_id = str(result.get("bus_id"))
        result["bunching"] = states.get(bus_id, {
            "source": DETECTOR_SOURCE,
            "severity": SEVERITY_NONE,
            "bus_id": bus_id,
            "paired_bus_id": None,
            "route_id": None,
            "direction": None,
            "corridor_key": None,
            "physical_spacing_m": None,
            "headway_ratio": None,
            "headway_deviation_sec": None,
        })
    return results
