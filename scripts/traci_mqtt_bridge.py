#!/usr/bin/env python3
"""
Casabus Transit Studio — Standalone Python MQTT / WebSocket to SUMO TraCI Bridge

Connects to a live Eclipse SUMO process via TraCI and either:
  - MQTT mode (default):  subscribes to commands from the Spring Boot Orchestrator on
      transit/commands/control and publishes traci:frame telemetry to
      transit/telemetry/snapshot.
  - WebSocket mode (--mode ws):  connects to the Simulator Worker /ws/traci endpoint
      and exchanges traci:frame / command packets directly (same protocol as the
      generated traci_bridge.py inside the SUMO export ZIP).

Prerequisites
-------------
  SUMO 1.19+ installed (provides the `traci` and `sumolib` Python packages).
  pip install -r scripts/requirements.txt

Usage
-----
  # MQTT mode (default)
  python3 scripts/traci_mqtt_bridge.py \\
      --cfg  casabus_traci.sumocfg \\
      --net  casabus.net.xml \\
      --fleet casabus_fleet.json \\
      --mqtt-host 127.0.0.1 --mqtt-port 1883

  # WebSocket mode
  python3 scripts/traci_mqtt_bridge.py \\
      --mode ws \\
      --ws   ws://localhost:3001/ws/traci \\
      --cfg  casabus_traci.sumocfg \\
      --net  casabus.net.xml \\
      --fleet casabus_fleet.json

  # Launch sumo-gui instead of headless sumo (either mode)
  python3 scripts/traci_mqtt_bridge.py --gui ...
"""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import json
import os
import sys
import time
from typing import Any

# ---------------------------------------------------------------------------
# SUMO / TraCI imports
# ---------------------------------------------------------------------------

SUMO_TOOLS = os.environ.get("SUMO_TOOLS", "/usr/share/sumo/tools")
if SUMO_TOOLS not in sys.path and os.path.isdir(SUMO_TOOLS):
    sys.path.insert(0, SUMO_TOOLS)

try:
    import traci  # type: ignore
except ImportError:
    print(
        "[ERROR] traci not found. Install SUMO 1.19+ and ensure $SUMO_HOME/tools is on PYTHONPATH.",
        file=sys.stderr,
    )
    traci = None  # type: ignore

try:
    import sumolib  # type: ignore
except ImportError:
    print("[WARN] sumolib not found — coordinate conversion will be skipped.", file=sys.stderr)
    sumolib = None  # type: ignore

# ---------------------------------------------------------------------------
# Optional MQTT import
# ---------------------------------------------------------------------------

try:
    import paho.mqtt.client as mqtt  # type: ignore
except ImportError:
    print(
        "[WARN] paho-mqtt not installed. Run: pip install paho-mqtt>=1.6",
        file=sys.stderr,
    )
    mqtt = None  # type: ignore

# ---------------------------------------------------------------------------
# Optional websockets import (ws mode only)
# ---------------------------------------------------------------------------

try:
    import websockets  # type: ignore
except ImportError:
    websockets = None  # type: ignore

# ---------------------------------------------------------------------------
# Import helpers from run_live_sumo.py
#
# The production helpers (apply_scenario_edge_speeds, ensure_all_vehicles_active,
# add_or_reassign_vehicle, remove_vehicle_from_sumo, try_apply_sumo_hold,
# release_sumo_hold, maintain_active_holds_and_pending, collect_frame_vehicles,
# compute_loop_pacing) live in run_live_sumo.py in the same scripts/ directory.
# We import them as a module so there is no code duplication.
# ---------------------------------------------------------------------------

_BRIDGE_DIR = os.path.dirname(os.path.abspath(__file__))
_RUNNER_PATH = os.path.join(_BRIDGE_DIR, "run_live_sumo.py")

_runner_mod = None
if os.path.isfile(_RUNNER_PATH):
    try:
        _spec = importlib.util.spec_from_file_location("run_live_sumo", _RUNNER_PATH)
        _runner_mod = importlib.util.module_from_spec(_spec)  # type: ignore[arg-type]
        _spec.loader.exec_module(_runner_mod)  # type: ignore[union-attr]
    except Exception as _import_err:
        print(f"[WARN] Could not import run_live_sumo.py: {_import_err}", file=sys.stderr)
        _runner_mod = None

if _runner_mod is not None:
    apply_scenario_edge_speeds = _runner_mod.apply_scenario_edge_speeds
    ensure_all_vehicles_active = _runner_mod.ensure_all_vehicles_active
    add_or_reassign_vehicle = _runner_mod.add_or_reassign_vehicle
    remove_vehicle_from_sumo = _runner_mod.remove_vehicle_from_sumo
    try_apply_sumo_hold = _runner_mod.try_apply_sumo_hold
    release_sumo_hold = _runner_mod.release_sumo_hold
    maintain_active_holds_and_pending = _runner_mod.maintain_active_holds_and_pending
    collect_frame_vehicles = _runner_mod.collect_frame_vehicles
    compute_loop_pacing = _runner_mod.compute_loop_pacing
else:
    # ---------------------------------------------------------------------------
    # Inline fallback implementations (identical logic, no external dependency)
    # Used when run_live_sumo.py is not available on the Python path.
    # ---------------------------------------------------------------------------

    _DEMAND_SPEED_DRAG: dict[str, float] = {
        "OFF_PEAK": 1.04,
        "MIDDAY": 1.00,
        "MORNING_PEAK": 0.90,
        "EVENING_SURGE": 0.84,
    }

    def apply_scenario_edge_speeds(
        manifest: dict,
        scenario: str,
        intensity: float,
        demand: str = "MORNING_PEAK",
        corridor_incidents: dict | None = None,
    ) -> None:
        routes = manifest.get("routes", {})
        demand_scale = _DEMAND_SPEED_DRAG.get(demand, 1.0)
        clamped_intensity = max(0.65, min(1.8, float(intensity)))
        edge_incident_scales: dict[str, float] = {}
        if corridor_incidents:
            for inc in corridor_incidents.values():
                inc_scale = max(0.15, min(1.0, float(inc.get("speedScale", 0.35))))
                for eid in inc.get("edgeIds", []):
                    edge_incident_scales[eid] = min(
                        edge_incident_scales.get(eid, 1.0), inc_scale
                    )

        for r in routes.values():
            base_mps = float(r.get("baseSpeedMps", 8.5))
            downtown_set = set(r.get("downtownEdges", []))
            incident_set = set(r.get("incidentEdges", []))
            for eid in r.get("edges", []):
                scale = demand_scale / clamped_intensity
                if scenario == "DOWNTOWN_GRIDLOCK":
                    scale *= 0.42 if eid in downtown_set else 0.88
                elif scenario == "RAIN_SLOWDOWN":
                    scale *= 0.72
                elif scenario == "CORRIDOR_INCIDENT":
                    scale *= 0.28 if eid in incident_set else 0.95
                elif scenario == "HUB_EVENT_SURGE":
                    scale *= 0.68 if eid in downtown_set else 0.94
                if eid in edge_incident_scales:
                    scale *= edge_incident_scales[eid]
                target_speed = max(1.2, min(18.0, base_mps * scale))
                try:
                    traci.edge.setMaxSpeed(eid, target_speed)
                except Exception:
                    pass

    def add_or_reassign_vehicle(
        manifest: dict,
        fleet_code: str,
        bus_id: str,
        route_id: str,
        step: int,
        known_routes_cache: dict,
        initial_edge_id: str | None = None,
    ) -> None:
        routes = manifest.get("routes", {})
        r_info = routes.get(route_id)
        if not r_info:
            return
        edge_list = r_info.get("edges", [])
        if not edge_list:
            return

        vehicles = manifest.setdefault("vehicles", [])
        existing = next((v for v in vehicles if v.get("fleetCode") == fleet_code), None)
        start_edge = initial_edge_id if (initial_edge_id in edge_list) else edge_list[0]
        if existing:
            existing["routeId"] = route_id
            existing["busId"] = bus_id
            existing["initialEdgeId"] = start_edge
        else:
            vehicles.append(
                {
                    "busId": bus_id,
                    "fleetCode": fleet_code,
                    "routeId": route_id,
                    "initialEdgeId": start_edge,
                }
            )

        if fleet_code in traci.vehicle.getIDList():
            try:
                traci.vehicle.remove(fleet_code)
            except Exception:
                pass

        idx = edge_list.index(start_edge) if start_edge in edge_list else 0
        rotated_edges = edge_list[idx:] + edge_list[:idx]
        custom_route_id = f"RT_{fleet_code}_{step}_{int(time.time() * 1000) % 10000}"
        try:
            traci.route.add(custom_route_id, rotated_edges)
            known_routes_cache[fleet_code] = (route_id, rotated_edges)
            traci.vehicle.add(
                fleet_code,
                custom_route_id,
                typeID="casabus_std",
                depart="now",
                departPos="free",
            )
        except Exception:
            pass

    def remove_vehicle_from_sumo(
        manifest: dict,
        fleet_code: str,
        known_routes_cache: dict,
        active_holds: dict,
        pending_holds: dict,
    ) -> None:
        manifest["vehicles"] = [
            v for v in manifest.get("vehicles", []) if v.get("fleetCode") != fleet_code
        ]
        known_routes_cache.pop(fleet_code, None)
        active_holds.pop(fleet_code, None)
        pending_holds.pop(fleet_code, None)
        if fleet_code in traci.vehicle.getIDList():
            try:
                traci.vehicle.remove(fleet_code)
            except Exception:
                pass

    def ensure_all_vehicles_active(
        manifest: dict, step: int, known_routes_cache: dict
    ) -> None:
        routes = manifest.get("routes", {})
        active = set(traci.vehicle.getIDList())
        for veh in manifest.get("vehicles", []):
            vid = veh["fleetCode"]
            r_info = routes.get(veh["routeId"])
            if not r_info:
                continue
            edge_list = r_info.get("edges", [])
            if not edge_list:
                continue

            if vid not in active:
                target_edge = veh.get("initialEdgeId", edge_list[0])
                idx = (
                    edge_list.index(target_edge)
                    if (step <= 2 and target_edge in edge_list)
                    else 0
                )
                rotated_edges = edge_list[idx:] + edge_list[:idx]
                custom_route_id = f"RT_{vid}_{step}"
                try:
                    traci.route.add(custom_route_id, rotated_edges)
                    known_routes_cache[vid] = (veh["routeId"], rotated_edges)
                    traci.vehicle.add(
                        vid,
                        custom_route_id,
                        typeID="casabus_std",
                        depart="now",
                        departPos="free",
                    )
                except Exception:
                    pass
            else:
                try:
                    road_id = traci.vehicle.getRoadID(vid)
                    cur_edges = known_routes_cache.get(vid, (veh["routeId"], edge_list))[1]
                    if cur_edges and road_id == cur_edges[-1]:
                        lane_pos = traci.vehicle.getLanePosition(vid)
                        lane_len = traci.lane.getLength(f"{road_id}_0")
                        if lane_pos >= max(8.0, lane_len - 25.0):
                            idx = edge_list.index(road_id) if road_id in edge_list else 0
                            next_loop = edge_list[idx:] + edge_list[:idx] + [edge_list[idx]]
                            traci.vehicle.setRoute(vid, next_loop)
                            known_routes_cache[vid] = (veh["routeId"], next_loop)
                except Exception:
                    pass

    def try_apply_sumo_hold(
        bus_id: str,
        hold_sec: float,
        active_holds: dict,
        pending_holds: dict,
        current_step: int,
    ) -> None:
        active_ids = set(traci.vehicle.getIDList())
        if bus_id not in active_ids:
            return
        hold_sec = max(5.0, float(hold_sec))
        road = traci.vehicle.getRoadID(bus_id)
        if road and not road.startswith(":"):
            try:
                pos = traci.vehicle.getLanePosition(bus_id)
                lane_len = traci.lane.getLength(f"{road}_0")
                if lane_len - pos >= 11.0:
                    stop_pos = min(lane_len - 1.5, pos + 10.0)
                    traci.vehicle.setStop(
                        bus_id, road, pos=stop_pos, laneIndex=0, duration=hold_sec
                    )
                    active_holds[bus_id] = current_step + hold_sec
                    return
                v_route = traci.vehicle.getRoute(bus_id)
                r_idx = traci.vehicle.getRouteIndex(bus_id)
                if v_route and 0 <= r_idx + 1 < len(v_route):
                    next_edge = v_route[r_idx + 1]
                    next_len = traci.lane.getLength(f"{next_edge}_0")
                    next_stop_pos = min(max(4.0, next_len - 2.0), 18.0)
                    traci.vehicle.setStop(
                        bus_id,
                        next_edge,
                        pos=next_stop_pos,
                        laneIndex=0,
                        duration=hold_sec,
                    )
                    active_holds[bus_id] = current_step + hold_sec
                    return
            except Exception:
                pass

        try:
            traci.vehicle.setSpeed(bus_id, 0.0)
            active_holds[bus_id] = current_step + hold_sec
            pending_holds[bus_id] = hold_sec
        except Exception:
            pass

    def release_sumo_hold(
        bus_id: str, active_holds: dict, pending_holds: dict
    ) -> None:
        active_holds.pop(bus_id, None)
        pending_holds.pop(bus_id, None)
        if bus_id not in traci.vehicle.getIDList():
            return
        try:
            traci.vehicle.setSpeed(bus_id, -1.0)
        except Exception:
            pass
        try:
            if traci.vehicle.isStopped(bus_id):
                traci.vehicle.resume(bus_id)
        except Exception:
            pass

    def maintain_active_holds_and_pending(
        active_holds: dict, pending_holds: dict, current_step: int
    ) -> None:
        active_ids = set(traci.vehicle.getIDList())
        for bus_id in list(pending_holds.keys()):
            if bus_id not in active_ids:
                pending_holds.pop(bus_id, None)
                continue
            road = traci.vehicle.getRoadID(bus_id)
            if road and not road.startswith(":"):
                rem = max(5.0, active_holds.get(bus_id, current_step + 10) - current_step)
                pending_holds.pop(bus_id, None)
                try:
                    traci.vehicle.setSpeed(bus_id, -1.0)
                    pos = traci.vehicle.getLanePosition(bus_id)
                    lane_len = traci.lane.getLength(f"{road}_0")
                    if lane_len - pos >= 8.0:
                        traci.vehicle.setStop(
                            bus_id,
                            road,
                            pos=min(lane_len - 1.5, pos + 7.0),
                            laneIndex=0,
                            duration=rem,
                        )
                except Exception:
                    pass

        for bus_id, until_step in list(active_holds.items()):
            if current_step >= until_step or bus_id not in active_ids:
                active_holds.pop(bus_id, None)
                if bus_id in active_ids:
                    try:
                        traci.vehicle.setSpeed(bus_id, -1.0)
                    except Exception:
                        pass

    def collect_frame_vehicles(
        known_routes_cache: dict, net: Any, active_holds: dict
    ) -> list[dict]:
        vehicles: list[dict] = []
        for vid in traci.vehicle.getIDList():
            x, y = traci.vehicle.getPosition(vid)
            try:
                lng, lat = traci.simulation.convertGeo(x, y)
            except Exception:
                if net is not None:
                    lng, lat = net.convertXY2LonLat(x, y)
                else:
                    lng, lat = x, y
            speed_kmh = traci.vehicle.getSpeed(vid) * 3.6
            bearing = traci.vehicle.getAngle(vid)
            dist = traci.vehicle.getDistance(vid)
            road_id = traci.vehicle.getRoadID(vid)
            lane_idx = traci.vehicle.getLaneIndex(vid)
            mapped_route_id = known_routes_cache.get(vid, ("", []))[0]
            is_stopped = traci.vehicle.isStopped(vid) or (
                vid in active_holds and speed_kmh < 1.2
            )
            direction: str | None = (
                "INBOUND"
                if road_id.endswith("_REV")
                else ("OUTBOUND" if road_id and not road_id.startswith(":") else None)
            )
            vehicles.append(
                {
                    "id": vid,
                    "routeId": mapped_route_id,
                    "direction": direction,
                    "lat": round(lat, 6),
                    "lng": round(lng, 6),
                    "speedKmh": round(speed_kmh, 1),
                    "bearing": round(bearing, 1),
                    "distanceMeters": round(dist, 1),
                    "roadId": road_id,
                    "laneIndex": int(lane_idx),
                    "isStopped": bool(is_stopped),
                }
            )
        return vehicles

    def compute_loop_pacing(speed_multiplier: float) -> tuple[int, float]:
        if speed_multiplier >= 18.0:
            return 8, 0.14
        if speed_multiplier >= 9.0:
            return 4, 0.16
        if speed_multiplier >= 4.5:
            return 2, 0.18
        if speed_multiplier >= 1.8:
            return 1, 0.22
        return 1, 0.45


# ---------------------------------------------------------------------------
# Shared bridge state (populated after SUMO starts; accessed by MQTT callbacks)
# ---------------------------------------------------------------------------

_bridge_state: dict[str, Any] = {
    "manifest": {"routes": {}, "vehicles": []},
    "net": None,
    "step": 0,
    "speed_multiplier": 2.0,
    "active_scenario": "NORMAL_FLOW",
    "active_intensity": 1.0,
    "active_demand": "MORNING_PEAK",
    "running": True,
    "known_routes_cache": {},
    "active_holds": {},
    "pending_holds": {},
    "active_corridor_incidents": {},
    "max_bus_speed_mps": None,  # None = no cap; set by sim:setMaxBusSpeed
}


# ---------------------------------------------------------------------------
# Command dispatch (shared between MQTT and WebSocket paths)
# ---------------------------------------------------------------------------


def dispatch_command(cmd: dict[str, Any]) -> None:
    """Apply one TraciOutgoingCommand to the live SUMO simulation."""
    s = _bridge_state
    ctype = cmd.get("type", "")

    if ctype == "sim:setRunning":
        s["running"] = bool(cmd.get("running", True))

    elif ctype == "traci:syncConfig":
        s["active_scenario"] = cmd.get("trafficScenario", s["active_scenario"])
        s["active_intensity"] = float(cmd.get("trafficIntensity", s["active_intensity"]))
        s["speed_multiplier"] = float(cmd.get("speedMultiplier", s["speed_multiplier"]))
        s["active_demand"] = cmd.get("demandRegime", s["active_demand"])
        apply_scenario_edge_speeds(
            s["manifest"],
            s["active_scenario"],
            s["active_intensity"],
            s["active_demand"],
            s["active_corridor_incidents"],
        )

    elif ctype == "traci:scenario":
        s["active_scenario"] = cmd.get("scenario", s["active_scenario"])
        s["active_intensity"] = float(cmd.get("intensity", s["active_intensity"]))
        apply_scenario_edge_speeds(
            s["manifest"],
            s["active_scenario"],
            s["active_intensity"],
            s["active_demand"],
            s["active_corridor_incidents"],
        )

    elif ctype == "traci:intensity":
        s["active_intensity"] = float(cmd.get("intensity", s["active_intensity"]))
        apply_scenario_edge_speeds(
            s["manifest"],
            s["active_scenario"],
            s["active_intensity"],
            s["active_demand"],
            s["active_corridor_incidents"],
        )

    elif ctype == "traci:demand":
        s["active_demand"] = cmd.get("demandRegime", s["active_demand"])
        apply_scenario_edge_speeds(
            s["manifest"],
            s["active_scenario"],
            s["active_intensity"],
            s["active_demand"],
            s["active_corridor_incidents"],
        )

    elif ctype == "traci:speed":
        s["speed_multiplier"] = float(cmd.get("speedMultiplier", s["speed_multiplier"]))

    elif ctype == "sim:setMaxBusSpeed":
        # Set a hard speed cap on every active SUMO vehicle.
        # maxBusSpeedKmh: 20 | 40 | 60 | 90 — sent from the UI via Spring → MQTT.
        max_kmh = float(cmd.get("maxBusSpeedKmh", 60))
        max_mps = max_kmh / 3.6
        s["max_bus_speed_mps"] = max_mps
        applied = 0
        for vid in traci.vehicle.getIDList():
            try:
                traci.vehicle.setMaxSpeed(vid, max_mps)
                applied += 1
            except Exception:
                pass
        print(f"[CMD] sim:setMaxBusSpeed → {max_kmh} km/h ({max_mps:.2f} m/s) applied to {applied} vehicles", flush=True)

    elif ctype in ("traci:addVehicle", "traci:reassignVehicle"):
        fleet_code = cmd.get("fleetCode") or cmd.get("busId")
        bus_id = cmd.get("busId") or fleet_code
        route_id = cmd.get("routeId")
        edge_id = cmd.get("initialEdgeId")
        if fleet_code and route_id:
            add_or_reassign_vehicle(
                s["manifest"],
                fleet_code,
                bus_id,
                route_id,
                s["step"],
                s["known_routes_cache"],
                edge_id,
            )

    elif ctype == "traci:removeVehicle":
        fleet_code = cmd.get("fleetCode") or cmd.get("busId")
        if fleet_code:
            remove_vehicle_from_sumo(
                s["manifest"],
                fleet_code,
                s["known_routes_cache"],
                s["active_holds"],
                s["pending_holds"],
            )

    elif ctype == "traci:syncRouteFleet":
        route_id = cmd.get("routeId")
        desired_list = cmd.get("vehicles", [])
        if route_id:
            desired_codes = {
                v.get("fleetCode") for v in desired_list if v.get("fleetCode")
            }
            current_route_codes = [
                v.get("fleetCode")
                for v in s["manifest"].get("vehicles", [])
                if v.get("routeId") == route_id and v.get("fleetCode")
            ]
            for code in current_route_codes:
                if code not in desired_codes:
                    remove_vehicle_from_sumo(
                        s["manifest"],
                        code,
                        s["known_routes_cache"],
                        s["active_holds"],
                        s["pending_holds"],
                    )
            existing_active = set(traci.vehicle.getIDList())
            r_edges = (
                s["manifest"].get("routes", {}).get(route_id, {}).get("edges", [])
            )
            for idx_v, v in enumerate(desired_list):
                code = v.get("fleetCode")
                bid = v.get("busId") or code
                spaced_edge = (
                    r_edges[int((idx_v / max(1, len(desired_list))) * len(r_edges))]
                    if r_edges
                    else None
                )
                if code and code not in existing_active:
                    add_or_reassign_vehicle(
                        s["manifest"],
                        code,
                        bid,
                        route_id,
                        s["step"],
                        s["known_routes_cache"],
                        spaced_edge,
                    )

    elif ctype == "traci:corridorIncident":
        inc_id = cmd.get("incidentId")
        edge_ids = cmd.get("edgeIds", [])
        speed_scale = float(cmd.get("speedScale", 0.35))
        if inc_id and edge_ids:
            s["active_corridor_incidents"][inc_id] = {
                "edgeIds": edge_ids,
                "speedScale": speed_scale,
            }
            apply_scenario_edge_speeds(
                s["manifest"],
                s["active_scenario"],
                s["active_intensity"],
                s["active_demand"],
                s["active_corridor_incidents"],
            )

    elif ctype == "traci:resolveIncident":
        inc_id = cmd.get("incidentId")
        if inc_id and inc_id in s["active_corridor_incidents"]:
            s["active_corridor_incidents"].pop(inc_id, None)
            apply_scenario_edge_speeds(
                s["manifest"],
                s["active_scenario"],
                s["active_intensity"],
                s["active_demand"],
                s["active_corridor_incidents"],
            )

    elif ctype == "traci:hold":
        bus_id = cmd.get("fleetCode") or cmd.get("busId")
        hold_sec = float(cmd.get("holdSec", 20))
        if bus_id:
            try_apply_sumo_hold(
                bus_id, hold_sec, s["active_holds"], s["pending_holds"], s["step"]
            )

    elif ctype == "traci:releaseHold":
        bus_id = cmd.get("fleetCode") or cmd.get("busId")
        if bus_id:
            release_sumo_hold(bus_id, s["active_holds"], s["pending_holds"])

    elif ctype == "traci:dwell":
        bus_id = cmd.get("fleetCode") or cmd.get("busId")
        dwell_sec = float(cmd.get("dwellSec", 10))
        if bus_id and dwell_sec >= 8.0 and bus_id not in s["active_holds"]:
            try_apply_sumo_hold(
                bus_id, dwell_sec, s["active_holds"], s["pending_holds"], s["step"]
            )

    elif ctype == "traci:perturb":
        bus_id = cmd.get("fleetCode") or cmd.get("busId")
        delay_sec = float(cmd.get("delaySec", 60))
        if bus_id:
            try_apply_sumo_hold(
                bus_id, delay_sec, s["active_holds"], s["pending_holds"], s["step"]
            )

    elif ctype == "traci:reset":
        s["active_holds"].clear()
        s["pending_holds"].clear()
        s["active_corridor_incidents"].clear()
        for vid in list(traci.vehicle.getIDList()):
            try:
                traci.vehicle.remove(vid)
            except Exception:
                pass
        s["step"] = 0
        s["known_routes_cache"].clear()
        ensure_all_vehicles_active(s["manifest"], s["step"], s["known_routes_cache"])
        apply_scenario_edge_speeds(
            s["manifest"],
            s["active_scenario"],
            s["active_intensity"],
            s["active_demand"],
            s["active_corridor_incidents"],
        )


def _build_frame_payload() -> dict[str, Any]:
    s = _bridge_state
    return {
        "type": "traci:frame",
        "step": s["step"],
        "scenario": s["active_scenario"],
        "intensity": s["active_intensity"],
        "demandRegime": s["active_demand"],
        "speedMultiplier": s["speed_multiplier"],
        "vehicles": collect_frame_vehicles(
            s["known_routes_cache"], s["net"], s["active_holds"]
        ),
    }


# ---------------------------------------------------------------------------
# MQTT mode
# ---------------------------------------------------------------------------

_mqtt_client: Any = None
_mqtt_connected = False
TELEMETRY_TOPIC = "transit/telemetry/snapshot"
COMMANDS_TOPIC = "transit/commands/control"


def _mqtt_on_connect(client: Any, userdata: Any, flags: Any, rc: int) -> None:
    global _mqtt_connected
    _mqtt_connected = True
    host = userdata.get("host", "?")
    port = userdata.get("port", 1883)
    print(f"[MQTT] Connected to broker at {host}:{port} (rc={rc})")
    client.subscribe(COMMANDS_TOPIC, qos=1)
    print(f"[MQTT] Subscribed to {COMMANDS_TOPIC}")
    # Publish sumo:ready heartbeat as soon as MQTT connects
    # (SUMO is already running when this fires in the main loop)
    try:
        client.publish(
            TELEMETRY_TOPIC,
            json.dumps({"type": "sumo:ready", "totalFleet": len(_bridge_state["manifest"].get("vehicles", []))}),
            qos=1,
        )
    except Exception as e:
        print(f"[MQTT] Failed to publish sumo:ready: {e}", file=sys.stderr)


def _mqtt_on_disconnect(client: Any, userdata: Any, rc: int) -> None:
    global _mqtt_connected
    _mqtt_connected = False
    if rc != 0:
        print(f"[MQTT] Unexpected disconnect (rc={rc}). Reconnecting…", file=sys.stderr)


def _mqtt_on_message(client: Any, userdata: Any, msg: Any) -> None:
    try:
        payload = json.loads(msg.payload.decode("utf-8"))
        cmd_type = payload.get("type", "")
        print(f"[CMD] Received command: {cmd_type}")
        dispatch_command(payload)
    except Exception as e:
        print(f"[MQTT] Failed to parse command: {e}", file=sys.stderr)


def run_mqtt_mode(
    cfg: str,
    net_file: str,
    fleet_file: str,
    mqtt_host: str,
    mqtt_port: int,
    gui: bool,
) -> int:
    """Main loop for MQTT mode: publish traci:frame snapshots, consume commands."""
    global _mqtt_client, _mqtt_connected

    if mqtt is None:
        print("[ERROR] paho-mqtt is required for MQTT mode. Run: pip install paho-mqtt>=1.6", file=sys.stderr)
        return 1
    if traci is None:
        print("[ERROR] traci not available. Install SUMO and ensure SUMO_TOOLS is on PYTHONPATH.", file=sys.stderr)
        return 1

    # Load fleet manifest
    if os.path.isfile(fleet_file):
        with open(fleet_file, "r", encoding="utf-8") as fh:
            _bridge_state["manifest"] = json.load(fh)
        print(f"[Bridge] Loaded fleet manifest: {len(_bridge_state['manifest'].get('vehicles', []))} vehicles")
    else:
        print(f"[WARN] Fleet manifest not found at '{fleet_file}'. Starting with empty fleet.", file=sys.stderr)

    # Load network (optional — used for coordinate conversion fallback)
    if sumolib is not None and os.path.isfile(net_file):
        try:
            _bridge_state["net"] = sumolib.net.readNet(net_file)
        except Exception as e:
            print(f"[WARN] Could not load net.xml: {e}", file=sys.stderr)
    elif not os.path.isfile(net_file):
        print(f"[WARN] net.xml not found at '{net_file}'. Run netconvert first.", file=sys.stderr)

    # Set up MQTT client with reconnect
    _mqtt_client = mqtt.Client(
        client_id="casabus_traci_mqtt_bridge",
        userdata={"host": mqtt_host, "port": mqtt_port},
    )
    _mqtt_client.on_connect = _mqtt_on_connect
    _mqtt_client.on_disconnect = _mqtt_on_disconnect
    _mqtt_client.on_message = _mqtt_on_message

    # Non-blocking connect with retry loop
    while True:
        try:
            _mqtt_client.connect(mqtt_host, mqtt_port, keepalive=60)
            break
        except Exception as e:
            print(
                f"[WARN] Cannot reach MQTT broker at {mqtt_host}:{mqtt_port}: {e}. Retrying in 3 s…",
                file=sys.stderr,
            )
            time.sleep(3)

    _mqtt_client.loop_start()

    # Start SUMO
    sumo_bin = "sumo-gui" if gui else "sumo"
    if not os.path.isfile(cfg):
        print(f"[ERROR] SUMO config file not found: '{cfg}'. Export the bundle from Studio first.", file=sys.stderr)
        return 1

    print(f"[SUMO] Starting {sumo_bin} with config: {cfg}")
    try:
        traci.start(
            [sumo_bin, "-c", cfg, "--step-length", "1.0", "--no-warnings", "true", "--time-to-teleport", "-1"]
        )
    except Exception as e:
        print(f"[ERROR] traci.start() failed: {e}", file=sys.stderr)
        return 1

    print(
        f"[Bridge] SUMO started. Fleet: {len(_bridge_state['manifest'].get('vehicles', []))} vehicles. "
        "Publishing telemetry to transit/telemetry/snapshot."
    )

    # Publish sumo:ready (also published in on_connect; this covers the case where MQTT
    # connected before SUMO finished starting)
    if _mqtt_connected:
        _mqtt_client.publish(
            TELEMETRY_TOPIC,
            json.dumps({"type": "sumo:ready", "totalFleet": len(_bridge_state["manifest"].get("vehicles", []))}),
            qos=1,
        )

    s = _bridge_state
    try:
        while True:
            # Drain pending MQTT reconnects (paho handles this internally)
            if s["running"]:
                substeps, sleep_sec = compute_loop_pacing(s["speed_multiplier"])
                for _ in range(substeps):
                    ensure_all_vehicles_active(s["manifest"], s["step"], s["known_routes_cache"])
                    maintain_active_holds_and_pending(s["active_holds"], s["pending_holds"], s["step"])
                    try:
                        traci.simulationStep()
                    except Exception as e:
                        print(f"[SUMO] simulationStep() failed: {e}", file=sys.stderr)
                        return 1
                    s["step"] += 1

                frame = _build_frame_payload()
                if _mqtt_connected:
                    try:
                        _mqtt_client.publish(TELEMETRY_TOPIC, json.dumps(frame), qos=0)
                    except Exception as e:
                        print(f"[MQTT] Publish failed: {e}", file=sys.stderr)

                time.sleep(sleep_sec)
            else:
                # Paused — still step slowly to process pending commands
                time.sleep(0.15)

    except KeyboardInterrupt:
        print("\n[Bridge] Interrupt received — shutting down.")
    finally:
        _mqtt_client.loop_stop()
        try:
            traci.close()
        except Exception:
            pass

    return 0


# ---------------------------------------------------------------------------
# WebSocket mode
# ---------------------------------------------------------------------------


async def run_ws_mode(
    ws_url: str,
    cfg: str,
    net_file: str,
    fleet_file: str,
    gui: bool,
) -> int:
    """Main loop for WebSocket mode: bidirectional JSON over /ws/traci."""
    if websockets is None:
        print("[ERROR] websockets package required for ws mode. Run: pip install websockets>=12.0", file=sys.stderr)
        return 1
    if traci is None:
        print("[ERROR] traci not available. Install SUMO and ensure SUMO_TOOLS is on PYTHONPATH.", file=sys.stderr)
        return 1

    # Load fleet manifest
    if os.path.isfile(fleet_file):
        with open(fleet_file, "r", encoding="utf-8") as fh:
            _bridge_state["manifest"] = json.load(fh)
        print(f"[Bridge] Loaded fleet manifest: {len(_bridge_state['manifest'].get('vehicles', []))} vehicles")
    else:
        print(f"[WARN] Fleet manifest not found at '{fleet_file}'. Starting with empty fleet.", file=sys.stderr)

    # Load network
    if sumolib is not None and os.path.isfile(net_file):
        try:
            _bridge_state["net"] = sumolib.net.readNet(net_file)
        except Exception as e:
            print(f"[WARN] Could not load net.xml: {e}", file=sys.stderr)

    # Start SUMO
    sumo_bin = "sumo-gui" if gui else "sumo"
    if not os.path.isfile(cfg):
        print(f"[ERROR] SUMO config file not found: '{cfg}'.", file=sys.stderr)
        return 1

    print(f"[SUMO] Starting {sumo_bin} with config: {cfg}")
    try:
        traci.start(
            [sumo_bin, "-c", cfg, "--step-length", "1.0", "--no-warnings", "true", "--time-to-teleport", "-1"]
        )
    except Exception as e:
        print(f"[ERROR] traci.start() failed: {e}", file=sys.stderr)
        return 1

    print(f"[Bridge] SUMO started. Connecting to Simulator Worker at {ws_url}…")
    s = _bridge_state

    try:
        async with websockets.connect(ws_url) as ws:
            print(f"[Bridge] WebSocket connected to {ws_url}")
            while True:
                if s["running"]:
                    substeps, sleep_sec = compute_loop_pacing(s["speed_multiplier"])
                    for _ in range(substeps):
                        ensure_all_vehicles_active(
                            s["manifest"], s["step"], s["known_routes_cache"]
                        )
                        # Re-apply max speed cap to any newly spawned vehicles
                        if s.get("max_bus_speed_mps") is not None:
                            for _vid in traci.vehicle.getIDList():
                                try:
                                    if traci.vehicle.getMaxSpeed(_vid) > s["max_bus_speed_mps"]:
                                        traci.vehicle.setMaxSpeed(_vid, s["max_bus_speed_mps"])
                                except Exception:
                                    pass
                        maintain_active_holds_and_pending(
                            s["active_holds"], s["pending_holds"], s["step"]
                        )
                        try:
                            traci.simulationStep()
                        except Exception as e:
                            print(f"[SUMO] simulationStep() failed: {e}", file=sys.stderr)
                            return 1
                        s["step"] += 1

                    frame = _build_frame_payload()
                    await ws.send(json.dumps(frame))

                    # Drain inbound commands (non-blocking, short timeout)
                    while True:
                        try:
                            raw = await asyncio.wait_for(ws.recv(), timeout=0.01)
                        except asyncio.TimeoutError:
                            break
                        try:
                            cmd = json.loads(raw)
                            dispatch_command(cmd)
                        except Exception:
                            pass

                    await asyncio.sleep(max(0.05, sleep_sec - 0.01))
                else:
                    # Paused — drain commands, sleep
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.1)
                        cmd = json.loads(raw)
                        dispatch_command(cmd)
                    except (asyncio.TimeoutError, Exception):
                        pass
                    await asyncio.sleep(0.1)

    except KeyboardInterrupt:
        print("\n[Bridge] Interrupt received — shutting down.")
    except Exception as e:
        print(f"[Bridge] WebSocket error: {e}", file=sys.stderr)
        return 1
    finally:
        try:
            traci.close()
        except Exception:
            pass

    return 0


# ---------------------------------------------------------------------------
# Entry point
# ---------------------------------------------------------------------------


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Casabus Transit Studio — Standalone TraCI Bridge (MQTT or WebSocket)"
    )
    p.add_argument(
        "--mode",
        choices=["mqtt", "ws"],
        default="mqtt",
        help="Transport mode: mqtt (default) or ws (WebSocket to Simulator Worker)",
    )
    p.add_argument(
        "--ws",
        default="ws://localhost:3001/ws/traci",
        help="Simulator Worker WebSocket URL (used in --mode ws)",
    )
    p.add_argument(
        "--cfg",
        default="casabus_traci.sumocfg",
        help="SUMO TraCI config file (from export bundle)",
    )
    p.add_argument(
        "--net",
        default="casabus.net.xml",
        help="Compiled SUMO network file (produced by netconvert)",
    )
    p.add_argument(
        "--fleet",
        default="casabus_fleet.json",
        help="Fleet manifest JSON (from export bundle)",
    )
    p.add_argument(
        "--mqtt-host",
        default=os.getenv("MQTT_HOST", "127.0.0.1"),
        help="Mosquitto broker host (MQTT mode only, default: 127.0.0.1)",
    )
    p.add_argument(
        "--mqtt-port",
        type=int,
        default=int(os.getenv("MQTT_PORT", "1883")),
        help="Mosquitto broker port (MQTT mode only, default: 1883)",
    )
    p.add_argument(
        "--gui",
        action="store_true",
        help="Launch sumo-gui instead of headless sumo",
    )
    return p.parse_args()


def main() -> int:
    args = parse_args()
    if args.mode == "ws":
        return asyncio.run(
            run_ws_mode(
                ws_url=args.ws,
                cfg=args.cfg,
                net_file=args.net,
                fleet_file=args.fleet,
                gui=args.gui,
            )
        )
    else:
        return run_mqtt_mode(
            cfg=args.cfg,
            net_file=args.net,
            fleet_file=args.fleet,
            mqtt_host=args.mqtt_host,
            mqtt_port=args.mqtt_port,
            gui=args.gui,
        )


if __name__ == "__main__":
    sys.exit(main())
