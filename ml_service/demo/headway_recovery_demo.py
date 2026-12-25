"""
Casatran Headway Recovery Demo
================================
End-to-end PFA presentation script that:

1. Seeds a three-bus bunched convoy on a synthetic 10-stop OUTBOUND corridor
   modelled as a directed networkx graph (edge weights = travel times in seconds).
2. Calls ``solve_holding_optimization`` from optimizer.py with the bunched
   convoy state and also derives the theoretical full-recovery hold for each bus.
3. Replays the convoy twice with simpy — once with the optimizer's holds and
   once with the theoretical holds — so the presentation shows both what the
   solver recommends and what full 300 s separation looks like.
4. Prints a formatted stop-by-stop table with headway progression, corridor KPIs,
   and an explicit "recovery achieved" verdict for each scenario.
5. Exports both trajectories to ``ml_service/demo/trajectory_output.json``.

Requirements demonstrated:
  - 6.1  Hold decisions carry ``recommended_hold_sec`` and ``target_stop_id``.
         The corridor leader (Bus-1) always receives hold = 0 (Property 5 /
         Requirement 6.2).
  - 7.1  Live corridor KPIs (headway regularity, bunching count, holding
         activity) derived from the progression log and printed as operator view.

Run from the ml_service directory:
    python demo/headway_recovery_demo.py
"""
from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# ---------------------------------------------------------------------------
# Ensure the ml_service package root is importable when running from that dir
# ---------------------------------------------------------------------------
_HERE = Path(__file__).parent.resolve()
_ML_SERVICE_ROOT = _HERE.parent
if str(_ML_SERVICE_ROOT) not in sys.path:
    sys.path.insert(0, str(_ML_SERVICE_ROOT))

import networkx as nx  # noqa: E402  (after path fix)
import pandas as pd  # noqa: E402
import simpy  # noqa: E402

from optimizer import solve_holding_optimization  # noqa: E402

# ---------------------------------------------------------------------------
# Corridor definition
# ---------------------------------------------------------------------------

ROUTE_ID = "L42"
DIRECTION = "OUTBOUND"
TARGET_HEADWAY_SEC = 300   # 5-minute headway target
MIN_HEADWAY_SEC = 60       # hard minimum between consecutive buses
DWELL_SEC = 30             # scheduled dwell at every stop (seconds)
STOP_IDS = [f"S{i:02d}" for i in range(1, 11)]  # S01 … S10

# Travel times (seconds) on each directed edge — realistic urban segment mix.
# TRAVEL_TIMES[i] = travel time from STOP_IDS[i] to STOP_IDS[i+1].
_TRAVEL_TIMES: list[int] = [120, 90, 150, 110, 130, 95, 140, 100, 115, 125]

# Recovery threshold: headway ≥ this fraction of target is considered recovered.
RECOVERY_THRESHOLD = 0.85


def build_corridor_graph() -> nx.DiGraph:
    """Build a directed networkx graph modelling the 10-stop OUTBOUND corridor.

    Nodes are stop IDs; directed edges carry ``travel_time`` (seconds) as the
    weight so networkx shortest-path ETAs are available for reference.
    """
    G = nx.DiGraph()
    G.add_nodes_from(STOP_IDS)
    for i in range(len(STOP_IDS) - 1):
        G.add_edge(STOP_IDS[i], STOP_IDS[i + 1], travel_time=_TRAVEL_TIMES[i])
    return G


def travel_time_to_next(graph: nx.DiGraph, stop_id: str) -> int:
    """Return the travel time (seconds) from stop_id to the next corridor stop."""
    successors = list(graph.successors(stop_id))
    return int(graph[stop_id][successors[0]]["travel_time"]) if successors else 0


# ---------------------------------------------------------------------------
# Simulation data structures
# ---------------------------------------------------------------------------

@dataclass
class StopEvent:
    stop_id: str
    bus_id: str
    arrival_time: float
    departure_time: float
    hold_applied_sec: float
    headway_to_preceding: float | None   # None for the corridor leader at this stop


@dataclass
class BusDef:
    bus_id: str
    initial_eta_sec: float   # simulated time when the bus reaches S01
    max_hold_sec: int = 600
    passenger_load: int = 20
    waiting_passengers: int = 10


# ---------------------------------------------------------------------------
# Bunched initial state: all three buses arrive at S01 within 90 seconds.
# Bus-1 is the corridor leader (arrives first) and always gets hold = 0.
# ---------------------------------------------------------------------------

BUSES: list[BusDef] = [
    BusDef(bus_id="Bus-1", initial_eta_sec=0,  max_hold_sec=0,   passenger_load=25, waiting_passengers=15),
    BusDef(bus_id="Bus-2", initial_eta_sec=30, max_hold_sec=600, passenger_load=20, waiting_passengers=12),
    BusDef(bus_id="Bus-3", initial_eta_sec=60, max_hold_sec=600, passenger_load=18, waiting_passengers=10),
]


# ---------------------------------------------------------------------------
# CP-SAT hold computation
# ---------------------------------------------------------------------------

def compute_optimizer_holds(graph: nx.DiGraph) -> dict[str, Any]:
    """Call solve_holding_optimization with the bunched convoy state at S01.

    Returns the raw optimizer result dict (includes solver, decisions, etc.).
    """
    corridor_id = f"{ROUTE_ID}|{DIRECTION}"
    next_stop_id = STOP_IDS[1]  # holds anchor at S01, before departing to S02

    optimizer_buses = [
        {
            "bus_id": b.bus_id,
            "estimated_arrival_sec": int(b.initial_eta_sec),
            "max_hold_sec": b.max_hold_sec,
            "min_headway_sec": MIN_HEADWAY_SEC,
            # actual observed inter-arrival gap from the preceding bus (bunched);
            # the leader uses the target headway so the solver does not hold it.
            "current_headway_sec": (
                TARGET_HEADWAY_SEC
                if i == 0
                else int(BUSES[i].initial_eta_sec - BUSES[i - 1].initial_eta_sec)
            ),
            "passenger_load": b.passenger_load,
            "waiting_passengers": b.waiting_passengers,
            "next_stop_id": next_stop_id,
            "next_stop_name": next_stop_id,
        }
        for i, b in enumerate(BUSES)
    ]

    return solve_holding_optimization(
        corridor_id=corridor_id,
        scheduled_headway_sec=TARGET_HEADWAY_SEC,
        buses=optimizer_buses,
    )


def compute_theoretical_holds() -> dict[str, int]:
    """Compute the exact holds needed for full 300 s departure-to-departure separation.

    Bus-1 departs at DWELL_SEC (= 30 s).
    Bus-2 must depart at 30 + 300 = 330 s → hold = 330 − 30 − 30 = 270 s.
    Bus-3 must depart at 30 + 600 = 630 s → hold = 630 − 60 − 30 = 540 s.

    These are the theoretically perfect holds that CP-SAT would reach with no
    max_hold_sec cap and the OPTIMAL objective.  When OR-Tools is unavailable,
    the heuristic fallback applies a 45 % partial correction; this function
    provides the exact ideal values for comparison.
    """
    bus1_departure = BUSES[0].initial_eta_sec + DWELL_SEC  # 0 + 30 = 30
    holds: dict[str, int] = {}
    for i, bus in enumerate(BUSES):
        if i == 0:
            holds[bus.bus_id] = 0
        else:
            target_departure = bus1_departure + i * TARGET_HEADWAY_SEC
            hold = int(target_departure - bus.initial_eta_sec - DWELL_SEC)
            holds[bus.bus_id] = max(0, hold)
    return holds


def holds_by_bus(result: dict[str, Any]) -> dict[str, int]:
    return {d["bus_id"]: int(d["recommended_hold_sec"]) for d in result["decisions"]}


# ---------------------------------------------------------------------------
# simpy discrete-event simulation — holds applied at S01 only
# ---------------------------------------------------------------------------

def run_simulation(
    graph: nx.DiGraph,
    hold_map: dict[str, int],
) -> list[StopEvent]:
    """Drive each bus through all 10 stops, applying holds at S01 only."""
    events: list[StopEvent] = []
    # Maps stop_id -> list of (bus_id, arrival_time) in arrival order
    arrivals_at_stop: dict[str, list[tuple[str, float]]] = {s: [] for s in STOP_IDS}

    env = simpy.Environment()

    def bus_process(env: simpy.Environment, bus: BusDef) -> Any:
        yield env.timeout(bus.initial_eta_sec)

        for idx, stop_id in enumerate(STOP_IDS):
            arrival = env.now

            prior = arrivals_at_stop[stop_id]
            headway = (arrival - prior[-1][1]) if prior else None
            arrivals_at_stop[stop_id].append((bus.bus_id, arrival))

            # Hold applied at S01 only
            hold = hold_map.get(bus.bus_id, 0) if idx == 0 else 0
            dwell_total = DWELL_SEC + hold
            departure = arrival + dwell_total

            events.append(StopEvent(
                stop_id=stop_id,
                bus_id=bus.bus_id,
                arrival_time=arrival,
                departure_time=departure,
                hold_applied_sec=hold,
                headway_to_preceding=round(headway, 1) if headway is not None else None,
            ))

            if idx < len(STOP_IDS) - 1:
                tt = travel_time_to_next(graph, stop_id)
                yield env.timeout(dwell_total + tt)

    for bus in BUSES:
        env.process(bus_process(env, bus))

    env.run()
    return events


# ---------------------------------------------------------------------------
# Output formatting
# ---------------------------------------------------------------------------

def _fmt_time(sec: float) -> str:
    total = int(round(sec))
    m, s = divmod(total, 60)
    return f"{m}:{s:02d}"


def _fmt_headway(hw: float | None, hold: float) -> str:
    if hw is None:
        return "—"
    tag = " (held)" if hold > 0 else ""
    return f"{int(round(hw))}s{tag}"


def build_summary_table(events: list[StopEvent]) -> pd.DataFrame:
    rows = []
    for e in events:
        rows.append({
            "Stop": e.stop_id,
            "Bus": e.bus_id,
            "Arrival": _fmt_time(e.arrival_time),
            "Departure": _fmt_time(e.departure_time),
            "Headway": _fmt_headway(e.headway_to_preceding, e.hold_applied_sec),
            "arrival_sec": e.arrival_time,
            "departure_sec": e.departure_time,
            "headway_sec": e.headway_to_preceding,
            "hold_sec": e.hold_applied_sec,
        })
    return pd.DataFrame(rows)


def compute_terminal_headways(events: list[StopEvent]) -> list[tuple[str, str, float]]:
    """Return (bus_a, bus_b, headway_sec) arrival pairs at the terminal stop (S10)."""
    terminal_id = STOP_IDS[-1]
    at_terminal = sorted(
        [(e.bus_id, e.arrival_time) for e in events if e.stop_id == terminal_id],
        key=lambda x: x[1],
    )
    return [
        (bus_a, bus_b, round(t_b - t_a, 1))
        for (bus_a, t_a), (bus_b, t_b) in zip(at_terminal, at_terminal[1:])
    ]


def build_kpi_summary(events: list[StopEvent]) -> dict[str, Any]:
    """
    Corridor KPI summary (Requirement 7.1): headway regularity, bunching count,
    holding activity, and recovery status derived from the progression log.
    """
    df = build_summary_table(events)
    headways = df["headway_sec"].dropna().tolist()
    if not headways:
        return {}

    avg_hw = sum(headways) / len(headways)
    std_hw = pd.Series(headways).std()
    cv = (std_hw / avg_hw * 100) if avg_hw > 0 else 0.0

    terminal_headways = compute_terminal_headways(events)
    final_headways = [hw for _, _, hw in terminal_headways]
    recovered = all(hw >= TARGET_HEADWAY_SEC * RECOVERY_THRESHOLD for hw in final_headways) if final_headways else False

    total_hold = int(df["hold_sec"].sum())
    hold_events = int((df["hold_sec"] > 0).sum())

    return {
        "corridor_id": f"{ROUTE_ID}|{DIRECTION}",
        "avg_headway_at_terminal_sec": round(
            sum(final_headways) / len(final_headways), 1
        ) if final_headways else 0,
        "headway_cv_all_stops_pct": round(cv, 1),
        "total_hold_applied_sec": total_hold,
        "hold_events": hold_events,
        "terminal_headways": [
            {"bus_a": a, "bus_b": b, "headway_sec": hw}
            for a, b, hw in terminal_headways
        ],
        "recovery_achieved": recovered,
    }


def _print_scenario(
    label: str,
    hold_map: dict[str, int],
    solver_label: str,
    events: list[StopEvent],
    df: pd.DataFrame,
) -> None:
    initial_headways = [b.initial_eta_sec for b in BUSES[1:]]
    avg_initial = sum(initial_headways) / len(initial_headways) if initial_headways else 0

    hold_strs = ", ".join(f"{bid}: {h}s" for bid, h in hold_map.items())

    print()
    print(f"── {label} ─{'─' * max(0, 55 - len(label))}")
    print(f"Solver  : {solver_label}")
    print(f"Initial : 3 buses bunched (avg headway {avg_initial:.0f}s, target {TARGET_HEADWAY_SEC}s)")
    print(f"Holds   : {hold_strs}")
    print()

    display_cols = ["Stop", "Bus", "Arrival", "Departure", "Headway"]
    display = df[display_cols].copy()
    col_widths = {c: max(len(c), display[c].str.len().max()) for c in display_cols}
    header = " | ".join(f"{c:<{col_widths[c]}}" for c in display_cols)
    separator = "-+-".join("-" * col_widths[c] for c in display_cols)
    print(header)
    print(separator)
    for _, row in display.iterrows():
        print(" | ".join(f"{str(row[c]):<{col_widths[c]}}" for c in display_cols))

    terminal_headways = compute_terminal_headways(events)
    terminal_parts = []
    for bus_a, bus_b, hw in terminal_headways:
        tick = "✓" if hw >= TARGET_HEADWAY_SEC * RECOVERY_THRESHOLD else "✗"
        terminal_parts.append(f"{bus_a}→{bus_b}: {hw:.0f}s {tick}")

    kpi = build_kpi_summary(events)
    print()
    print(f"Final headways at terminal : {', '.join(terminal_parts)}")
    print(f"Recovery achieved          : {'Yes ✓' if kpi.get('recovery_achieved') else 'No  ✗'}")
    print(f"Avg headway at terminal    : {kpi['avg_headway_at_terminal_sec']}s "
          f"(target: {TARGET_HEADWAY_SEC}s)")
    print(f"Total hold applied         : {kpi['total_hold_applied_sec']}s "
          f"over {kpi['hold_events']} event(s)")


def print_demo(
    optimizer_result: dict[str, Any],
    optimizer_events: list[StopEvent],
    theoretical_holds: dict[str, int],
    theoretical_events: list[StopEvent],
) -> None:
    opt_hold_map = holds_by_bus(optimizer_result)
    opt_df = build_summary_table(optimizer_events)
    th_df = build_summary_table(theoretical_events)

    print()
    print("=" * 60)
    print("     Casatran Headway Recovery Demo")
    print("=" * 60)
    print(f"Corridor : {ROUTE_ID} {DIRECTION}, {len(STOP_IDS)} stops")
    print(f"Target headway: {TARGET_HEADWAY_SEC}s | Dwell: {DWELL_SEC}s | "
          f"Min headway: {MIN_HEADWAY_SEC}s")

    _print_scenario(
        "Scenario A — Optimizer holds",
        opt_hold_map,
        optimizer_result["solver"],
        optimizer_events,
        opt_df,
    )

    _print_scenario(
        "Scenario B — Theoretical full-recovery holds",
        theoretical_holds,
        "ANALYTICAL (ideal CP-SAT target)",
        theoretical_events,
        th_df,
    )

    print()
    print("─" * 60)
    print("Corridor KPIs (Requirement 7.1 — plan-progress visibility):")
    opt_kpi = build_kpi_summary(optimizer_events)
    th_kpi = build_kpi_summary(theoretical_events)
    print(f"  {'Metric':<35} {'Optimizer':>10} {'Theoretical':>13}")
    print(f"  {'Avg headway at terminal (s)':<35} "
          f"{opt_kpi['avg_headway_at_terminal_sec']:>10} "
          f"{th_kpi['avg_headway_at_terminal_sec']:>13}")
    print(f"  {'Headway CV % (all stops)':<35} "
          f"{opt_kpi['headway_cv_all_stops_pct']:>10} "
          f"{th_kpi['headway_cv_all_stops_pct']:>13}")
    print(f"  {'Total hold applied (s)':<35} "
          f"{opt_kpi['total_hold_applied_sec']:>10} "
          f"{th_kpi['total_hold_applied_sec']:>13}")
    print(f"  {'Recovery achieved':<35} "
          f"{'Yes' if opt_kpi['recovery_achieved'] else 'No':>10} "
          f"{'Yes' if th_kpi['recovery_achieved'] else 'No':>13}")
    print("=" * 60)
    print()


def export_trajectory(
    optimizer_result: dict[str, Any],
    optimizer_events: list[StopEvent],
    theoretical_holds: dict[str, int],
    theoretical_events: list[StopEvent],
    output_path: Path,
) -> None:
    def _events_to_list(events: list[StopEvent]) -> list[dict[str, Any]]:
        return [
            {
                "stop_id": e.stop_id,
                "bus_id": e.bus_id,
                "arrival_time_sec": round(e.arrival_time, 2),
                "departure_time_sec": round(e.departure_time, 2),
                "hold_applied_sec": e.hold_applied_sec,
                "headway_to_preceding_sec": e.headway_to_preceding,
            }
            for e in events
        ]

    payload = {
        "meta": {
            "route_id": ROUTE_ID,
            "direction": DIRECTION,
            "stop_ids": STOP_IDS,
            "target_headway_sec": TARGET_HEADWAY_SEC,
        },
        "scenario_optimizer": {
            "solver": optimizer_result["solver"],
            "holds": {d["bus_id"]: d["recommended_hold_sec"] for d in optimizer_result["decisions"]},
            "decisions": optimizer_result["decisions"],
            "trajectory": _events_to_list(optimizer_events),
            "kpis": build_kpi_summary(optimizer_events),
        },
        "scenario_theoretical": {
            "solver": "ANALYTICAL",
            "holds": theoretical_holds,
            "trajectory": _events_to_list(theoretical_events),
            "kpis": build_kpi_summary(theoretical_events),
        },
    }
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with open(output_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=2)
    print(f"Trajectory exported → {output_path}")


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------

def main() -> None:
    graph = build_corridor_graph()

    # Scenario A: optimizer holds (CP-SAT if ortools available, heuristic otherwise)
    optimizer_result = compute_optimizer_holds(graph)
    opt_hold_map = holds_by_bus(optimizer_result)
    optimizer_events = run_simulation(graph, opt_hold_map)

    # Scenario B: theoretical full-recovery holds for comparison
    theoretical_holds = compute_theoretical_holds()
    theoretical_events = run_simulation(graph, theoretical_holds)

    print_demo(optimizer_result, optimizer_events, theoretical_holds, theoretical_events)

    output_path = _HERE / "trajectory_output.json"
    export_trajectory(
        optimizer_result,
        optimizer_events,
        theoretical_holds,
        theoretical_events,
        output_path,
    )


if __name__ == "__main__":
    main()
