"""
Direction-aware Terminal ETA aggregation for Casatran Studio's ML Service.

Terminal ETA is the predicted remaining time from a bus's current position to the
last stop of its corridor (route + direction). It is a pure aggregation of
per-stop Segment ETA components and scheduled dwell seconds over every remaining
stop of the corridor's ordered stop sequence for the bus's direction:

  - OUTBOUND aggregation walks the stop sequence in ascending canonical order.
  - INBOUND aggregation walks the mirrored (reversed) ordered sequence supplied
    for the INBOUND direction; sequences are never mixed across directions.

A bus at or past the last stop of its corridor yields terminal_eta_sec == 0 with
an empty breakdown.

This module is intentionally pure and typed (no I/O, no model state) so that the
batch prediction handler in app.py can compose it with XGBoost Segment ETA output,
and so that Hypothesis property suites can exercise it directly.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Mapping, Sequence

OUTBOUND = "OUTBOUND"
INBOUND = "INBOUND"
DIRECTIONS = (OUTBOUND, INBOUND)

# "OUTBOUND" | "INBOUND" — kept a plain alias so Python 3.11 runtimes work.
Direction = str


def _validate_direction(direction: str) -> Direction:
    if direction not in DIRECTIONS:
        raise ValueError(
            f"unknown direction {direction!r}; expected one of {DIRECTIONS}"
        )
    return direction


@dataclass(frozen=True)
class CorridorStop:
    """One stop of a corridor's direction-ordered stop sequence.

    `segment_eta_sec` is the predicted travel time from the preceding stop of the
    same direction sequence to this stop (the Segment ETA component of the edge
    ending at this stop). `dwell_sec` is the scheduled dwell served at this stop.
    """

    stop_id: str
    segment_eta_sec: float
    dwell_sec: float = 0.0

    def __post_init__(self) -> None:
        if not self.stop_id:
            raise ValueError("CorridorStop.stop_id must be a non-empty identifier")
        if self.segment_eta_sec < 0.0:
            raise ValueError(
                f"CorridorStop {self.stop_id!r} has negative segment_eta_sec "
                f"{self.segment_eta_sec}"
            )
        if self.dwell_sec < 0.0:
            raise ValueError(
                f"CorridorStop {self.stop_id!r} has negative dwell_sec {self.dwell_sec}"
            )


@dataclass(frozen=True)
class Corridor:
    """A corridor identified by (route_id, direction-keyed ordered stop sequences).

    `stop_sequences` maps each direction ("OUTBOUND"/"INBOUND") to the ordered
    stop sequence traveled on that direction, from that direction's origin to its
    terminal. The caller supplies the direction-keyed sequences (the INBOUND
    sequence is the mirrored, reversed counterpart of the OUTBOUND sequence);
    aggregation never mixes sequences across directions.
    """

    route_id: str
    stop_sequences: Mapping[str, tuple[CorridorStop, ...]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        if not self.route_id:
            raise ValueError("Corridor.route_id must be a non-empty identifier")
        for direction, stops in self.stop_sequences.items():
            _validate_direction(direction)
            if not isinstance(stops, tuple):
                raise TypeError(
                    f"stop_sequences[{direction!r}] must be a tuple of CorridorStop"
                )

    def ordered_stops(self, direction: str) -> tuple[CorridorStop, ...]:
        """Return the ordered stop sequence traveled on `direction`, never a mix."""
        _validate_direction(direction)
        sequence = self.stop_sequences.get(direction)
        if sequence is None:
            raise ValueError(
                f"corridor {self.route_id!r} has no stop sequence for direction "
                f"{direction!r}"
            )
        return sequence

    def has_direction(self, direction: str) -> bool:
        return _validate_direction(direction) in self.stop_sequences


@dataclass(frozen=True)
class BusState:
    """A bus's position along its corridor's direction-ordered stop sequence.

    `next_stop_index` is the index, within the ordered stop sequence of the bus's
    direction, of the next scheduled stop the bus is traveling toward. Values at
    or beyond the sequence length mean the bus is at or past the terminal.
    """

    bus_id: str
    route_id: str
    direction: str
    next_stop_index: int

    def __post_init__(self) -> None:
        if not self.bus_id:
            raise ValueError("BusState.bus_id must be a non-empty identifier")
        if not self.route_id:
            raise ValueError("BusState.route_id must be a non-empty identifier")
        _validate_direction(self.direction)
        if self.next_stop_index < 0:
            raise ValueError(
                f"bus {self.bus_id!r} has negative next_stop_index "
                f"{self.next_stop_index}"
            )


@dataclass(frozen=True)
class StopContribution:
    """Per-stop contribution of one remaining stop to the Terminal ETA."""

    stop_id: str
    segment_eta_sec: float
    dwell_sec: float
    cumulative_eta_sec: float


@dataclass(frozen=True)
class TerminalEtaResult:
    """Provenance-free pure aggregation output for one bus."""

    bus_id: str
    route_id: str
    direction: str
    terminal_eta_sec: float
    remaining_stop_count: int
    travel_component_sec: float
    dwell_component_sec: float
    stop_contributions: tuple[StopContribution, ...]


def mirror_sequence(
    outbound_stops: Sequence[CorridorStop],
) -> tuple[CorridorStop, ...]:
    """Build the INBOUND ordered stop sequence from the canonical OUTBOUND one.

    The inbound corridor travels the same physical segments in reverse, so the
    stop order is reversed and each edge's Segment ETA component is re-attached
    to the stop it now precedes. Scheduled dwells stay attached to their stop.
    The total travel component of the mirrored sequence equals the outbound one.
    """
    stops = tuple(outbound_stops)
    n = len(stops)
    if n == 0:
        return ()
    inbound: list[CorridorStop] = []
    for j in range(n):
        # Inbound stop j is outbound stop (n - 1 - j); the edge traveled to reach
        # it is the outbound edge between indices (n - j) and (n - 1 - j), whose
        # Segment ETA component lives on outbound index (n - j) when it exists.
        outbound_edge_index = n - j
        edge_eta = (
            stops[outbound_edge_index].segment_eta_sec
            if outbound_edge_index < n
            else 0.0
        )
        mirrored = stops[n - 1 - j]
        inbound.append(
            CorridorStop(
                stop_id=mirrored.stop_id,
                segment_eta_sec=edge_eta,
                dwell_sec=mirrored.dwell_sec,
            )
        )
    return tuple(inbound)


def compute_terminal_eta(bus_state: BusState, corridor: Corridor) -> TerminalEtaResult:
    """Aggregate Segment ETA components and scheduled dwells into a Terminal ETA.

    Sums, over every remaining stop of the bus's corridor direction sequence
    starting at `next_stop_index`: the Segment ETA component of each remaining
    stop plus the scheduled dwell served at each remaining stop, excluding the
    dwell of the terminal itself (arrival at the terminal ends the trip). A bus
    at or past the terminal yields terminal_eta_sec == 0 and an empty breakdown.
    """
    if bus_state.route_id != corridor.route_id:
        raise ValueError(
            f"bus {bus_state.bus_id!r} belongs to route {bus_state.route_id!r} "
            f"but corridor is {corridor.route_id!r}; corridors must not be mixed"
        )

    # Direction handling is explicit: only the sequence keyed by the bus's own
    # direction is ever consulted, for OUTBOUND ascending or INBOUND mirrored.
    ordered_stops = corridor.ordered_stops(bus_state.direction)

    remaining = ordered_stops[bus_state.next_stop_index :]
    if not remaining:
        return TerminalEtaResult(
            bus_id=bus_state.bus_id,
            route_id=bus_state.route_id,
            direction=bus_state.direction,
            terminal_eta_sec=0.0,
            remaining_stop_count=0,
            travel_component_sec=0.0,
            dwell_component_sec=0.0,
            stop_contributions=(),
        )

    last_index = len(remaining) - 1
    contributions: list[StopContribution] = []
    cumulative = 0.0
    travel_total = 0.0
    dwell_total = 0.0
    for i, stop in enumerate(remaining):
        cumulative += stop.segment_eta_sec
        travel_total += stop.segment_eta_sec
        # The terminal's own dwell is not part of the time to arrive at it.
        dwell = stop.dwell_sec if i < last_index else 0.0
        cumulative += dwell
        dwell_total += dwell
        contributions.append(
            StopContribution(
                stop_id=stop.stop_id,
                segment_eta_sec=stop.segment_eta_sec,
                dwell_sec=dwell,
                cumulative_eta_sec=round(cumulative, 6),
            )
        )

    return TerminalEtaResult(
        bus_id=bus_state.bus_id,
        route_id=bus_state.route_id,
        direction=bus_state.direction,
        terminal_eta_sec=round(cumulative, 6),
        remaining_stop_count=len(remaining),
        travel_component_sec=round(travel_total, 6),
        dwell_component_sec=round(dwell_total, 6),
        stop_contributions=tuple(contributions),
    )


def terminal_eta_payload(
    bus_state: BusState, corridor: Corridor
) -> dict[str, object]:
    """JSON-ready dict for wiring into a /predict/batch per-bus result entry."""
    result = compute_terminal_eta(bus_state, corridor)
    return {
        "bus_id": result.bus_id,
        "route_id": result.route_id,
        "direction": result.direction,
        "terminal_eta_sec": result.terminal_eta_sec,
        "remaining_stop_count": result.remaining_stop_count,
        "travel_component_sec": result.travel_component_sec,
        "dwell_component_sec": result.dwell_component_sec,
        "stop_contributions": [
            {
                "stop_id": c.stop_id,
                "segment_eta_sec": c.segment_eta_sec,
                "dwell_sec": c.dwell_sec,
                "cumulative_eta_sec": c.cumulative_eta_sec,
            }
            for c in result.stop_contributions
        ],
    }
