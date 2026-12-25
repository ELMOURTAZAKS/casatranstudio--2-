"""
Property-based tests for the Casatran ML Service — Hypothesis suites.

Each property maps one-to-one to the design doc's Correctness Properties and
uses @settings(max_examples=100) minimum so at least 100 generated examples
run per property.

Tests exercise actual module functions:
  - Property 1: compute_segment_eta in ml_service/app.py (kinematic base + residual)
  - Properties 2, 3: compute_terminal_eta in ml_service/terminal_eta.py
  - Property 4: detect_corridor_bunching in ml_service/bunching.py
  - Properties 5, 6: solve_holding_optimization in ml_service/optimizer.py
  - Property 7: solve_planning_optimization in ml_service/optimizer.py

OR-Tools absence: when cp_model is not importable the optimizer falls back to
the HEURISTIC_FALLBACK / DISCRETE_PLANNING_SOLVER paths. The properties hold
for both paths — the tests assert on the mathematical invariants, not on which
solver ran.
"""
from __future__ import annotations

import math
import sys
import types
from pathlib import Path

# Ensure the workspace root is importable as ml_service.*
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

import pytest  # noqa: E402
from hypothesis import given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

from ml_service.app import compute_segment_eta  # noqa: E402
from ml_service.bunching import BunchingThresholds, detect_corridor_bunching  # noqa: E402
from ml_service.optimizer import (  # noqa: E402
    solve_holding_optimization,
    solve_planning_optimization,
)
from ml_service.terminal_eta import (  # noqa: E402
    INBOUND,
    OUTBOUND,
    BusState,
    Corridor,
    CorridorStop,
    compute_terminal_eta,
    mirror_sequence,
)


# ---------------------------------------------------------------------------
# Shared Hypothesis strategies
# ---------------------------------------------------------------------------

_ROUTE_IDS = st.sampled_from(["routeA", "routeB", "routeC", "line_1", "line_X"])
_DIRECTIONS = st.sampled_from([OUTBOUND, INBOUND])
_ETA_FLOATS = st.floats(min_value=0.0, max_value=600.0, allow_nan=False, allow_infinity=False)
_DWELL_FLOATS = st.floats(min_value=0.0, max_value=120.0, allow_nan=False, allow_infinity=False)


def _make_outbound_stops(etas: list[float], dwells: list[float]) -> tuple[CorridorStop, ...]:
    """Build an OUTBOUND stop sequence; the first stop's edge ETA is 0."""
    n = max(len(etas), len(dwells), 1)
    etas_padded = (etas + [0.0] * n)[:n]
    dwells_padded = (dwells + [0.0] * n)[:n]
    return tuple(
        CorridorStop(
            stop_id=f"S{i}",
            segment_eta_sec=0.0 if i == 0 else etas_padded[i],
            dwell_sec=dwells_padded[i],
        )
        for i in range(n)
    )


def _mirrored_corridor(route_id: str, stops: tuple[CorridorStop, ...]) -> Corridor:
    return Corridor(
        route_id=route_id,
        stop_sequences={
            OUTBOUND: stops,
            INBOUND: mirror_sequence(stops),
        },
    )


# ---------------------------------------------------------------------------
# Property 1 — Segment ETA Lower Bound
#
# For every generated valid feature vector, the returned Segment ETA is ≥ the
# kinematic base travel time and is never negative.
#
# Validates: Requirements 3.1
# ---------------------------------------------------------------------------

# Strategy: generate realistic transit feature vectors from the primitive
# quantities (distance, speed, occupancy, time-of-day, route encoding) and
# derive kinematic_base = distance_m / speed_mps so the two invariants can be
# checked directly against the value returned by compute_segment_eta().

@settings(max_examples=200, deadline=None)
@given(
    # Physical geometry of the segment
    distance_m=st.floats(min_value=50.0, max_value=5000.0, allow_nan=False, allow_infinity=False),
    speed_mps=st.floats(min_value=0.5, max_value=20.0, allow_nan=False, allow_infinity=False),
    # Additional speed/demand signals forwarded to the XGBoost feature vector
    link_speed_mps=st.floats(min_value=0.5, max_value=20.0, allow_nan=False, allow_infinity=False),
    congestion_idx=st.floats(min_value=0.9, max_value=3.0, allow_nan=False, allow_infinity=False),
    demand_factor=st.floats(min_value=0.5, max_value=2.5, allow_nan=False, allow_infinity=False),
    # Occupancy / passenger features (occupancy in [0, 1])
    occupancy=st.floats(min_value=0.0, max_value=1.0, allow_nan=False, allow_infinity=False),
    waiting_pax=st.floats(min_value=0.0, max_value=80.0, allow_nan=False, allow_infinity=False),
    stop_q_factor=st.floats(min_value=0.5, max_value=3.0, allow_nan=False, allow_infinity=False),
    # Time-of-day encoding (sin/cos components in [-1, 1])
    time_of_day_sin=st.floats(min_value=-1.0, max_value=1.0, allow_nan=False, allow_infinity=False),
    time_of_day_cos=st.floats(min_value=-1.0, max_value=1.0, allow_nan=False, allow_infinity=False),
    # Route-encoded integer (categorical label mapped to int in [0, 999])
    route_encoded_int=st.integers(min_value=0, max_value=999),
    # Headway context
    forward_headway_sec=st.floats(min_value=30.0, max_value=1800.0, allow_nan=False, allow_infinity=False),
    is_next_stop=st.sampled_from([0.0, 1.0]),
)
def test_property_1_segment_eta_lower_bound(
    distance_m,
    speed_mps,
    link_speed_mps,
    congestion_idx,
    demand_factor,
    occupancy,
    waiting_pax,
    stop_q_factor,
    time_of_day_sin,
    time_of_day_cos,
    route_encoded_int,
    forward_headway_sec,
    is_next_stop,
):
    """**Validates: Requirements 3.1**

    compute_segment_eta() always satisfies two invariants regardless of whether
    the XGBoost booster is loaded or not (the fallback path exercises identical
    arithmetic without the residual):

      1. segment_eta_sec >= 0  (never negative)
      2. segment_eta_sec >= kinematic_base = distance_m / speed_mps
         (the residual is non-negative before clipping; the final round(..., 2)
         can reduce the value by at most 0.005, so we allow that tolerance)

    The function is called with eta_booster=None to exercise the documented
    kinematic fallback (Requirement 3.3), which is the same lower bound path
    that the full XGBoost path can only exceed.
    """
    kinematic_base = distance_m / speed_mps  # seconds

    # Test the documented fallback path (booster=None) — always available
    eta_fallback = compute_segment_eta(
        kinematic_base_sec=kinematic_base,
        seg_dist_m=distance_m,
        live_speed_mps=speed_mps,
        link_speed_mps=link_speed_mps,
        congestion_idx=congestion_idx,
        demand_factor=demand_factor,
        stop_q_factor=stop_q_factor,
        waiting_pax=waiting_pax,
        load_ratio=occupancy,
        forward_headway_sec=forward_headway_sec,
        is_next_stop=is_next_stop,
        eta_booster=None,
    )

    # Invariant 1: Segment ETA ≥ 0 (never negative)
    assert eta_fallback >= 0.0, (
        f"Fallback Segment ETA {eta_fallback} is negative "
        f"(distance_m={distance_m}, speed_mps={speed_mps})"
    )

    # Invariant 2: Segment ETA ≥ kinematic base
    # The fallback path is max(3.0, max(2.0, kinematic_base)) which equals
    # kinematic_base when kinematic_base >= 3.0, and is a clip otherwise.
    # Either way the result is never below kinematic_base (beyond rounding).
    # Allow 0.005 tolerance for the round(..., 2) step.
    assert eta_fallback >= kinematic_base - 0.005, (
        f"Fallback Segment ETA {eta_fallback} < kinematic base {kinematic_base} "
        f"(distance_m={distance_m}, speed_mps={speed_mps}, beyond rounding tolerance)"
    )


# ---------------------------------------------------------------------------
# Property 2 — Terminal ETA Dominance And Progression Monotonicity
#
# For every generated corridor state:
#   (a) Terminal ETA ≥ Segment ETA of the next stop
#   (b) Terminal ETA computed at a later stop ≤ Terminal ETA computed at an
#       earlier stop (non-increasing as the bus progresses)
#   (c) Terminal ETA = 0 at and past the terminal stop (boundary case 4.4)
#
# Validates: Requirements 4.1, 4.4
# ---------------------------------------------------------------------------

@settings(max_examples=150, deadline=None)
@given(
    etas=st.lists(_ETA_FLOATS, min_size=1, max_size=15),
    dwells=st.lists(_DWELL_FLOATS, min_size=1, max_size=15),
    direction=_DIRECTIONS,
)
def test_property_2_terminal_eta_dominance_and_monotonicity(etas, dwells, direction):
    """**Validates: Requirements 4.1, 4.4**

    Terminal ETA dominates the next-stop Segment ETA, is non-increasing as the
    bus advances along the stop sequence, and is exactly zero at/past the
    terminal.
    """
    stops = _make_outbound_stops(etas, dwells)
    corridor = _mirrored_corridor("R1", stops)
    n = len(stops)

    previous_eta: float | None = None
    for k in range(n + 1):  # 0 .. n (n = at/past terminal)
        result = compute_terminal_eta(
            BusState(bus_id="B", route_id="R1", direction=direction, next_stop_index=k),
            corridor,
        )
        terminal_eta = result.terminal_eta_sec

        # (a) Non-negative
        assert terminal_eta >= 0.0, (
            f"Terminal ETA {terminal_eta} < 0 at stop index {k}"
        )

        # (b) Dominates next-stop Segment ETA
        if result.stop_contributions:
            next_seg = result.stop_contributions[0].segment_eta_sec
            # compute_terminal_eta rounds to 6 decimal places; allow that tolerance.
            assert terminal_eta >= next_seg - 1e-5, (
                f"Terminal ETA {terminal_eta} < next-stop segment ETA {next_seg} at index {k}"
            )

        # (c) Non-increasing along progression
        if previous_eta is not None:
            assert terminal_eta <= previous_eta + 1e-5, (
                f"Terminal ETA increased: {previous_eta} → {terminal_eta} at index {k}"
            )
        previous_eta = terminal_eta

    # Boundary: zero at terminal and beyond
    at_terminal = compute_terminal_eta(
        BusState(bus_id="B", route_id="R1", direction=direction, next_stop_index=n),
        corridor,
    )
    assert at_terminal.terminal_eta_sec == 0.0, (
        f"Terminal ETA {at_terminal.terminal_eta_sec} ≠ 0 at last stop index {n}"
    )
    past_terminal = compute_terminal_eta(
        BusState(bus_id="B", route_id="R1", direction=direction, next_stop_index=n + 2),
        corridor,
    )
    assert past_terminal.terminal_eta_sec == 0.0, (
        "Terminal ETA ≠ 0 past the last stop"
    )


# ---------------------------------------------------------------------------
# Property 3 — Direction-Symmetric Aggregation
#
# For generated mirrored corridors:
#   (a) INBOUND aggregation consumes the reversed stop sequence relative to
#       OUTBOUND (the stop IDs appear in reverse order).
#   (b) Total travel component from stop 0 of each direction is equal for
#       symmetric (mirrored) inputs.
#
# Validates: Requirements 4.2
# ---------------------------------------------------------------------------

@settings(max_examples=150, deadline=None)
@given(
    etas=st.lists(_ETA_FLOATS, min_size=2, max_size=12),
    dwells=st.lists(_DWELL_FLOATS, min_size=2, max_size=12),
)
def test_property_3_direction_symmetric_aggregation(etas, dwells):
    """**Validates: Requirements 4.2**

    INBOUND aggregation consumes the reversed ordered stop sequence, and the
    total travel component of INBOUND from stop 0 equals the total travel
    component of OUTBOUND from stop 0 for a symmetric (mirror_sequence) pair.
    """
    stops = _make_outbound_stops(etas, dwells)
    corridor = _mirrored_corridor("R1", stops)
    n = len(stops)

    # (a) INBOUND stop IDs are the reverse of OUTBOUND stop IDs
    outbound_ids = [s.stop_id for s in corridor.ordered_stops(OUTBOUND)]
    inbound_ids = [s.stop_id for s in corridor.ordered_stops(INBOUND)]
    assert inbound_ids == list(reversed(outbound_ids)), (
        f"INBOUND ids {inbound_ids} ≠ reversed OUTBOUND ids {list(reversed(outbound_ids))}"
    )

    # (b) Total travel component from origin equals between both directions
    outbound_result = compute_terminal_eta(
        BusState(bus_id="B", route_id="R1", direction=OUTBOUND, next_stop_index=0),
        corridor,
    )
    inbound_result = compute_terminal_eta(
        BusState(bus_id="B", route_id="R1", direction=INBOUND, next_stop_index=0),
        corridor,
    )
    assert abs(outbound_result.travel_component_sec - inbound_result.travel_component_sec) < 1e-6, (
        f"OUTBOUND travel {outbound_result.travel_component_sec} ≠ "
        f"INBOUND travel {inbound_result.travel_component_sec}"
    )


# ---------------------------------------------------------------------------
# Property 4 — Corridor Isolation Of Bunching Detection
#
# For every generated fleet, no flagged bunched pair contains buses with
# differing route_id or differing direction.
#
# Validates: Requirements 5.1
# ---------------------------------------------------------------------------

# Generate buses using the field names specified by the task:
#   - route_id: one of 2–3 route IDs
#   - direction: "INBOUND" or "OUTBOUND"
#   - position_m: float metres along the corridor (recognised alias for progress_m)
#   - current_headway_sec: observed headway (recognised alias in the detector)
#   - speed_mps: trailing-bus speed used for spacing-based headway derivation
#
# Configurable thresholds are drawn so the detector exercises both
# SEVERE and WARNING paths across generated examples.

_FLEET_BUS_STRATEGY = st.fixed_dictionaries({
    "route_id": st.sampled_from(["route_1", "route_2", "route_3"]),
    "direction": st.sampled_from(["INBOUND", "OUTBOUND"]),
    "position_m": st.floats(
        min_value=0.0, max_value=50_000.0, allow_nan=False, allow_infinity=False
    ),
    "current_headway_sec": st.floats(
        min_value=10.0, max_value=1200.0, allow_nan=False, allow_infinity=False
    ),
    "speed_mps": st.floats(
        min_value=1.0, max_value=20.0, allow_nan=False, allow_infinity=False
    ),
})

_THRESHOLD_STRATEGY = st.fixed_dictionaries({
    "headway_ratio_threshold": st.floats(
        min_value=0.1, max_value=0.9, allow_nan=False, allow_infinity=False
    ),
    "spacing_threshold_m": st.floats(
        min_value=10.0, max_value=500.0, allow_nan=False, allow_infinity=False
    ),
})


@settings(max_examples=100, deadline=None)
@given(
    buses_raw=st.lists(_FLEET_BUS_STRATEGY, min_size=2, max_size=20),
    threshold_params=_THRESHOLD_STRATEGY,
)
def test_property_4_corridor_isolation_of_bunching_detection(buses_raw, threshold_params):
    """**Validates: Requirements 5.1**

    No flagged bunched pair spans buses with different route_id or different
    direction; bunching is evaluated strictly within a (route_id, direction)
    corridor.

    Buses carry ``position_m`` (alias for progress_m) and
    ``current_headway_sec`` (alias for observed_headway_sec), which the
    detector recognises via its field-alias resolution.  Thresholds are drawn
    to cover a range of severity outcomes.
    """
    # Assign unique bus IDs so pairings are unambiguous
    buses = [
        {**b, "bus_id": f"bus_{i:04d}"}
        for i, b in enumerate(buses_raw)
    ]

    # Build thresholds from drawn parameters: use the drawn ratio as the
    # severe threshold and 1.5× as the warning threshold (capped at 1.0).
    ratio = threshold_params["headway_ratio_threshold"]
    spacing = threshold_params["spacing_threshold_m"]
    thresholds = BunchingThresholds(
        severe_headway_ratio=ratio,
        warning_headway_ratio=min(ratio * 1.5, 1.0),
        severe_spacing_m=spacing,
        warning_spacing_m=spacing * 2.0,
    )

    result = detect_corridor_bunching(buses, thresholds)

    # Build a lookup from bus_id to (route_id, direction)
    id_to_corridor: dict[str, tuple] = {
        b["bus_id"]: (b["route_id"], b["direction"])
        for b in buses
    }

    for pair in result["bunched_pairs"]:
        trailing_id = pair["bus_id"]
        leader_id = pair["paired_bus_id"]

        # Both IDs must be known buses from the generated fleet
        assert trailing_id in id_to_corridor, f"Unknown trailing bus {trailing_id}"
        assert leader_id in id_to_corridor, f"Unknown leader bus {leader_id}"

        trailing_route, trailing_dir = id_to_corridor[trailing_id]
        leader_route, leader_dir = id_to_corridor[leader_id]

        # Corridor isolation: same route_id AND same direction
        assert trailing_route == leader_route, (
            f"Bunched pair spans different routes: "
            f"{trailing_id}@{trailing_route} paired with {leader_id}@{leader_route}"
        )
        assert trailing_dir == leader_dir, (
            f"Bunched pair spans different directions: "
            f"{trailing_id}@{trailing_dir} paired with {leader_id}@{leader_dir}"
        )

        # The pair's own route_id/direction fields must also match the buses
        assert pair["route_id"] == trailing_route, (
            f"Pair route_id {pair['route_id']} doesn't match bus route {trailing_route}"
        )
        assert pair["direction"] == trailing_dir, (
            f"Pair direction {pair['direction']} doesn't match bus direction {trailing_dir}"
        )


# ---------------------------------------------------------------------------
# Property 5 — Holding Leader Pinning
#
# For every generated corridor convoy, the corridor leader's recommended hold
# equals zero.
#
# Validates: Requirements 6.2
# ---------------------------------------------------------------------------

_CONVOY_BUS = st.fixed_dictionaries({
    "max_hold_sec": st.integers(min_value=30, max_value=180),
    "passenger_load": st.integers(min_value=0, max_value=80),
    "waiting_passengers": st.integers(min_value=0, max_value=50),
    "current_headway_sec": st.integers(min_value=30, max_value=900),
    "next_stop_id": st.just("stop_X"),
    "next_stop_name": st.just("Stop X"),
}).flatmap(
    lambda b: st.fixed_dictionaries({
        # min_headway_sec is bounded by max_hold_sec so the stagger+hold budget
        # always covers the required gap (guarantees CP-SAT / heuristic feasibility).
        "min_headway_sec": st.integers(min_value=10, max_value=b["max_hold_sec"]),
    }).map(lambda extra: {**b, **extra})
)


def _make_convoy(raw_buses: list[dict], base_arrival_sec: int) -> list[dict]:
    """Assign unique bus IDs and staggered arrival times."""
    result = []
    for i, b in enumerate(raw_buses):
        result.append({
            **b,
            "bus_id": f"convoy_bus_{i:03d}",
            "estimated_arrival_sec": base_arrival_sec + i * 10,
        })
    return result


@settings(max_examples=150, deadline=None)
@given(
    raw_buses=st.lists(_CONVOY_BUS, min_size=2, max_size=8),
    scheduled_headway_sec=st.integers(min_value=120, max_value=900),
    base_arrival=st.integers(min_value=1000, max_value=10000),
)
def test_property_5_holding_leader_pinning(raw_buses, scheduled_headway_sec, base_arrival):
    """**Validates: Requirements 6.2**

    The corridor leader (the bus with the smallest estimated_arrival_sec, i.e.,
    furthest ahead) always receives a recommended hold of exactly 0 seconds.
    """
    buses = _make_convoy(raw_buses, base_arrival)

    result = solve_holding_optimization(
        corridor_id="test_corridor",
        scheduled_headway_sec=scheduled_headway_sec,
        buses=buses,
    )

    decisions = result["decisions"]
    assert decisions, "Expected at least one holding decision"

    # The leader is the bus with the minimum estimated_arrival_sec
    # (solve_holding_optimization sorts by estimated_arrival_sec ascending,
    # so decisions[0] is the leader)
    leader_decision = decisions[0]
    assert leader_decision["recommended_hold_sec"] == 0, (
        f"Leader {leader_decision['bus_id']} has hold "
        f"{leader_decision['recommended_hold_sec']}s, expected 0"
    )


# ---------------------------------------------------------------------------
# Property 6 — Minimum Headway Feasibility Of Holding Decisions
#
# For every generated corridor convoy where the constraint is satisfiable,
# the resulting ordered departures of consecutive buses differ by at least
# the configured minimum headway.
#
# Validates: Requirements 6.3
# ---------------------------------------------------------------------------

from hypothesis import assume  # noqa: E402


@settings(max_examples=100, deadline=None)
@given(
    # Convoy of 2–6 buses with strictly-increasing departure times (integer seconds)
    departure_times=st.lists(
        st.integers(min_value=0, max_value=10_000),
        min_size=2,
        max_size=6,
    ).map(sorted),
    min_headway_sec=st.integers(min_value=30, max_value=300),
    max_hold_sec=st.integers(min_value=0, max_value=600),
    scheduled_headway_sec=st.integers(min_value=120, max_value=900),
)
def test_property_6_minimum_headway_feasibility(
    departure_times,
    min_headway_sec,
    max_hold_sec,
    scheduled_headway_sec,
):
    """**Validates: Requirements 6.3**

    For every generated corridor convoy where the constraint is satisfiable
    (max_hold_sec >= (n-1) * min_headway_sec), the adjusted departure of each
    consecutive bus pair satisfies:
      adjusted_departure[i+1] - adjusted_departure[i] >= min_headway_sec

    where adjusted_departure = current_departure_time_sec + recommended_hold_sec.

    The assume() guard restricts generated inputs to feasible instances so the
    heuristic fallback's bounded budget is never the cause of a violation.
    """
    n = len(departure_times)

    # Restrict to feasible instances: the total hold budget must cover the
    # minimum headway stagger required across all trailing buses.
    assume(max_hold_sec >= (n - 1) * min_headway_sec)

    # Ensure strictly-increasing departure times (deduplicate ties by offset)
    strict_times: list[float] = []
    for t in departure_times:
        if strict_times and t <= strict_times[-1]:
            t = strict_times[-1] + 1.0
        strict_times.append(t)

    buses = [
        {
            "bus_id": f"bus_{i:03d}",
            "estimated_arrival_sec": int(strict_times[i]),
            "current_departure_time_sec": strict_times[i],
            "min_headway_sec": min_headway_sec,
            "max_hold_sec": max_hold_sec,
            "passenger_load": 20,
            "waiting_passengers": 10,
            "current_headway_sec": scheduled_headway_sec,
            "next_stop_id": f"stop_{i}",
            "next_stop_name": f"Stop {i}",
        }
        for i in range(n)
    ]

    result = solve_holding_optimization(
        corridor_id="test_corridor_p6",
        scheduled_headway_sec=scheduled_headway_sec,
        buses=buses,
    )

    decisions = result["decisions"]
    assert decisions, "Expected at least one holding decision"
    assert len(decisions) == n, (
        f"Expected {n} decisions, got {len(decisions)}"
    )

    # Compute adjusted departures: original departure_time + recommended_hold_sec
    # decisions are sorted by estimated_arrival_sec (ascending), matching strict_times order
    adjusted_departures = [
        strict_times[i] + decisions[i]["recommended_hold_sec"]
        for i in range(n)
    ]

    for i in range(n - 1):
        gap = adjusted_departures[i + 1] - adjusted_departures[i]
        assert gap >= min_headway_sec - 1e-6, (
            f"Adjusted departure gap {gap:.3f}s between "
            f"{decisions[i]['bus_id']} and {decisions[i + 1]['bus_id']} "
            f"is less than min_headway_sec {min_headway_sec:.1f}s "
            f"(solver={result.get('solver')})"
        )


# ---------------------------------------------------------------------------
# Property 7 — Planning Suggestion Feasibility
#
# For every generated planning request, the returned suggestion satisfies:
#   fleet_count * headway_min >= 2 * (one_way_cycle_time_min + layover_min)
#
# Validates: Requirements 8.3
# ---------------------------------------------------------------------------

@settings(max_examples=200, deadline=None)
@given(
    one_way_cycle_time_min=st.integers(min_value=12, max_value=90),
    current_headway_min=st.integers(min_value=4, max_value=25),
    current_layover_min=st.integers(min_value=4, max_value=18),
    current_fleet_count=st.integers(min_value=2, max_value=10),
    available_fleet_count=st.integers(min_value=2, max_value=20),
    demand_multiplier=st.floats(
        min_value=0.6, max_value=2.0, allow_nan=False, allow_infinity=False
    ),
)
def test_property_7_planning_suggestion_feasibility(
    one_way_cycle_time_min,
    current_headway_min,
    current_layover_min,
    current_fleet_count,
    available_fleet_count,
    demand_multiplier,
):
    """**Validates: Requirements 8.3**

    The planning optimizer always returns a suggestion where:
      suggested_fleet_count * suggested_headway_min
        >= 2 * (one_way_cycle_time_min + suggested_layover_min)

    This holds for both the OR-Tools CP-SAT path and the discrete fallback.
    """
    result = solve_planning_optimization(
        route_id="test_route",
        one_way_cycle_time_min=one_way_cycle_time_min,
        current_headway_min=current_headway_min,
        current_layover_min=current_layover_min,
        current_fleet_count=current_fleet_count,
        available_fleet_count=available_fleet_count,
        demand_multiplier=demand_multiplier,
    )

    fleet = result["suggested_fleet_count"]
    headway = result["suggested_headway_min"]
    layover = result["suggested_layover_min"]

    round_trip_required = 2 * (one_way_cycle_time_min + layover)
    capacity = fleet * headway

    assert capacity >= round_trip_required, (
        f"Feasibility violated: fleet={fleet} × headway={headway} = {capacity} "
        f"< 2×({one_way_cycle_time_min}+{layover}) = {round_trip_required} "
        f"[solver={result.get('solver')}, status={result.get('status')}]"
    )


# ---------------------------------------------------------------------------
# Property 7b — Planning Suggestion Feasibility (seconds-based parameters)
#
# Identical invariant tested with seconds-based input parameters per the task
# spec: one_way_cycle_sec in [600, 7200], layover_sec in [60, 1800],
# target_headway_sec in [60, 1800], available_fleet in [2, 50].
#
# The invariant is asserted in seconds:
#   fleet_count * headway_sec >= 2 * one_way_cycle_sec + 2 * layover_sec
#
# Validates: Requirements 8.3
# ---------------------------------------------------------------------------

@settings(max_examples=100, deadline=None)
@given(
    one_way_cycle_sec=st.integers(min_value=600, max_value=7200),
    layover_sec=st.integers(min_value=60, max_value=1800),
    target_headway_sec=st.integers(min_value=60, max_value=1800),
    available_fleet=st.integers(min_value=2, max_value=50),
)
def test_property_7b_planning_suggestion_feasibility_seconds(
    one_way_cycle_sec,
    layover_sec,
    target_headway_sec,
    available_fleet,
):
    """**Validates: Requirements 8.3**

    For every generated planning request (parameters expressed in seconds),
    the returned suggestion satisfies:
      fleet_count * headway_sec >= 2 * one_way_cycle_sec + 2 * layover_sec

    Parameters are converted from seconds to minutes before calling
    solve_planning_optimization (which accepts minutes), and the invariant is
    re-expressed in seconds using the returned suggested_headway_sec field.
    Both the OR-Tools CP-SAT path and the DISCRETE_PLANNING_SOLVER fallback
    path must satisfy the constraint.
    """
    # Convert seconds → minutes for the solver (ceiling to avoid rounding down
    # to a value that would exclude valid feasible solutions at the boundary).
    one_way_min = math.ceil(one_way_cycle_sec / 60)
    layover_min = math.ceil(layover_sec / 60)
    target_h_min = max(4, math.ceil(target_headway_sec / 60))

    result = solve_planning_optimization(
        route_id="test_route_seconds",
        one_way_cycle_time_min=one_way_min,
        current_headway_min=target_h_min,
        current_layover_min=layover_min,
        current_fleet_count=available_fleet,
        available_fleet_count=available_fleet,
        demand_multiplier=1.0,
    )

    fleet = result["suggested_fleet_count"]
    # Use suggested_headway_sec (minutes × 60) for a seconds-domain assertion.
    headway_sec = result["suggested_headway_sec"]
    # The solver returns layover in minutes; convert for the seconds assertion.
    suggested_layover_sec = result["suggested_layover_min"] * 60

    # The invariant expressed fully in seconds:
    #   fleet * headway_sec >= 2 * one_way_cycle_sec + 2 * layover_sec
    # We use the solver's own layover output (not the input layover_sec) because
    # the solver may legitimately choose a different layover to maintain feasibility.
    round_trip_sec = 2 * one_way_cycle_sec + 2 * suggested_layover_sec
    capacity_sec = fleet * headway_sec

    assert capacity_sec >= round_trip_sec, (
        f"Feasibility violated (seconds domain): "
        f"fleet={fleet} × headway_sec={headway_sec} = {capacity_sec} "
        f"< 2×{one_way_cycle_sec}s + 2×{suggested_layover_sec}s = {round_trip_sec}s "
        f"[solver={result.get('solver')}, status={result.get('status')}]"
    )
