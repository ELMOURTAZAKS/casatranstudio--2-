"""
Google OR-Tools CP-SAT optimization engines for Casabus Transit Studio:
  1. solve_holding_optimization: stop-anchored, staggered bus holding to break bunching
     convoys without freezing every bus in a stack at the same max hold cap.
  2. solve_planning_optimization: schedule-level headway, layover & fleet sizing optimizer
     used while editing draft route plans.
"""
from __future__ import annotations

import math
import time
from typing import Any, Mapping, Optional


def _parse_hhmm(raw: str, fallback_min: int) -> int:
    try:
        parts = raw.strip().split(":")
        return int(parts[0]) * 60 + int(parts[1])
    except Exception:
        return fallback_min


def _planning_history_fields(history: Optional[Mapping[str, Any]]) -> dict[str, Any]:
    """Honest data-source fields for planning responses (Task 4.4)."""
    h = dict(history or {})
    raw_kind = h.get("kind")
    if raw_kind == "MONGODB":
        kind, label = "MONGODB", "persisted telemetry statistics (MongoDB)"
    elif raw_kind == "SIM_TRAJECTORIES":
        kind, label = "SIM_TRAJECTORIES", "exported simulator trajectory statistics"
    else:
        kind, label = "REQUEST_PARAMETERS", "request parameters only"
    applied = bool(h.get("delay_applied")) or bool(h.get("cv_applied"))
    sample_count = h.get("sample_count")
    degraded_reason = None
    if kind == "REQUEST_PARAMETERS":
        degraded_reason = h.get("unavailable_reason") or (
            "no persisted telemetry statistics or exported trajectory "
            "statistics available; suggestion computed from request "
            "parameters only"
        )
    fields: dict[str, Any] = {
        "data_source": kind,
        "data_source_label": label,
        "history_applied": applied,
        "history_sample_count": (
            int(sample_count) if sample_count is not None else None
        ),
        "degraded_reason": degraded_reason,
        "history_input_detail": {
            "delay_sec_source": h.get("delay_source"),
            "headway_cv_source": h.get("cv_source"),
            "request_history_supplied": bool(h.get("request_history_supplied")),
        },
    }
    if kind == "SIM_TRAJECTORIES":
        fields["history_note"] = (
            "persisted telemetry statistics unavailable; exported simulator "
            "trajectory statistics applied"
        )
    return fields


def _planning_history_phrase(
    history: Optional[Mapping[str, Any]],
    delay_sec: float,
    cv_pct: float,
) -> str:
    """Rationale fragment naming the data source that actually tuned values."""
    h = dict(history or {})
    kind = h.get("kind")
    applied = bool(h.get("delay_applied")) or bool(h.get("cv_applied"))
    samples = h.get("sample_count")
    if kind == "MONGODB" and applied:
        return (
            f"informed by {samples} persisted telemetry samples "
            f"(~{delay_sec:.0f}s observed delay, {cv_pct:.0f}% headway CV)"
        )
    if kind == "SIM_TRAJECTORIES" and applied:
        return (
            f"informed by exported simulator trajectory statistics "
            f"({samples} samples; ~{delay_sec:.0f}s delay, {cv_pct:.0f}% headway CV)"
        )
    if h.get("request_history_supplied"):
        return (
            f"informed by request-supplied history "
            f"(~{delay_sec:.0f}s delay, {cv_pct:.0f}% headway CV)"
        )
    return "computed from request parameters only (no historical telemetry available)"


def solve_holding_optimization(
    corridor_id: str,
    scheduled_headway_sec: int,
    buses: list[dict[str, Any]],
) -> dict[str, Any]:
    """
    Solve stop-anchored staggered holds across a corridor direction.

    Key design rules fixing mid-road & identical-cap convoy holds:
      - Leading bus (largest progress along direction) receives 0 hold unless explicitly constrained.
      - Trailing buses receive monotonically staggered target departures separated by at least
        min_headway_sec so a 3-bus convoy fans out (e.g., 0s / 35s / 70s) instead of 90s / 90s / 90s.
      - Every decision echoes `target_stop_id` / `target_stop_name` so TraCI holds at an
        upcoming scheduled stop rather than halting mid-road.
    """
    start_time = time.time()
    try:
        from ortools.sat.python import cp_model

        has_ortools = True
    except ImportError:
        has_ortools = False

    sorted_buses = sorted(buses, key=lambda b: int(b["estimated_arrival_sec"]))
    decisions: list[dict[str, Any]] = []
    used_cpsat = False

    if has_ortools and len(sorted_buses) > 1:
        model = cp_model.CpModel()
        holds = []
        departures = []
        n = len(sorted_buses)

        for i, b in enumerate(sorted_buses):
            # Keep direction leader free to clear congestion and let followers recover gap
            upper_bound = 0 if i == 0 else int(b.get("max_hold_sec", 90))
            h_var = model.NewIntVar(0, max(0, upper_bound), f"hold_{i}")
            eta = int(b["estimated_arrival_sec"])
            d_var = model.NewIntVar(eta, eta + max(0, upper_bound), f"dep_{i}")
            model.Add(d_var == eta + h_var)
            holds.append(h_var)
            departures.append(d_var)

        objective_terms = []
        for i in range(1, n):
            min_hw = int(sorted_buses[i].get("min_headway_sec", 60))
            model.Add(departures[i] >= departures[i - 1] + min_hw)

            h_diff = model.NewIntVar(-7200, 7200, f"hdiff_{i}")
            model.Add(h_diff == (departures[i] - departures[i - 1]) - scheduled_headway_sec)
            abs_diff = model.NewIntVar(0, 7200, f"absdiff_{i}")
            model.AddAbsEquality(abs_diff, h_diff)
            objective_terms.append(abs_diff * 5)

        for i, b in enumerate(sorted_buses):
            pax_weight = max(1, int(b.get("passenger_load", 20)) + int(b.get("waiting_passengers", 10)))
            objective_terms.append(holds[i] * pax_weight)

        model.Minimize(sum(objective_terms))

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = 1.0
        status = solver.Solve(model)

        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            used_cpsat = True
            for i, b in enumerate(sorted_buses):
                h_val = int(solver.Value(holds[i]))
                d_val = int(solver.Value(departures[i]))
                stop_label = b.get("next_stop_name") or b.get("next_stop_id") or "next control stop"
                reason = (
                    f"Hold {h_val}s at {stop_label} to stagger convoy toward {scheduled_headway_sec}s headway."
                    if h_val > 0
                    else (
                        "Direction leader — kept moving so trailing buses separate."
                        if i == 0
                        else "Nominal spacing, no hold required."
                    )
                )
                decisions.append({
                    "bus_id": b["bus_id"],
                    "recommended_hold_sec": h_val,
                    "target_departure_sec": d_val,
                    "target_stop_id": b.get("next_stop_id"),
                    "target_stop_name": stop_label,
                    "reason": reason,
                })
        else:
            has_ortools = False

    if not has_ortools or not decisions:
        # Staggered heuristic fallback preserving leader flow and next-stop anchoring.
        # Respects per-bus min_headway_sec so consecutive departures are always
        # separated by at least that value (Requirement 6.3).
        cumulative_stagger = 0
        prev_departure = None
        for i, b in enumerate(sorted_buses):
            stop_label = b.get("next_stop_name") or b.get("next_stop_id") or "next control stop"
            max_h = int(b.get("max_hold_sec", 90))
            min_hw = int(b.get("min_headway_sec", 60))
            eta = int(b["estimated_arrival_sec"])
            if i == 0:
                h_val = 0
            else:
                fwd_diff = scheduled_headway_sec - int(b.get("current_headway_sec", scheduled_headway_sec))
                raw_hold = max(0, int(fwd_diff * 0.45)) if fwd_diff > 30 else 0
                h_val = min(max_h, max(raw_hold, cumulative_stagger + (25 if fwd_diff > 60 else 0)))
                # Enforce minimum headway gap from the previous bus's departure.
                if prev_departure is not None:
                    min_departure = prev_departure + min_hw
                    if eta + h_val < min_departure:
                        h_val = min(max_h, max(h_val, min_departure - eta))
                cumulative_stagger = h_val
            prev_departure = eta + h_val
            decisions.append({
                "bus_id": b["bus_id"],
                "recommended_hold_sec": h_val,
                "target_departure_sec": eta + h_val,
                "target_stop_id": b.get("next_stop_id"),
                "target_stop_name": stop_label,
                "reason": (
                    f"Staggered fallback: hold {h_val}s at {stop_label} to break bunching cluster."
                    if h_val > 0
                    else "Direction leader — kept moving."
                ),
            })

    return {
        "status": "OPTIMIZED",
        "solver": "OR_TOOLS_CP_SAT" if used_cpsat else "HEURISTIC_FALLBACK",
        "corridor_id": corridor_id,
        "solver_time_ms": round((time.time() - start_time) * 1000, 2),
        "decisions": decisions,
    }


def solve_planning_optimization(
    route_id: str,
    one_way_cycle_time_min: int,
    current_headway_min: int,
    current_layover_min: int,
    current_fleet_count: int,
    available_fleet_count: int,
    demand_multiplier: float = 1.0,
    historical_delay_mean_sec: float = 90.0,
    historical_headway_cv_pct: float = 24.0,
    target_headway_min: int | None = None,
    service_start: str = "05:30",
    service_end: str = "22:30",
    history: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Solve feasible (headway_min, layover_min, fleet_count) for a route draft using OR-Tools CP-SAT.
    Constraint: fleet_count * headway_min >= 2 * (one_way_cycle_time_min + layover_min).

    ``history`` carries the Task 4.4 data-source flags resolved by the caller
    (Mongo persisted statistics, exported trajectory statistics, or none) so
    the response never implies Mongo-derived tuning when defaults or request
    parameters produced the bounds.
    """
    one_way = max(12, int(one_way_cycle_time_min))
    max_fleet = max(2, int(available_fleet_count or current_fleet_count or 6))
    demand = max(0.6, min(2.0, float(demand_multiplier)))
    delay_sec = max(0.0, float(historical_delay_mean_sec))
    cv_pct = max(0.0, min(120.0, float(historical_headway_cv_pct)))
    target_h = max(4, min(30, int(target_headway_min or current_headway_min or 8)))

    min_layover = max(
        4,
        min(
            15,
            math.ceil(one_way * 0.1)
            + math.ceil(delay_sec / 60.0)
            + (2 if cv_pct > 30 else 1 if cv_pct > 20 else 0),
        ),
    )

    span_start = _parse_hhmm(service_start, 330)
    span_end = _parse_hhmm(service_end, 1350)
    span_min = max(120, span_end - span_start if span_end > span_start else 1020)

    try:
        from ortools.sat.python import cp_model

        model = cp_model.CpModel()
        headway = model.NewIntVar(4, 25, "headway_min")
        layover = model.NewIntVar(min_layover, min(18, min_layover + 6), "layover_min")
        fleet = model.NewIntVar(2, max_fleet, "fleet_count")
        round_trip = model.NewIntVar(24, 240, "round_trip_min")
        capacity = model.NewIntVar(8, 625, "fleet_x_headway")

        model.Add(round_trip == 2 * one_way + 2 * layover)
        model.AddMultiplicationEquality(capacity, [fleet, headway])
        model.Add(capacity >= round_trip)

        h_dev = model.NewIntVar(-30, 30, "h_dev")
        abs_h_dev = model.NewIntVar(0, 30, "abs_h_dev")
        model.Add(h_dev == headway - target_h)
        model.AddAbsEquality(abs_h_dev, h_dev)

        slack = model.NewIntVar(0, 625, "slack")
        model.Add(slack == capacity - round_trip)

        wait_weight = int(round(7 * demand))
        model.Minimize(
            headway * wait_weight
            + abs_h_dev * 9
            + fleet * 11
            + (layover - min_layover) * 4
            + slack
        )

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = 1.0
        status = solver.Solve(model)
        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            best_h = int(solver.Value(headway))
            best_l = int(solver.Value(layover))
            best_f = int(solver.Value(fleet))
            rt = int(solver.Value(round_trip))
            util = round(min(100.0, (rt / max(1, best_f * best_h)) * 100.0), 1)
            history_fields = _planning_history_fields(history)
            history_applied = bool(history_fields["history_applied"])
            return {
                "status": "OPTIMAL" if status == cp_model.OPTIMAL else "FEASIBLE",
                "solver": "OR_TOOLS_CP_SAT",
                "route_id": route_id,
                "suggested_headway_min": best_h,
                "suggested_headway_sec": best_h * 60,
                "suggested_layover_min": best_l,
                "suggested_fleet_count": best_f,
                "suggested_blocks_count": best_f,
                "round_trip_cycle_min": rt,
                "utilization_pct": util,
                "expected_wait_min": round(best_h / 2.0, 1),
                "estimated_daily_trips": (span_min // best_h) * 2,
                "historical_delay_applied_sec": (
                    int(round(delay_sec)) if history_applied else None
                ),
                "historical_headway_cv_applied_pct": (
                    round(cv_pct, 1) if history_applied else None
                ),
                "rationale": (
                    f"OR-Tools CP-SAT selected {best_h}m headway & {best_l}m "
                    f"layover with {best_f} feasible vehicle blocks "
                    f"({util}% utilization); "
                    + _planning_history_phrase(history, delay_sec, cv_pct)
                    + "."
                ),
                **history_fields,
            }
    except ImportError:
        pass

    # Deterministic fallback when ortools is absent in the Python runtime
    best_score = float("inf")
    best_tuple = (target_h, min_layover, max(2, min(max_fleet, current_fleet_count or 4)))
    for l in range(min_layover, min(18, min_layover + 6) + 1):
        rt = 2 * one_way + 2 * l
        for h in range(4, 26):
            req_f = math.ceil(rt / h)
            if req_f > max_fleet:
                continue
            slack_v = req_f * h - rt
            score = (h / 2.0) * 14 * demand + abs(h - target_h) * 9 + req_f * 11 + (l - min_layover) * 4 + slack_v * 0.8
            if score < best_score:
                best_score = score
                best_tuple = (h, l, req_f)

    best_h, best_l, best_f = best_tuple
    rt = 2 * one_way + 2 * best_l
    if best_f * best_h < rt:
        best_h = max(5, math.ceil(rt / max(1, max_fleet)))
        best_f = max_fleet
    util = round(min(100.0, (rt / max(1, best_f * best_h)) * 100.0), 1)
    history_fields = _planning_history_fields(history)
    history_applied = bool(history_fields["history_applied"])
    return {
        "status": "FEASIBLE",
        "solver": "DISCRETE_PLANNING_SOLVER",
        "route_id": route_id,
        "suggested_headway_min": best_h,
        "suggested_headway_sec": best_h * 60,
        "suggested_layover_min": best_l,
        "suggested_fleet_count": best_f,
        "suggested_blocks_count": best_f,
        "round_trip_cycle_min": rt,
        "utilization_pct": util,
        "expected_wait_min": round(best_h / 2.0, 1),
        "estimated_daily_trips": (span_min // best_h) * 2,
        "historical_delay_applied_sec": (
            int(round(delay_sec)) if history_applied else None
        ),
        "historical_headway_cv_applied_pct": (
            round(cv_pct, 1) if history_applied else None
        ),
        "rationale": (
            f"Balanced {best_h}m headway & {best_l}m recovery with {best_f} "
            f"vehicle blocks ({util}% utilization); "
            + _planning_history_phrase(history, delay_sec, cv_pct)
            + "; install ortools for CP-SAT solver."
        ),
        **history_fields,
    }
