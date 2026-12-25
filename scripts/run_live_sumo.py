#!/usr/bin/env python3
"""
Casabus Transit Studio — Embedded Headless Eclipse SUMO TraCI Runner
Communicates via JSON lines over stdin/stdout with Node.js (zero external pip packages required).
"""
import argparse
import json
import os
import queue
import sys
import threading
import time

SUMO_TOOLS = os.environ.get("SUMO_TOOLS", "/usr/share/sumo/tools")
if SUMO_TOOLS not in sys.path and os.path.isdir(SUMO_TOOLS):
    sys.path.insert(0, SUMO_TOOLS)

import traci  # type: ignore
import sumolib  # type: ignore

DEMAND_SPEED_DRAG = {
    "OFF_PEAK": 1.04,
    "MIDDAY": 1.00,
    "MORNING_PEAK": 0.90,
    "EVENING_SURGE": 0.84,
}


def apply_scenario_edge_speeds(
    manifest,
    scenario: str,
    intensity: float,
    demand: str = "MORNING_PEAK",
    corridor_incidents: dict | None = None,
):
    routes = manifest.get("routes", {})
    demand_scale = DEMAND_SPEED_DRAG.get(demand, 1.0)
    clamped_intensity = max(0.65, min(1.8, float(intensity)))
    edge_incident_scales: dict[str, float] = {}
    if corridor_incidents:
        for inc in corridor_incidents.values():
            inc_scale = max(0.15, min(1.0, float(inc.get("speedScale", 0.35))))
            for eid in inc.get("edgeIds", []):
                edge_incident_scales[eid] = min(edge_incident_scales.get(eid, 1.0), inc_scale)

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
):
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
        vehicles.append({
            "busId": bus_id,
            "fleetCode": fleet_code,
            "routeId": route_id,
            "initialEdgeId": start_edge,
        })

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
):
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


def ensure_all_vehicles_active(manifest, step: int, known_routes_cache: dict):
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
            idx = edge_list.index(target_edge) if (step <= 2 and target_edge in edge_list) else 0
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


def try_apply_sumo_hold(bus_id: str, hold_sec: float, active_holds: dict, pending_holds: dict, current_step: int):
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
                traci.vehicle.setStop(bus_id, road, pos=stop_pos, laneIndex=0, duration=hold_sec)
                active_holds[bus_id] = current_step + hold_sec
                return
            v_route = traci.vehicle.getRoute(bus_id)
            r_idx = traci.vehicle.getRouteIndex(bus_id)
            if v_route and 0 <= r_idx + 1 < len(v_route):
                next_edge = v_route[r_idx + 1]
                next_len = traci.lane.getLength(f"{next_edge}_0")
                next_stop_pos = min(max(4.0, next_len - 2.0), 18.0)
                traci.vehicle.setStop(bus_id, next_edge, pos=next_stop_pos, laneIndex=0, duration=hold_sec)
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


def release_sumo_hold(bus_id: str, active_holds: dict, pending_holds: dict):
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


def maintain_active_holds_and_pending(active_holds: dict, pending_holds: dict, current_step: int):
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
                        bus_id, road, pos=min(lane_len - 1.5, pos + 7.0), laneIndex=0, duration=rem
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


def compute_loop_pacing(speed_multiplier: float) -> tuple[int, float]:
    """Returns (sumo_steps_per_tick, sleep_seconds) so 1x/2x/5x/10x/20x scale smoothly."""
    if speed_multiplier >= 18.0:
        return 8, 0.14
    if speed_multiplier >= 9.0:
        return 4, 0.16
    if speed_multiplier >= 4.5:
        return 2, 0.18
    if speed_multiplier >= 1.8:
        return 1, 0.22
    return 1, 0.45


def stdin_reader(cmd_queue: "queue.Queue[dict]"):
    for raw_line in sys.stdin:
        line = raw_line.strip()
        if not line:
            continue
        try:
            cmd = json.loads(line)
            cmd_queue.put(cmd)
        except Exception:
            continue


def emit(obj: dict):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def collect_frame_vehicles(known_routes_cache: dict, net, active_holds: dict):
    vehicles = []
    for vid in traci.vehicle.getIDList():
        x, y = traci.vehicle.getPosition(vid)
        try:
            lng, lat = traci.simulation.convertGeo(x, y)
        except Exception:
            lng, lat = net.convertXY2LonLat(x, y)
        speed_kmh = traci.vehicle.getSpeed(vid) * 3.6
        bearing = traci.vehicle.getAngle(vid)
        dist = traci.vehicle.getDistance(vid)
        road_id = traci.vehicle.getRoadID(vid)
        lane_idx = traci.vehicle.getLaneIndex(vid)
        mapped_route_id = known_routes_cache.get(vid, ("", []))[0]
        is_stopped = traci.vehicle.isStopped(vid) or (vid in active_holds and speed_kmh < 1.2)
        direction = (
            "INBOUND"
            if road_id.endswith("_REV")
            else ("OUTBOUND" if road_id and not road_id.startswith(":") else None)
        )
        vehicles.append({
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
        })
    return vehicles


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cfg", required=True)
    parser.add_argument("--net", required=True)
    parser.add_argument("--fleet", required=True)
    args = parser.parse_args()

    net = sumolib.net.readNet(args.net)
    with open(args.fleet, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    sumo_cmd = [
        "sumo",
        "-c",
        args.cfg,
        "--step-length",
        "1.0",
        "--no-warnings",
        "true",
        "--time-to-teleport",
        "-1",
    ]
    traci.start(sumo_cmd)
    emit({"type": "sumo:ready", "totalFleet": len(manifest.get("vehicles", []))})

    cmd_queue: "queue.Queue[dict]" = queue.Queue()
    reader_thread = threading.Thread(target=stdin_reader, args=(cmd_queue,), daemon=True)
    reader_thread.start()

    running = True
    step = 0
    speed_multiplier = 2.0
    active_scenario = "NORMAL_FLOW"
    active_intensity = 1.0
    active_demand = "MORNING_PEAK"
    known_routes_cache = {}
    active_holds = {}
    pending_holds = {}
    active_corridor_incidents: dict[str, dict] = {}

    try:
        while True:
            state_dirty = False
            while True:
                try:
                    cmd = cmd_queue.get_nowait()
                except queue.Empty:
                    break
                ctype = cmd.get("type")
                if ctype == "sim:shutdown":
                    return 0
                elif ctype == "sim:setRunning":
                    running = bool(cmd.get("running", True))
                    state_dirty = True
                elif ctype == "traci:syncConfig":
                    active_scenario = cmd.get("trafficScenario", active_scenario)
                    active_intensity = float(cmd.get("trafficIntensity", active_intensity))
                    speed_multiplier = float(cmd.get("speedMultiplier", speed_multiplier))
                    active_demand = cmd.get("demandRegime", active_demand)
                    apply_scenario_edge_speeds(
                        manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                    )
                    state_dirty = True
                elif ctype == "traci:scenario":
                    active_scenario = cmd.get("scenario", active_scenario)
                    active_intensity = float(cmd.get("intensity", active_intensity))
                    apply_scenario_edge_speeds(
                        manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                    )
                    state_dirty = True
                elif ctype == "traci:intensity":
                    active_intensity = float(cmd.get("intensity", active_intensity))
                    apply_scenario_edge_speeds(
                        manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                    )
                    state_dirty = True
                elif ctype == "traci:demand":
                    active_demand = cmd.get("demandRegime", active_demand)
                    apply_scenario_edge_speeds(
                        manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                    )
                    state_dirty = True
                elif ctype == "traci:speed":
                    speed_multiplier = float(cmd.get("speedMultiplier", speed_multiplier))
                    state_dirty = True
                elif ctype == "traci:addVehicle" or ctype == "traci:reassignVehicle":
                    fleet_code = cmd.get("fleetCode") or cmd.get("busId")
                    bus_id = cmd.get("busId") or fleet_code
                    route_id = cmd.get("routeId")
                    edge_id = cmd.get("initialEdgeId")
                    if fleet_code and route_id:
                        add_or_reassign_vehicle(
                            manifest, fleet_code, bus_id, route_id, step, known_routes_cache, edge_id
                        )
                        state_dirty = True
                elif ctype == "traci:removeVehicle":
                    fleet_code = cmd.get("fleetCode") or cmd.get("busId")
                    if fleet_code:
                        remove_vehicle_from_sumo(
                            manifest, fleet_code, known_routes_cache, active_holds, pending_holds
                        )
                        state_dirty = True
                elif ctype == "traci:syncRouteFleet":
                    route_id = cmd.get("routeId")
                    desired_list = cmd.get("vehicles", [])
                    if route_id:
                        desired_codes = {v.get("fleetCode") for v in desired_list if v.get("fleetCode")}
                        current_route_codes = [
                            v.get("fleetCode")
                            for v in manifest.get("vehicles", [])
                            if v.get("routeId") == route_id and v.get("fleetCode")
                        ]
                        for code in current_route_codes:
                            if code not in desired_codes:
                                remove_vehicle_from_sumo(
                                    manifest, code, known_routes_cache, active_holds, pending_holds
                                )
                        existing_active = set(traci.vehicle.getIDList())
                        for idx_v, v in enumerate(desired_list):
                            code = v.get("fleetCode")
                            bid = v.get("busId") or code
                            r_edges = manifest.get("routes", {}).get(route_id, {}).get("edges", [])
                            spaced_edge = (
                                r_edges[int((idx_v / max(1, len(desired_list))) * len(r_edges))]
                                if r_edges
                                else None
                            )
                            if code and code not in existing_active:
                                add_or_reassign_vehicle(
                                    manifest, code, bid, route_id, step, known_routes_cache, spaced_edge
                                )
                        state_dirty = True
                elif ctype == "traci:corridorIncident":
                    inc_id = cmd.get("incidentId")
                    edge_ids = cmd.get("edgeIds", [])
                    speed_scale = float(cmd.get("speedScale", 0.35))
                    if inc_id and edge_ids:
                        active_corridor_incidents[inc_id] = {
                            "edgeIds": edge_ids,
                            "speedScale": speed_scale,
                        }
                        apply_scenario_edge_speeds(
                            manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                        )
                        state_dirty = True
                elif ctype == "traci:resolveIncident":
                    inc_id = cmd.get("incidentId")
                    if inc_id and inc_id in active_corridor_incidents:
                        active_corridor_incidents.pop(inc_id, None)
                        apply_scenario_edge_speeds(
                            manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                        )
                        state_dirty = True
                elif ctype == "traci:hold":
                    bus_id = cmd.get("fleetCode") or cmd.get("busId")
                    hold_sec = float(cmd.get("holdSec", 20))
                    if bus_id:
                        try_apply_sumo_hold(bus_id, hold_sec, active_holds, pending_holds, step)
                        state_dirty = True
                elif ctype == "traci:releaseHold":
                    bus_id = cmd.get("fleetCode") or cmd.get("busId")
                    if bus_id:
                        release_sumo_hold(bus_id, active_holds, pending_holds)
                        state_dirty = True
                elif ctype == "traci:dwell":
                    bus_id = cmd.get("fleetCode") or cmd.get("busId")
                    dwell_sec = float(cmd.get("dwellSec", 10))
                    if bus_id and dwell_sec >= 8.0 and bus_id not in active_holds:
                        try_apply_sumo_hold(bus_id, dwell_sec, active_holds, pending_holds, step)
                elif ctype == "traci:perturb":
                    bus_id = cmd.get("fleetCode") or cmd.get("busId")
                    delay_sec = float(cmd.get("delaySec", 60))
                    if bus_id:
                        try_apply_sumo_hold(bus_id, delay_sec, active_holds, pending_holds, step)
                        state_dirty = True
                elif ctype == "traci:reset":
                    active_holds.clear()
                    pending_holds.clear()
                    active_corridor_incidents.clear()
                    for vid in list(traci.vehicle.getIDList()):
                        try:
                            traci.vehicle.remove(vid)
                        except Exception:
                            pass
                    step = 0
                    known_routes_cache.clear()
                    ensure_all_vehicles_active(manifest, step, known_routes_cache)
                    apply_scenario_edge_speeds(
                        manifest, active_scenario, active_intensity, active_demand, active_corridor_incidents
                    )
                    traci.simulationStep()
                    step += 1
                    emit({
                        "type": "traci:frame",
                        "step": step,
                        "scenario": active_scenario,
                        "intensity": active_intensity,
                        "demandRegime": active_demand,
                        "speedMultiplier": speed_multiplier,
                        "vehicles": collect_frame_vehicles(known_routes_cache, net, active_holds),
                    })
                    state_dirty = False

            if running:
                substeps, sleep_sec = compute_loop_pacing(speed_multiplier)
                for _ in range(substeps):
                    ensure_all_vehicles_active(manifest, step, known_routes_cache)
                    maintain_active_holds_and_pending(active_holds, pending_holds, step)
                    traci.simulationStep()
                    step += 1

                emit({
                    "type": "traci:frame",
                    "step": step,
                    "scenario": active_scenario,
                    "intensity": active_intensity,
                    "demandRegime": active_demand,
                    "speedMultiplier": speed_multiplier,
                    "vehicles": collect_frame_vehicles(known_routes_cache, net, active_holds),
                })
                time.sleep(sleep_sec)
            else:
                if state_dirty:
                    emit({
                        "type": "traci:frame",
                        "step": step,
                        "scenario": active_scenario,
                        "intensity": active_intensity,
                        "demandRegime": active_demand,
                        "speedMultiplier": speed_multiplier,
                        "vehicles": collect_frame_vehicles(known_routes_cache, net, active_holds),
                    })
                    state_dirty = False
                time.sleep(0.15)
    finally:
        try:
            traci.close()
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main() or 0)
