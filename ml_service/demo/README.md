# Casatran Headway Recovery Demo

End-to-end PFA presentation script demonstrating CP-SAT hold optimization on a
three-bus bunched convoy.

## What it shows

| Step | Detail |
|------|--------|
| **Bunched state** | Three buses arrive at stop S01 within 90 s of each other — far below the 300 s target headway |
| **CP-SAT holds** | `solve_holding_optimization` from `optimizer.py` is called; the corridor leader gets hold = 0 (Property 5 / Requirement 6.2); followers receive staggered positive holds |
| **simpy replay** | The convoy progresses through all 10 stops of a `networkx`-modelled directed graph, with holds applied at S01 |
| **Two scenarios** | **Scenario A** shows the optimizer's output (OR-Tools CP-SAT if available, heuristic fallback otherwise); **Scenario B** shows the analytically ideal full-recovery holds for comparison |
| **Corridor KPIs** | Side-by-side table: avg headway at terminal, headway CV %, total hold, recovery verdict — matching Requirement 7.1 (live plan-progress visibility) |
| **JSON export** | Full trajectory written to `ml_service/demo/trajectory_output.json` |

## How to run

```bash
cd ml_service
python demo/headway_recovery_demo.py
```

No running services are required — the script uses only the pure Python modules
already in the `ml_service/` package (`optimizer.py`) and the pinned libraries
(`simpy`, `networkx`, `pandas`, `ortools`).

## Expected output (excerpt)

```
============================================================
     Casatran Headway Recovery Demo
============================================================
Corridor : L42 OUTBOUND, 10 stops
Target headway: 300s | Dwell: 30s | Min headway: 60s

── Scenario A — Optimizer holds ────────────────────────────
Solver  : OR_TOOLS_CP_SAT   (HEURISTIC_FALLBACK when ortools unavailable)
Initial : 3 buses bunched (avg headway 45s, target 300s)
Holds   : Bus-1: 0s, Bus-2: 270s, Bus-3: 540s
...
Recovery achieved          : Yes ✓

── Scenario B — Theoretical full-recovery holds ────────────
...
Final headways at terminal : Bus-1→Bus-2: 300s ✓, Bus-2→Bus-3: 300s ✓
Recovery achieved          : Yes ✓

Corridor KPIs (Requirement 7.1 — plan-progress visibility):
  Metric                               Optimizer   Theoretical
  Avg headway at terminal (s)              300.0         300.0
  ...
```

> **Note on OR-Tools:** When `ortools` is not installed in the environment,
> the optimizer falls back to a conservative heuristic that applies ~45% of the
> required correction per hold stop (gradual recovery over multiple stops).
> Scenario B always shows the analytically ideal holds regardless of solver availability.

## Dependencies

All dependencies are pinned in `ml_service/requirements.txt`:

- `simpy>=4.1.1` — discrete-event simulation of the convoy progression
- `networkx>=3.3` — directed stop-adjacency graph with travel-time edge weights
- `pandas>=2.1.0` — stop-progression summary table and KPI computation
- `ortools>=9.8.0` — CP-SAT solver (falls back to staggered heuristic if unavailable)
