"""
conftest.py — pytest fixtures for bridge helper tests.

The traci module requires a live SUMO process and cannot be installed in a
standard test environment.  This file injects a fake ``traci`` module into
sys.modules before any test code imports traci_mqtt_bridge, so that every
test runs without SUMO installed.

Patching strategy
-----------------
``traci_mqtt_bridge.py`` imports its helper functions (apply_scenario_edge_speeds,
collect_frame_vehicles, try_apply_sumo_hold, …) from ``run_live_sumo.py`` via
importlib at module load time.  Those functions close over the ``traci`` name in
the **run_live_sumo** module's global namespace.  To intercept TraCI calls in
tests, the mock must be written to *two* reference sites:

1. ``bridge.traci``               — used by bridge-local code (dispatch_command)
2. ``bridge._runner_mod.traci``   — used by helpers imported from run_live_sumo

The ``traci_mock`` fixture handles both sites.
"""
from __future__ import annotations

import sys
import types
from unittest.mock import MagicMock

import pytest


def _make_traci_mock() -> MagicMock:
    """Return a MagicMock that mimics the traci namespace."""
    mock = MagicMock(name="traci")

    # --- vehicle sub-module ---
    mock.vehicle.getIDList.return_value = []
    mock.vehicle.getPosition.return_value = (0.0, 0.0)
    mock.vehicle.getSpeed.return_value = 0.0
    mock.vehicle.getAngle.return_value = 0.0
    mock.vehicle.getDistance.return_value = 0.0
    mock.vehicle.getRoadID.return_value = "edge_001"
    mock.vehicle.getLaneIndex.return_value = 0
    mock.vehicle.isStopped.return_value = False
    mock.vehicle.getRoute.return_value = []
    mock.vehicle.getRouteIndex.return_value = 0
    mock.vehicle.getLanePosition.return_value = 5.0

    # --- simulation sub-module ---
    # convertGeo returns (lng, lat)
    mock.simulation.convertGeo.return_value = (-7.5898, 33.5731)

    # --- lane sub-module ---
    mock.lane.getLength.return_value = 100.0

    # --- edge sub-module ---
    mock.edge.setMaxSpeed.return_value = None

    # --- route sub-module ---
    mock.route.add.return_value = None

    return mock


@pytest.fixture(autouse=False)
def traci_mock():
    """
    Fixture that injects a fresh fake ``traci`` module for a single test.

    Patches both reference sites so TraCI calls in helpers imported from
    ``run_live_sumo`` are intercepted along with calls in bridge-local code::

        def test_something(traci_mock):
            traci_mock.vehicle.getIDList.return_value = ["BUS-01"]
            ...

    The fixture is *not* autouse so only tests that explicitly request it (or
    tests in test_bridge_helpers.py that call ``_fresh_traci()`` manually) are
    affected.  This avoids ordering issues when the traci stub is already set up
    at module import time.
    """
    import scripts.traci_mqtt_bridge as bridge  # noqa: PLC0415

    mock = _make_traci_mock()

    # Save originals
    old_sys = sys.modules.get("traci")
    old_bridge = bridge.traci
    old_runner = getattr(bridge._runner_mod, "traci", None) if bridge._runner_mod else None

    # Inject into all reference sites
    sys.modules["traci"] = mock  # type: ignore[assignment]
    bridge.traci = mock  # type: ignore[assignment]
    if bridge._runner_mod is not None:
        bridge._runner_mod.traci = mock  # type: ignore[assignment]

    yield mock

    # Restore after the test
    if old_sys is not None:
        sys.modules["traci"] = old_sys  # type: ignore[assignment]
    else:
        sys.modules.pop("traci", None)

    bridge.traci = old_bridge  # type: ignore[assignment]
    if bridge._runner_mod is not None and old_runner is not None:
        bridge._runner_mod.traci = old_runner  # type: ignore[assignment]
