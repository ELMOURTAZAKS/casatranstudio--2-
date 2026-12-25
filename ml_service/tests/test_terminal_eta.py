"""Unit tests for direction-aware Terminal ETA aggregation.

Covers Requirements 4.1 (aggregation of Segment ETA components and scheduled
dwells over remaining stops), 4.2 (direction-respecting ordered sequences), and
4.4 (zero Terminal ETA at/past the last stop).
"""
from __future__ import annotations

import sys
from pathlib import Path

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from ml_service.terminal_eta import (
    INBOUND,
    OUTBOUND,
    BusState,
    Corridor,
    CorridorStop,
    compute_terminal_eta,
    mirror_sequence,
    terminal_eta_payload,
)


def make_outbound_stops(
    etas: list[float], dwells: list[float]
) -> tuple[CorridorStop, ...]:
    """Canonical OUTBOUND ordered sequence; the origin's edge ETA is zero."""
    n = max(len(etas), len(dwells))
    etas = etas + [0.0] * (n - len(etas))
    dwells = dwells + [0.0] * (n - len(dwells))
    return tuple(
        CorridorStop(
            stop_id=f"S{i}",
            segment_eta_sec=0.0 if i == 0 else etas[i],
            dwell_sec=dwells[i],
        )
        for i in range(n)
    )


def mirrored_corridor(stops: tuple[CorridorStop, ...]) -> Corridor:
    return Corridor(
        route_id="R1",
        stop_sequences={
            OUTBOUND: stops,
            INBOUND: mirror_sequence(stops),
        },
    )


def test_terminal_eta_sums_remaining_segment_etas_and_dwells():
    # Edges into S1..S4 carry ETAs 60..120; dwells only at intermediate stops.
    stops = make_outbound_stops(
        etas=[0.0, 60.0, 90.0, 120.0, 0.0],
        dwells=[0.0, 20.0, 0.0, 30.0, 0.0],
    )
    corridor = mirrored_corridor(stops)
    result = compute_terminal_eta(
        BusState(bus_id="B1", route_id="R1", direction=OUTBOUND, next_stop_index=1),
        corridor,
    )
    # Remaining stops S1..S4: travel 60+90+120+0 = 270s, dwells at S1..S3 =
    # 20+0+30 = 50s (S4 dwell excluded as the terminal's own dwell), total 320s.
    assert result.terminal_eta_sec == pytest.approx(270.0 + 50.0)
    assert result.remaining_stop_count == 4
    assert result.travel_component_sec == pytest.approx(270.0)
    assert result.dwell_component_sec == pytest.approx(50.0)
    assert [c.stop_id for c in result.stop_contributions] == ["S1", "S2", "S3", "S4"]
    assert result.stop_contributions[-1].cumulative_eta_sec == pytest.approx(
        result.terminal_eta_sec
    )


def test_terminal_eta_dominates_next_stop_segment_eta():
    stops = make_outbound_stops(
        etas=[0.0, 45.5, 88.0, 130.25],
        dwells=[0.0, 15.0, 10.0, 0.0],
    )
    corridor = mirrored_corridor(stops)
    for k in range(len(stops)):
        result = compute_terminal_eta(
            BusState(bus_id="B2", route_id="R1", direction=OUTBOUND, next_stop_index=k),
            corridor,
        )
        next_stop_eta = result.stop_contributions[0].segment_eta_sec
        assert result.terminal_eta_sec >= next_stop_eta - 1e-9
        assert result.terminal_eta_sec >= 0.0


def test_terminal_eta_is_non_increasing_along_progression():
    stops = make_outbound_stops(
        etas=[0.0, 70.0, 65.0, 95.0, 40.0],
        dwells=[0.0, 25.0, 5.0, 30.0, 0.0],
    )
    corridor = mirrored_corridor(stops)
    previous = None
    for k in range(len(stops) + 1):
        result = compute_terminal_eta(
            BusState(bus_id="B3", route_id="R1", direction=OUTBOUND, next_stop_index=k),
            corridor,
        )
        if previous is not None:
            assert result.terminal_eta_sec <= previous + 1e-9
        previous = result.terminal_eta_sec


def test_terminal_eta_zero_at_and_past_last_stop():
    stops = make_outbound_stops(
        etas=[0.0, 50.0, 60.0], dwells=[0.0, 10.0, 0.0]
    )
    corridor = mirrored_corridor(stops)
    for k in (len(stops), len(stops) + 3):
        result = compute_terminal_eta(
            BusState(bus_id="B4", route_id="R1", direction=OUTBOUND, next_stop_index=k),
            corridor,
        )
        assert result.terminal_eta_sec == 0.0
        assert result.remaining_stop_count == 0
        assert result.stop_contributions == ()
        assert result.travel_component_sec == 0.0
        assert result.dwell_component_sec == 0.0


def test_inbound_uses_reversed_ordered_sequence():
    stops = make_outbound_stops(
        etas=[0.0, 60.0, 90.0, 120.0],
        dwells=[0.0, 20.0, 30.0, 0.0],
    )
    corridor = mirrored_corridor(stops)
    inbound_ids = [s.stop_id for s in corridor.ordered_stops(INBOUND)]
    assert inbound_ids == ["S3", "S2", "S1", "S0"]

    result = compute_terminal_eta(
        BusState(bus_id="B5", route_id="R1", direction=INBOUND, next_stop_index=0),
        corridor,
    )
    assert [c.stop_id for c in result.stop_contributions] == inbound_ids
    # Inbound travel: edges S3->S2 (120s), S2->S1 (90s), S1->S0 (60s) = 270s;
    # dwells kept at their own stops: S2 30s + S1 20s = 50s (S0 is terminal).
    assert result.travel_component_sec == pytest.approx(270.0)
    assert result.dwell_component_sec == pytest.approx(50.0)
    assert result.terminal_eta_sec == pytest.approx(320.0)


def test_mirrored_directions_share_total_travel_component():
    stops = make_outbound_stops(
        etas=[0.0, 60.0, 90.0, 120.0, 45.0],
        dwells=[5.0, 20.0, 0.0, 30.0, 0.0],
    )
    corridor = mirrored_corridor(stops)
    outbound = compute_terminal_eta(
        BusState(bus_id="B6", route_id="R1", direction=OUTBOUND, next_stop_index=0),
        corridor,
    )
    inbound = compute_terminal_eta(
        BusState(bus_id="B6", route_id="R1", direction=INBOUND, next_stop_index=0),
        corridor,
    )
    assert outbound.travel_component_sec == pytest.approx(inbound.travel_component_sec)
    # Dwells stay attached to their physical stops on both directions, and the
    # origin stop of each direction is the other's terminal, so the excluded
    # terminal dwell differs only by the origin's dwell (5s here).
    assert outbound.dwell_component_sec == pytest.approx(
        inbound.dwell_component_sec + 5.0
    )


def test_corridor_isolation_between_routes_and_directions():
    stops = make_outbound_stops(etas=[0.0, 30.0], dwells=[0.0, 0.0])
    corridor = mirrored_corridor(stops)

    with pytest.raises(ValueError):
        compute_terminal_eta(
            BusState(bus_id="B7", route_id="R2", direction=OUTBOUND, next_stop_index=0),
            corridor,
        )
    with pytest.raises(ValueError):
        compute_terminal_eta(
            BusState(bus_id="B7", route_id="R1", direction="NORTHBOUND", next_stop_index=0),
            corridor,
        )
    with pytest.raises(ValueError):
        BusState(bus_id="B7", route_id="R1", direction=OUTBOUND, next_stop_index=-1)
    with pytest.raises(ValueError):
        CorridorStop(stop_id="X", segment_eta_sec=-1.0)
    one_direction = Corridor(route_id="R1", stop_sequences={OUTBOUND: stops})
    with pytest.raises(ValueError):
        compute_terminal_eta(
            BusState(bus_id="B7", route_id="R1", direction=INBOUND, next_stop_index=0),
            one_direction,
        )


def test_empty_sequence_yields_zero():
    corridor = Corridor(route_id="R1", stop_sequences={OUTBOUND: ()})
    result = compute_terminal_eta(
        BusState(bus_id="B8", route_id="R1", direction=OUTBOUND, next_stop_index=0),
        corridor,
    )
    assert result.terminal_eta_sec == 0.0
    assert result.stop_contributions == ()


def test_payload_shape_is_json_ready():
    stops = make_outbound_stops(etas=[0.0, 60.0, 90.0], dwells=[0.0, 20.0, 0.0])
    payload = terminal_eta_payload(
        BusState(bus_id="B9", route_id="R1", direction=OUTBOUND, next_stop_index=1),
        mirrored_corridor(stops),
    )
    assert payload["bus_id"] == "B9"
    assert payload["direction"] == OUTBOUND
    assert payload["terminal_eta_sec"] == pytest.approx(60.0 + 20.0 + 90.0)
    assert payload["remaining_stop_count"] == 2
    assert {c["stop_id"] for c in payload["stop_contributions"]} == {"S1", "S2"}


@settings(max_examples=120, deadline=None)
@given(
    etas=st.lists(st.floats(min_value=0.0, max_value=600.0), min_size=1, max_size=12),
    dwells=st.lists(st.floats(min_value=0.0, max_value=120.0), min_size=1, max_size=12),
    direction=st.sampled_from([OUTBOUND, INBOUND]),
    start=st.integers(min_value=0, max_value=12),
)
def test_generated_monotonicity_and_dominance(etas, dwells, direction, start):
    """Quick generated check: Terminal ETA dominates the next-stop Segment ETA,
    is non-negative, never increases as the bus progresses, and hits zero at the
    terminal for both directions. (Full property suites live in later tasks.)
    """
    n = max(len(etas), len(dwells))
    stops = make_outbound_stops(
        etas=(etas + [0.0] * n)[:n],
        dwells=(dwells + [0.0] * n)[:n],
    )
    corridor = mirrored_corridor(stops)
    sequence_len = len(stops)
    start = min(start, sequence_len)

    previous: float | None = None
    for k in range(start, sequence_len + 1):
        result = compute_terminal_eta(
            BusState(bus_id="BG", route_id="R1", direction=direction, next_stop_index=k),
            corridor,
        )
        assert result.terminal_eta_sec >= 0.0
        if result.stop_contributions:
            assert (
                result.terminal_eta_sec
                >= result.stop_contributions[0].segment_eta_sec - 1e-5
            )
        if previous is not None:
            assert result.terminal_eta_sec <= previous + 1e-6
        previous = result.terminal_eta_sec

    at_terminal = compute_terminal_eta(
        BusState(bus_id="BG", route_id="R1", direction=direction, next_stop_index=sequence_len),
        corridor,
    )
    assert at_terminal.terminal_eta_sec == 0.0
