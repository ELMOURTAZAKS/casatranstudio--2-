"""
test_bridge_helpers.py
======================

Unit tests for the helper functions and command dispatcher in
``scripts/traci_mqtt_bridge.py``.

All tests run without a live SUMO installation: the ``traci`` module is
replaced by a MagicMock before any bridge code is imported.

Design note
-----------
``traci_mqtt_bridge.py`` imports its helper functions from ``run_live_sumo.py``
at module load time (via ``importlib``).  Those functions close over the
``traci`` name in the **run_live_sumo** module's global namespace, not in
the bridge module's namespace.  Consequently every test must patch
``bridge._runner_mod.traci`` (the reference held by run_live_sumo) to
intercept TraCI calls, in addition to ``bridge.traci`` for any bridge-local
code.

Test areas
----------
- ``dispatch_command()`` — critical command types
- ``apply_scenario_edge_speeds()`` — scenario/speed-scaling behaviour
- ``collect_frame_vehicles()`` — vehicle frame assembly
"""
from __future__ import annotations

import sys
import types
from unittest.mock import MagicMock, call, patch

import pytest

# ---------------------------------------------------------------------------
# Bootstrap: inject fake modules so the bridge can be imported without SUMO.
# This runs once at collection time before any test body executes.
# ---------------------------------------------------------------------------


def _make_traci_stub() -> MagicMock:
    mock = MagicMock(name="traci")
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
    mock.simulation.convertGeo.return_value = (-7.5898, 33.5731)
    mock.lane.getLength.return_value = 100.0
    mock.edge.setMaxSpeed.return_value = None
    mock.route.add.return_value = None
    return mock


if "traci" not in sys.modules:
    sys.modules["traci"] = _make_traci_stub()  # type: ignore[assignment]
if "sumolib" not in sys.modules:
    sys.modules["sumolib"] = MagicMock(name="sumolib")  # type: ignore[assignment]
if "paho" not in sys.modules:
    _paho_pkg = types.ModuleType("paho")
    _paho_mqtt = types.ModuleType("paho.mqtt")
    _paho_client = types.ModuleType("paho.mqtt.client")
    _paho_client.Client = MagicMock()  # type: ignore[attr-defined]
    sys.modules["paho"] = _paho_pkg
    sys.modules["paho.mqtt"] = _paho_mqtt
    sys.modules["paho.mqtt.client"] = _paho_client
if "websockets" not in sys.modules:
    sys.modules["websockets"] = MagicMock(name="websockets")  # type: ignore[assignment]

import scripts.traci_mqtt_bridge as bridge  # noqa: E402


# ---------------------------------------------------------------------------
# Per-test helpers
# ---------------------------------------------------------------------------


def _fresh_traci() -> MagicMock:
    """
    Create a fresh traci mock and wire it into *both* reference sites:

    1. ``bridge.traci``          — used by bridge-local code (dispatch_command)
    2. ``bridge._runner_mod.traci`` — used by the imported helpers from
                                      run_live_sumo (apply_scenario_edge_speeds,
                                      collect_frame_vehicles, try_apply_sumo_hold, …)
    """
    mock = _make_traci_stub()
    bridge.traci = mock  # type: ignore[assignment]
    if bridge._runner_mod is not None:
        bridge._runner_mod.traci = mock  # type: ignore[assignment]
    sys.modules["traci"] = mock  # type: ignore[assignment]
    return mock


def _reset_bridge_state() -> None:
    """Reset shared _bridge_state to known defaults before each test."""
    s = bridge._bridge_state
    s["manifest"] = {"routes": {}, "vehicles": []}
    s["net"] = None
    s["step"] = 0
    s["speed_multiplier"] = 2.0
    s["active_scenario"] = "NORMAL_FLOW"
    s["active_intensity"] = 1.0
    s["active_demand"] = "MORNING_PEAK"
    s["running"] = True
    s["known_routes_cache"] = {}
    s["active_holds"] = {}
    s["pending_holds"] = {}
    s["active_corridor_incidents"] = {}


# ---------------------------------------------------------------------------
# 1. dispatch_command() — traci:hold
# ---------------------------------------------------------------------------


class TestDispatchHold:
    """traci:hold must call traci.vehicle.setStop() with the correct bus ID."""

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()

    def test_hold_on_active_vehicle_calls_set_stop(self) -> None:
        """When the target bus is in the active ID list, setStop() is called."""
        bus_id = "L05-01"
        # Vehicle is on a normal (non-junction) edge with enough room to stop.
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.getRoadID.return_value = "edge_L05_S01"
        self.traci.vehicle.getLanePosition.return_value = 10.0
        self.traci.lane.getLength.return_value = 100.0  # plenty of room

        bridge.dispatch_command({"type": "traci:hold", "fleetCode": bus_id, "holdSec": 30.0})

        self.traci.vehicle.setStop.assert_called_once()
        # First positional arg must be the bus ID.
        assert self.traci.vehicle.setStop.call_args[0][0] == bus_id

    def test_hold_records_in_active_holds(self) -> None:
        """After dispatch, the bus ID must appear in _bridge_state['active_holds']."""
        bus_id = "L05-02"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.getRoadID.return_value = "edge_L05_S02"
        self.traci.vehicle.getLanePosition.return_value = 5.0
        self.traci.lane.getLength.return_value = 80.0

        bridge.dispatch_command({"type": "traci:hold", "fleetCode": bus_id, "holdSec": 20.0})

        assert bus_id in bridge._bridge_state["active_holds"]

    def test_hold_absent_vehicle_no_traci_calls(self) -> None:
        """When the bus is not in SUMO, no TraCI vehicle calls should be made."""
        self.traci.vehicle.getIDList.return_value = []

        bridge.dispatch_command({"type": "traci:hold", "fleetCode": "GHOST-99", "holdSec": 15.0})

        self.traci.vehicle.setStop.assert_not_called()
        self.traci.vehicle.setSpeed.assert_not_called()

    def test_hold_minimum_duration_clamped_to_5s(self) -> None:
        """Hold durations below 5 s should be clamped to 5 s (from try_apply_sumo_hold)."""
        bus_id = "L06-01"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        # Put vehicle on a junction edge so the hold falls back to setSpeed(0.0).
        self.traci.vehicle.getRoadID.return_value = ":junction_1"

        bridge.dispatch_command({"type": "traci:hold", "fleetCode": bus_id, "holdSec": 1.0})

        # The fallback path is setSpeed(0.0); active_holds should record step + 5.0 minimum.
        assert bus_id in bridge._bridge_state["active_holds"]
        expected_until = bridge._bridge_state["step"] + 5.0
        assert bridge._bridge_state["active_holds"][bus_id] == expected_until


# ---------------------------------------------------------------------------
# 2. dispatch_command() — traci:releaseHold
# ---------------------------------------------------------------------------


class TestDispatchReleaseHold:
    """traci:releaseHold must restore vehicle speed and clear hold state."""

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()

    def test_release_hold_calls_set_speed_negative_one(self) -> None:
        """release_sumo_hold() must call traci.vehicle.setSpeed(bus_id, -1.0)."""
        bus_id = "L05-03"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.isStopped.return_value = False
        # Pre-populate active_holds so there is something to release.
        bridge._bridge_state["active_holds"][bus_id] = 999.0

        bridge.dispatch_command({"type": "traci:releaseHold", "fleetCode": bus_id})

        self.traci.vehicle.setSpeed.assert_called_with(bus_id, -1.0)

    def test_release_hold_calls_resume_when_stopped(self) -> None:
        """If the vehicle is stopped, resume() must also be called."""
        bus_id = "L05-04"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.isStopped.return_value = True
        bridge._bridge_state["active_holds"][bus_id] = 999.0

        bridge.dispatch_command({"type": "traci:releaseHold", "fleetCode": bus_id})

        self.traci.vehicle.resume.assert_called_with(bus_id)

    def test_release_hold_clears_active_holds_entry(self) -> None:
        """After release, the bus must not remain in active_holds."""
        bus_id = "L05-05"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.isStopped.return_value = False
        bridge._bridge_state["active_holds"][bus_id] = 50.0

        bridge.dispatch_command({"type": "traci:releaseHold", "fleetCode": bus_id})

        assert bus_id not in bridge._bridge_state["active_holds"]

    def test_release_hold_absent_vehicle_no_error(self) -> None:
        """Releasing a hold for a bus not in SUMO must not raise."""
        self.traci.vehicle.getIDList.return_value = []
        bridge.dispatch_command({"type": "traci:releaseHold", "fleetCode": "GHOST-99"})
        # No exception → pass


# ---------------------------------------------------------------------------
# 3. dispatch_command() — traci:perturb
# ---------------------------------------------------------------------------


class TestDispatchPerturb:
    """
    traci:perturb delays a bus by applying a hold for the specified delaySec.
    Internally it calls try_apply_sumo_hold, which on a junction edge falls
    back to traci.vehicle.setSpeed(bus_id, 0.0).
    """

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()

    def test_perturb_records_hold_for_active_vehicle(self) -> None:
        """Perturbing an active vehicle should create an entry in active_holds."""
        bus_id = "L07-01"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        # Junction edge triggers the setSpeed(0.0) fallback path.
        self.traci.vehicle.getRoadID.return_value = ":junction_x"

        bridge.dispatch_command({"type": "traci:perturb", "fleetCode": bus_id, "delaySec": 60.0})

        assert bus_id in bridge._bridge_state["active_holds"]

    def test_perturb_uses_set_speed_zero_on_junction_edge(self) -> None:
        """When vehicle is on a junction edge, perturb should call setSpeed(0.0)."""
        bus_id = "L07-02"
        self.traci.vehicle.getIDList.return_value = [bus_id]
        self.traci.vehicle.getRoadID.return_value = ":junction_y"

        bridge.dispatch_command({"type": "traci:perturb", "fleetCode": bus_id, "delaySec": 45.0})

        self.traci.vehicle.setSpeed.assert_called_with(bus_id, 0.0)

    def test_perturb_absent_vehicle_no_traci_calls(self) -> None:
        """Perturbing a bus that is not in SUMO must not call any TraCI methods."""
        self.traci.vehicle.getIDList.return_value = []

        bridge.dispatch_command({"type": "traci:perturb", "fleetCode": "PHANTOM-01", "delaySec": 30.0})

        self.traci.vehicle.setSpeed.assert_not_called()
        self.traci.vehicle.setStop.assert_not_called()


# ---------------------------------------------------------------------------
# 4. dispatch_command() — traci:reset
# ---------------------------------------------------------------------------


class TestDispatchReset:
    """traci:reset removes all SUMO vehicles, resets the step, re-adds fleet."""

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()

    def test_reset_removes_all_active_vehicles(self) -> None:
        """Every vehicle currently in SUMO must be removed."""
        self.traci.vehicle.getIDList.side_effect = [
            ["BUS-01", "BUS-02"],  # first call (loop for removal)
            [],                     # second call inside ensure_all_vehicles_active
        ]

        bridge.dispatch_command({"type": "traci:reset"})

        remove_calls = [c[0][0] for c in self.traci.vehicle.remove.call_args_list]
        assert "BUS-01" in remove_calls
        assert "BUS-02" in remove_calls

    def test_reset_clears_active_holds_and_incidents(self) -> None:
        """active_holds, pending_holds, and active_corridor_incidents are all cleared."""
        s = bridge._bridge_state
        s["active_holds"]["BUS-01"] = 999.0
        s["pending_holds"]["BUS-01"] = 20.0
        s["active_corridor_incidents"]["INC-001"] = {"edgeIds": ["e1"], "speedScale": 0.3}
        self.traci.vehicle.getIDList.return_value = []

        bridge.dispatch_command({"type": "traci:reset"})

        assert s["active_holds"] == {}
        assert s["pending_holds"] == {}
        assert s["active_corridor_incidents"] == {}

    def test_reset_resets_step_counter_to_zero(self) -> None:
        """Step counter must be 0 after a reset."""
        bridge._bridge_state["step"] = 500
        self.traci.vehicle.getIDList.return_value = []

        bridge.dispatch_command({"type": "traci:reset"})

        assert bridge._bridge_state["step"] == 0

    def test_reset_re_adds_fleet_vehicles(self) -> None:
        """After removing all vehicles, ensure_all_vehicles_active should re-add fleet."""
        s = bridge._bridge_state
        s["manifest"] = {
            "routes": {
                "R_L05": {"edges": ["e1", "e2", "e3"], "baseSpeedMps": 8.5},
            },
            "vehicles": [
                {
                    "busId": "L05-01",
                    "fleetCode": "L05-01",
                    "routeId": "R_L05",
                    "initialEdgeId": "e1",
                },
            ],
        }
        # First call: vehicles to remove.  Second call: empty active set so
        # ensure_all_vehicles_active adds the fleet vehicle.
        self.traci.vehicle.getIDList.side_effect = [
            ["L05-01"],  # inside the reset removal loop
            [],           # inside ensure_all_vehicles_active (not in active set → add)
        ]

        bridge.dispatch_command({"type": "traci:reset"})

        # traci.vehicle.add should have been called for the fleet vehicle.
        self.traci.vehicle.add.assert_called()
        assert self.traci.vehicle.add.call_args[0][0] == "L05-01"


# ---------------------------------------------------------------------------
# 5. apply_scenario_edge_speeds()
# ---------------------------------------------------------------------------


class TestApplyScenarioEdgeSpeeds:
    """
    Speed scaling must respect scenario semantics and always stay within
    [1.2, 18.0] m/s.
    """

    BASE_MPS = 8.5  # typical bus base speed

    def _make_manifest(
        self,
        edges: list[str],
        downtown_edges: list[str] | None = None,
        incident_edges: list[str] | None = None,
        base_mps: float | None = None,
    ) -> dict:
        return {
            "routes": {
                "R_L05": {
                    "edges": edges,
                    "downtownEdges": downtown_edges or [],
                    "incidentEdges": incident_edges or [],
                    "baseSpeedMps": base_mps or self.BASE_MPS,
                }
            }
        }

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()
        self.set_max_speed_calls: list[tuple[str, float]] = []

        # Capture setMaxSpeed arguments for inspection.
        def _capture(eid: str, spd: float) -> None:
            self.set_max_speed_calls.append((eid, spd))

        self.traci.edge.setMaxSpeed.side_effect = _capture

    def _get_speed(self, edge_id: str) -> float:
        for eid, spd in self.set_max_speed_calls:
            if eid == edge_id:
                return spd
        raise KeyError(f"setMaxSpeed not called for edge '{edge_id}'")

    # --- NORMAL_FLOW ---

    def test_normal_flow_speed_close_to_base(self) -> None:
        """NORMAL_FLOW, intensity 1.0, MORNING_PEAK → scale ≈ 0.9 × base."""
        manifest = self._make_manifest(["e1"])
        bridge.apply_scenario_edge_speeds(manifest, "NORMAL_FLOW", 1.0, "MORNING_PEAK")
        speed = self._get_speed("e1")
        # scale = 0.90 / 1.0 = 0.90; 8.5 × 0.90 = 7.65 m/s
        assert abs(speed - self.BASE_MPS * 0.90) < 0.01

    def test_normal_flow_off_peak(self) -> None:
        """OFF_PEAK demand regime gives a slightly higher speed than MORNING_PEAK."""
        manifest = self._make_manifest(["e1"])
        bridge.apply_scenario_edge_speeds(manifest, "NORMAL_FLOW", 1.0, "OFF_PEAK")
        speed = self._get_speed("e1")
        # scale = 1.04 / 1.0 = 1.04; 8.5 × 1.04 = 8.84 m/s
        assert abs(speed - self.BASE_MPS * 1.04) < 0.01

    # --- DOWNTOWN_GRIDLOCK ---

    def test_downtown_gridlock_downtown_edge_slower(self) -> None:
        """Downtown edges in DOWNTOWN_GRIDLOCK should be ~0.42 × MORNING_PEAK scale."""
        manifest = self._make_manifest(
            ["downtown_e", "normal_e"], downtown_edges=["downtown_e"]
        )
        bridge.apply_scenario_edge_speeds(manifest, "DOWNTOWN_GRIDLOCK", 1.0, "MORNING_PEAK")
        downtown_speed = self._get_speed("downtown_e")
        normal_speed = self._get_speed("normal_e")
        # downtown: 0.90 × 0.42 × 8.5 ≈ 3.213; normal: 0.90 × 0.88 × 8.5 ≈ 6.732
        assert downtown_speed < normal_speed
        assert abs(downtown_speed - self.BASE_MPS * 0.90 * 0.42) < 0.01

    def test_downtown_gridlock_non_downtown_edge(self) -> None:
        """Non-downtown edges use the 0.88 factor in DOWNTOWN_GRIDLOCK."""
        manifest = self._make_manifest(["e_outer"], downtown_edges=[])
        bridge.apply_scenario_edge_speeds(manifest, "DOWNTOWN_GRIDLOCK", 1.0, "MORNING_PEAK")
        speed = self._get_speed("e_outer")
        assert abs(speed - self.BASE_MPS * 0.90 * 0.88) < 0.01

    # --- RAIN_SLOWDOWN ---

    def test_rain_slowdown_all_edges_72_percent(self) -> None:
        """RAIN_SLOWDOWN applies a uniform 0.72 multiplier to all edges."""
        manifest = self._make_manifest(["r1", "r2", "r3"])
        bridge.apply_scenario_edge_speeds(manifest, "RAIN_SLOWDOWN", 1.0, "MORNING_PEAK")
        for eid in ["r1", "r2", "r3"]:
            speed = self._get_speed(eid)
            expected = self.BASE_MPS * 0.90 * 0.72  # ≈ 5.508
            assert abs(speed - expected) < 0.01, f"edge {eid}: got {speed}, expected {expected}"

    def test_rain_slowdown_does_not_distinguish_downtown(self) -> None:
        """In RAIN_SLOWDOWN, downtown and peripheral edges get the same multiplier."""
        manifest = self._make_manifest(
            ["downtown_e", "outer_e"], downtown_edges=["downtown_e"]
        )
        bridge.apply_scenario_edge_speeds(manifest, "RAIN_SLOWDOWN", 1.0, "MORNING_PEAK")
        assert abs(self._get_speed("downtown_e") - self._get_speed("outer_e")) < 0.001

    # --- Clamping ---

    def test_extreme_low_base_speed_clamped_to_1_2(self) -> None:
        """Very slow base speeds must be clamped to the minimum of 1.2 m/s."""
        manifest = self._make_manifest(["slow_e"], base_mps=0.1)
        bridge.apply_scenario_edge_speeds(manifest, "NORMAL_FLOW", 1.0, "MORNING_PEAK")
        speed = self._get_speed("slow_e")
        assert speed >= 1.2

    def test_extreme_high_base_speed_clamped_to_18_0(self) -> None:
        """Very fast base speeds must be clamped to the maximum of 18.0 m/s."""
        manifest = self._make_manifest(["fast_e"], base_mps=100.0)
        bridge.apply_scenario_edge_speeds(manifest, "NORMAL_FLOW", 0.65, "OFF_PEAK")
        speed = self._get_speed("fast_e")
        assert speed <= 18.0

    def test_empty_manifest_no_set_max_speed_calls(self) -> None:
        """An empty routes dict must result in no setMaxSpeed calls."""
        bridge.apply_scenario_edge_speeds({"routes": {}}, "NORMAL_FLOW", 1.0)
        assert self.set_max_speed_calls == []


# ---------------------------------------------------------------------------
# 6. collect_frame_vehicles()
# ---------------------------------------------------------------------------


class TestCollectFrameVehicles:
    """collect_frame_vehicles() must produce exactly one entry per vehicle ID."""

    def setup_method(self) -> None:
        _reset_bridge_state()
        self.traci = _fresh_traci()

    def _make_vehicle_traci(self, vehicle_ids: list[str]) -> None:
        """Configure the traci mock to return ``vehicle_ids`` and sensible per-vehicle data."""
        self.traci.vehicle.getIDList.return_value = vehicle_ids

        def _get_position(vid: str) -> tuple[float, float]:
            idx = vehicle_ids.index(vid)
            return (100.0 + idx * 10, 200.0 + idx * 10)

        def _get_road_id(vid: str) -> str:
            idx = vehicle_ids.index(vid)
            return f"edge_{idx:03d}"

        self.traci.vehicle.getPosition.side_effect = _get_position
        self.traci.vehicle.getRoadID.side_effect = _get_road_id
        self.traci.vehicle.getSpeed.return_value = 8.5
        self.traci.vehicle.getAngle.return_value = 90.0
        self.traci.vehicle.getDistance.return_value = 1500.0
        self.traci.vehicle.getLaneIndex.return_value = 0
        self.traci.vehicle.isStopped.return_value = False
        self.traci.simulation.convertGeo.return_value = (-7.5898, 33.5731)

    def test_three_vehicles_produces_three_entries(self) -> None:
        """Frame must have exactly 3 entries when SUMO reports 3 vehicles."""
        ids = ["L05-01", "L06-01", "L07-01"]
        self._make_vehicle_traci(ids)

        result = bridge.collect_frame_vehicles({}, None, {})

        assert len(result) == 3

    def test_zero_vehicles_produces_empty_list(self) -> None:
        """Empty simulation should yield an empty list."""
        self.traci.vehicle.getIDList.return_value = []

        result = bridge.collect_frame_vehicles({}, None, {})

        assert result == []

    def test_each_entry_has_required_fields(self) -> None:
        """Every vehicle entry must carry id, lat, lng, speedKmh, and roadId."""
        required_fields = {"id", "lat", "lng", "speedKmh", "roadId"}
        ids = ["BUS-A", "BUS-B", "BUS-C"]
        self._make_vehicle_traci(ids)

        result = bridge.collect_frame_vehicles({}, None, {})

        for entry in result:
            missing = required_fields - entry.keys()
            assert not missing, f"Entry for {entry.get('id')} missing fields: {missing}"

    def test_vehicle_ids_are_preserved_exactly(self) -> None:
        """The 'id' field in each entry must exactly match the input vehicle ID."""
        ids = ["L05-01", "L06-99", "L09-04"]
        self._make_vehicle_traci(ids)

        result = bridge.collect_frame_vehicles({}, None, {})
        result_ids = {entry["id"] for entry in result}

        assert result_ids == set(ids)

    def test_known_routes_cache_populates_route_id(self) -> None:
        """When a cache entry exists, routeId in the frame should match."""
        ids = ["L05-01"]
        self._make_vehicle_traci(ids)
        cache = {"L05-01": ("R_L05", ["edge_000", "edge_001"])}

        result = bridge.collect_frame_vehicles(cache, None, {})

        assert result[0]["routeId"] == "R_L05"

    def test_stopped_flag_set_via_active_holds(self) -> None:
        """A vehicle in active_holds with speed < 1.2 km/h should have isStopped=True."""
        ids = ["L05-01"]
        self._make_vehicle_traci(ids)
        self.traci.vehicle.getSpeed.return_value = 0.0  # 0 m/s → 0 km/h
        self.traci.vehicle.isStopped.return_value = False  # not TraCI-stopped, but held

        result = bridge.collect_frame_vehicles({}, None, {"L05-01": 999.0})

        assert result[0]["isStopped"] is True

    def test_speed_converted_to_kmh(self) -> None:
        """TraCI returns m/s; the frame entry must have speed in km/h (× 3.6)."""
        ids = ["L05-01"]
        self._make_vehicle_traci(ids)
        self.traci.vehicle.getSpeed.return_value = 10.0  # 10 m/s = 36 km/h

        result = bridge.collect_frame_vehicles({}, None, {})

        assert abs(result[0]["speedKmh"] - 36.0) < 0.01

    def test_direction_outbound_for_non_junction_non_rev_edge(self) -> None:
        """Non-REV, non-junction edges should produce direction='OUTBOUND'."""
        ids = ["L05-01"]
        self._make_vehicle_traci(ids)
        self.traci.vehicle.getRoadID.side_effect = None  # override side_effect
        self.traci.vehicle.getRoadID.return_value = "edge_L05_forward"

        result = bridge.collect_frame_vehicles({}, None, {})

        assert result[0]["direction"] == "OUTBOUND"

    def test_direction_inbound_for_rev_edge(self) -> None:
        """Edges ending in '_REV' should produce direction='INBOUND'."""
        ids = ["L05-01"]
        self._make_vehicle_traci(ids)
        self.traci.vehicle.getRoadID.side_effect = None  # override side_effect
        self.traci.vehicle.getRoadID.return_value = "edge_L05_REV"

        result = bridge.collect_frame_vehicles({}, None, {})

        assert result[0]["direction"] == "INBOUND"

    def test_geo_fallback_uses_net_when_convert_geo_fails(self) -> None:
        """If convertGeo raises, the net object's convertXY2LonLat is used instead."""
        ids = ["BUS-X"]
        self._make_vehicle_traci(ids)
        self.traci.vehicle.getPosition.side_effect = None
        self.traci.vehicle.getPosition.return_value = (500.0, 600.0)
        self.traci.simulation.convertGeo.side_effect = Exception("no proj")

        net_mock = MagicMock()
        net_mock.convertXY2LonLat.return_value = (-7.6, 33.6)

        result = bridge.collect_frame_vehicles({}, net_mock, {})

        net_mock.convertXY2LonLat.assert_called_once_with(500.0, 600.0)
        assert abs(result[0]["lat"] - 33.6) < 1e-5
        assert abs(result[0]["lng"] - (-7.6)) < 1e-5
