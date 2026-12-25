import type { SimulatedBus, TransitRoute } from '../shared/types.ts';
import {
  CASABLANCA_UTM29N_PROJ,
  compileSumoNetworkGraph,
  resolveEdgeForDistance,
} from './sumoNetwork.ts';

function sliceGeoBetweenDistances(
  shape: { lat: number; lng: number; distFromStartMeters?: number }[],
  startDist: number,
  endDist: number
): { lat: number; lng: number }[] {
  const pts: { lat: number; lng: number }[] = [];
  for (const pt of shape) {
    const d = pt.distFromStartMeters ?? 0;
    if (d > startDist + 1 && d < endDist - 1) {
      pts.push({ lat: pt.lat, lng: pt.lng });
    }
  }
  return pts;
}

export function generateSumoBundle(
  routes: TransitRoute[],
  liveBuses?: SimulatedBus[]
): Record<string, string> {
  const graph = compileSumoNetworkGraph(routes);

  const edgeLines: string[] = [];
  const connectionLines: string[] = [];
  const busStopLines: string[] = [];
  const routeDefsBase: string[] = [
    '<routes>',
    '  <vType id="casabus_std" accel="1.2" decel="2.2" sigma="0.4" length="12.0" minGap="2.5" maxSpeed="16.67" guiShape="bus" personCapacity="85"/>',
  ];
  const vehicleDefs: string[] = [];

  const routeManifest: Record<
    string,
    {
      routeId: string;
      shortName: string;
      sumoRouteId: string;
      edges: string[];
      outboundEdges: string[];
      inboundEdges: string[];
      baseSpeedMps: number;
      downtownEdges: string[];
      incidentEdges: string[];
    }
  > = {};

  const fleetManifest: {
    busId: string;
    fleetCode: string;
    routeId: string;
    direction: 'OUTBOUND' | 'INBOUND';
    sumoRouteId: string;
    initialEdgeId: string;
    initialEdgePosM: number;
    passengerLoad: number;
  }[] = [];

  for (const route of routes) {
    const cleanId = route.routeId.replace(/[^a-zA-Z0-9_]/g, '_');
    const routeEdges = graph.edgesByRoute[route.routeId] ?? [];
    const outboundEdgeIds: string[] = [];
    const inboundEdgeIds: string[] = [];

    for (const edge of routeEdges) {
      const fromJ = graph.junctionMap[edge.fromNodeId];
      const toJ = graph.junctionMap[edge.toNodeId];
      if (!fromJ || !toJ) continue;

      const internalGeo = sliceGeoBetweenDistances(route.shape, edge.startDistM, edge.endDistM);
      const geoCoords: { lat: number; lng: number }[] = [
        { lat: fromJ.lat, lng: fromJ.lng },
        ...internalGeo,
        { lat: toJ.lat, lng: toJ.lng },
      ];
      const shapeStr = geoCoords.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(' ');

      edgeLines.push(
        `  <edge id="${edge.edgeId}" from="${edge.fromNodeId}" to="${edge.toNodeId}" numLanes="${edge.numLanes}" speed="${edge.baseSpeedMps.toFixed(
          2
        )}" spreadType="center" shape="${shapeStr}"/>`
      );
      outboundEdgeIds.push(edge.edgeId);

      busStopLines.push(
        `  <busStop id="${edge.busStopId}" lane="${edge.edgeId}_0" startPos="${edge.stopStartPos}" endPos="${edge.stopEndPos}" friendlyPos="true" name="${edge.busStopName}"/>`
      );

      // Reverse (inbound) edge for continuous loop turnaround at termini
      const revEdgeId = `${edge.edgeId}_REV`;
      const revShapeStr = [...geoCoords]
        .reverse()
        .map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`)
        .join(' ');
      edgeLines.push(
        `  <edge id="${revEdgeId}" from="${edge.toNodeId}" to="${edge.fromNodeId}" numLanes="${edge.numLanes}" speed="${edge.baseSpeedMps.toFixed(
          2
        )}" spreadType="center" shape="${revShapeStr}"/>`
      );
      busStopLines.push(
        `  <busStop id="${edge.busStopId}_REV" lane="${revEdgeId}_0" startPos="${edge.stopStartPos}" endPos="${edge.stopEndPos}" friendlyPos="true" name="${edge.busStopName} (Return)"/>`
      );
      inboundEdgeIds.unshift(revEdgeId);
    }

    const loopEdgeIds = [...outboundEdgeIds, ...inboundEdgeIds];

    if (loopEdgeIds.length > 0) {
      for (let i = 0; i < loopEdgeIds.length; i++) {
        const fromE = loopEdgeIds[i];
        const toE = loopEdgeIds[(i + 1) % loopEdgeIds.length];
        connectionLines.push(`  <connection from="${fromE}" to="${toE}" fromLane="0" toLane="0"/>`);
        connectionLines.push(`  <connection from="${fromE}" to="${toE}" fromLane="1" toLane="1"/>`);
      }

      const sumoRouteId = `R_${cleanId}`;
      routeDefsBase.push(`  <route id="${sumoRouteId}" edges="${loopEdgeIds.join(' ')}">`);
      routeEdges.forEach((edge, eIdx) => {
        const isTerminus = eIdx === routeEdges.length - 1;
        routeDefsBase.push(`    <stop busStop="${edge.busStopId}" duration="${isTerminus ? 18 : 8}"/>`);
      });
      for (let k = routeEdges.length - 1; k >= 0; k--) {
        const edge = routeEdges[k];
        const isTerminus = k === 0;
        routeDefsBase.push(`    <stop busStop="${edge.busStopId}_REV" duration="${isTerminus ? 18 : 8}"/>`);
      }
      routeDefsBase.push('  </route>');

      const downtownOut = routeEdges.filter((e) => e.isDowntown).map((e) => e.edgeId);
      const downtownIn = downtownOut.map((id) => `${id}_REV`);
      const incidentOut = routeEdges.filter((e) => e.isIncidentZone).map((e) => e.edgeId);
      const incidentIn = incidentOut.map((id) => `${id}_REV`);

      routeManifest[route.routeId] = {
        routeId: route.routeId,
        shortName: route.shortName,
        sumoRouteId,
        edges: loopEdgeIds,
        outboundEdges: outboundEdgeIds,
        inboundEdges: inboundEdgeIds,
        baseSpeedMps:
          routeEdges[0]?.baseSpeedMps ?? Number(((route.baseSpeedKmh * 1000) / 3600).toFixed(2)),
        downtownEdges: [...downtownOut, ...downtownIn],
        incidentEdges: [...incidentOut, ...incidentIn],
      };

      const matchingBuses = liveBuses?.filter((b) => b.routeId === route.routeId) ?? [];
      if (matchingBuses.length > 0) {
        matchingBuses.forEach((bus, idx) => {
          const edge =
            resolveEdgeForDistance(graph, route.routeId, bus.distanceAlongRouteMeters) ??
            routeEdges[0];
          const isInbound = bus.direction === 'INBOUND';
          const targetEdgeId = isInbound ? `${edge.edgeId}_REV` : edge.edgeId;
          const rawPos = isInbound
            ? edge.endDistM - bus.distanceAlongRouteMeters
            : bus.distanceAlongRouteMeters - edge.startDistM;
          const edgePosM = Number(
            Math.max(4, Math.min(edge.utmLengthM - 15, rawPos)).toFixed(1)
          );
          const departSec = idx * 4;
          vehicleDefs.push(
            `  <vehicle id="${bus.fleetCode}" type="casabus_std" route="${sumoRouteId}" depart="${departSec}" departPos="base"/>`
          );
          fleetManifest.push({
            busId: bus.busId,
            fleetCode: bus.fleetCode,
            routeId: route.routeId,
            direction: bus.direction,
            sumoRouteId,
            initialEdgeId: targetEdgeId,
            initialEdgePosM: edgePosM,
            passengerLoad: bus.passengerLoad,
          });
        });
      } else {
        const busesPerRoute = route.totalLengthMeters > 16000 ? 5 : 4;
        for (let b = 0; b < busesPerRoute; b++) {
          const fleetCode = `${route.shortName}-${String(b + 1).padStart(2, '0')}`;
          const isInbound = b >= Math.ceil(busesPerRoute / 2);
          const targetDist = Math.min(
            route.totalLengthMeters - 120,
            Math.max(40, (b / busesPerRoute) * route.totalLengthMeters)
          );
          const edge = resolveEdgeForDistance(graph, route.routeId, targetDist) ?? routeEdges[0];
          const edgePosM = Number(
            Math.max(5, Math.min(edge.utmLengthM - 15, targetDist - edge.startDistM)).toFixed(1)
          );
          vehicleDefs.push(
            `  <vehicle id="${fleetCode}" type="casabus_std" route="${sumoRouteId}" depart="${
              b * 4
            }" departPos="base"/>`
          );
          fleetManifest.push({
            busId: `BUS_${route.shortName}_${fleetManifest.length + 1}`,
            fleetCode,
            routeId: route.routeId,
            direction: isInbound ? 'INBOUND' : 'OUTBOUND',
            sumoRouteId,
            initialEdgeId: isInbound ? `${edge.edgeId}_REV` : edge.edgeId,
            initialEdgePosM: edgePosM,
            passengerLoad: 18 + ((b * 9) % 24),
          });
        }
      }
    }
  }

  // Export nodes in raw WGS84 lng/lat so `netconvert --proj.utm=true` computes exact UTM 29N projection
  const nodeLines = graph.junctions.map(
    (j) =>
      `  <node id="${j.nodeId}" x="${j.lng.toFixed(6)}" y="${j.lat.toFixed(6)}" type="${
        j.isSignalized ? 'traffic_light' : 'priority'
      }"/>`
  );

  const nodes = ['<nodes>', ...nodeLines, '</nodes>'];
  const edges = ['<edges>', ...edgeLines, '</edges>'];
  const connections = ['<connections>', ...connectionLines, '</connections>'];
  const busStops = ['<additional>', ...busStopLines, '</additional>'];
  const rouXml = [...routeDefsBase, ...vehicleDefs, '</routes>'];
  const traciRouXml = [...routeDefsBase, '</routes>'];

  const fleetManifestJson = JSON.stringify(
    {
      totalVehicles: fleetManifest.length,
      routes: routeManifest,
      vehicles: fleetManifest,
    },
    null,
    2
  );

  const sumocfg = `<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <input>
    <net-file value="casabus.net.xml"/>
    <route-files value="casabus.rou.xml"/>
    <additional-files value="casabus.add.xml"/>
  </input>
  <time>
    <begin value="0"/>
    <end value="86400"/>
    <step-length value="1.0"/>
  </time>
</configuration>`;

  const traciSumocfg = `<?xml version="1.0" encoding="UTF-8"?>
<configuration>
  <input>
    <net-file value="casabus.net.xml"/>
    <route-files value="casabus_traci.rou.xml"/>
    <additional-files value="casabus.add.xml"/>
  </input>
  <time>
    <begin value="0"/>
    <end value="86400"/>
    <step-length value="1.0"/>
  </time>
</configuration>`;

  const traciBridgePy = `"""
Casabus Transit Studio — Bidirectional 96-Bus Looping SUMO TraCI Bridge (WGS84 -> UTM 29N)
Usage:
  1. netconvert --node-files=casabus.nod.xml --edge-files=casabus.edg.xml --proj.utm=true --junctions.join=true --junctions.join-dist=5 --geometry.remove=false -o casabus.net.xml
  2. pip install traci sumolib websockets
  3. python3 traci_bridge.py --ws ws://localhost:3000/ws/traci --cfg casabus_traci.sumocfg --net casabus.net.xml --fleet casabus_fleet.json
"""
import argparse, asyncio, json, os
import traci
import sumolib
import websockets

def apply_scenario_edge_speeds(manifest, scenario: str, intensity: float):
    routes = manifest.get("routes", {})
    for r in routes.values():
        base_mps = float(r.get("baseSpeedMps", 8.5))
        downtown_set = set(r.get("downtownEdges", []))
        incident_set = set(r.get("incidentEdges", []))
        for eid in r.get("edges", []):
            scale = 1.0 / max(0.65, min(1.8, intensity))
            if scenario == "DOWNTOWN_GRIDLOCK" and eid in downtown_set:
                scale *= 0.52
            elif scenario == "RAIN_SLOWDOWN":
                scale *= 0.74
            elif scenario == "CORRIDOR_INCIDENT" and eid in incident_set:
                scale *= 0.38
            elif scenario == "HUB_EVENT_SURGE" and eid in downtown_set:
                scale *= 0.80
            target_speed = max(1.6, min(18.0, base_mps * scale))
            try:
                traci.edge.setMaxSpeed(eid, target_speed)
            except Exception:
                pass

def ensure_all_vehicles_active(manifest, step: int):
    routes = manifest.get("routes", {})
    active = set(traci.vehicle.getIDList())
    for veh in manifest.get("vehicles", []):
        vid = veh["fleetCode"]
        r_info = routes.get(veh["routeId"])
        if not r_info:
            continue
        sumo_route_id = r_info["sumoRouteId"]
        edge_list = r_info.get("edges", [])
        if not edge_list:
            continue

        if vid not in active:
            target_edge = veh["initialEdgeId"] if step <= 2 else edge_list[0]
            target_pos = veh["initialEdgePosM"] if step <= 2 else 5.0
            try:
                traci.vehicle.add(
                    vid,
                    sumo_route_id,
                    typeID="casabus_std",
                    depart="now",
                    departPos="0",
                )
                traci.vehicle.moveTo(vid, f"{target_edge}_0", float(target_pos))
            except Exception:
                pass
        else:
            try:
                road_id = traci.vehicle.getRoadID(vid)
                if road_id == edge_list[-1]:
                    lane_pos = traci.vehicle.getLanePosition(vid)
                    lane_len = traci.lane.getLength(f"{road_id}_0")
                    if lane_pos >= max(10.0, lane_len - 25.0):
                        traci.vehicle.setRoute(vid, [road_id] + edge_list)
            except Exception:
                pass

async def run_bridge(ws_url: str, sumocfg: str, net_file: str, fleet_file: str, gui: bool):
    net = sumolib.net.readNet(net_file)
    manifest = {"routes": {}, "vehicles": []}
    if os.path.exists(fleet_file):
        with open(fleet_file, "r", encoding="utf-8") as f:
            manifest = json.load(f)

    sumo_bin = "sumo-gui" if gui else "sumo"
    traci.start([sumo_bin, "-c", sumocfg, "--step-length", "1.0", "--no-warnings", "true"])
    print(f"Connected {sumo_bin} ({net_file}, {len(manifest.get('vehicles', []))} fleet buses); streaming to {ws_url}")

    step = 0
    speed_multiplier = 2.0
    active_scenario = "NORMAL_FLOW"
    active_intensity = 1.0

    try:
        async with websockets.connect(ws_url) as ws:
            while True:
                ensure_all_vehicles_active(manifest, step)
                traci.simulationStep()
                step += 1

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
                    route_id = traci.vehicle.getRouteID(vid)
                    is_stopped = traci.vehicle.isStopped(vid)
                    vehicles.append({
                        "id": vid,
                        "routeId": route_id[2:] if route_id.startswith("R_") else route_id,
                        "lat": round(lat, 6),
                        "lng": round(lng, 6),
                        "speedKmh": round(speed_kmh, 1),
                        "bearing": round(bearing, 1),
                        "distanceMeters": round(dist, 1),
                        "roadId": road_id,
                        "laneIndex": int(lane_idx),
                        "isStopped": bool(is_stopped),
                    })

                await ws.send(json.dumps({
                    "type": "traci:frame",
                    "step": step,
                    "scenario": active_scenario,
                    "intensity": active_intensity,
                    "vehicles": vehicles,
                }))

                while True:
                    try:
                        raw = await asyncio.wait_for(ws.recv(), timeout=0.01)
                    except asyncio.TimeoutError:
                        break
                    try:
                        cmd = json.loads(raw)
                    except Exception:
                        continue

                    ctype = cmd.get("type")
                    if ctype == "traci:syncConfig":
                        active_scenario = cmd.get("trafficScenario", active_scenario)
                        active_intensity = float(cmd.get("trafficIntensity", active_intensity))
                        speed_multiplier = float(cmd.get("speedMultiplier", speed_multiplier))
                        apply_scenario_edge_speeds(manifest, active_scenario, active_intensity)
                    elif ctype == "traci:scenario":
                        active_scenario = cmd.get("scenario", active_scenario)
                        active_intensity = float(cmd.get("intensity", active_intensity))
                        apply_scenario_edge_speeds(manifest, active_scenario, active_intensity)
                    elif ctype == "traci:intensity":
                        active_intensity = float(cmd.get("intensity", active_intensity))
                        apply_scenario_edge_speeds(manifest, active_scenario, active_intensity)
                    elif ctype == "traci:speed":
                        speed_multiplier = float(cmd.get("speedMultiplier", speed_multiplier))
                    elif ctype == "traci:hold":
                        bus_id = cmd.get("fleetCode") or cmd.get("busId")
                        hold_sec = float(cmd.get("holdSec", 20))
                        if bus_id in traci.vehicle.getIDList():
                            road = traci.vehicle.getRoadID(bus_id)
                            if road and not road.startswith(":"):
                                pos = traci.vehicle.getLanePosition(bus_id)
                                lane_len = traci.lane.getLength(f"{road}_0")
                                stop_pos = min(max(5.0, lane_len - 2.0), pos + 16.0)
                                traci.vehicle.setStop(bus_id, road, pos=stop_pos, laneIndex=0, duration=hold_sec)
                            else:
                                traci.vehicle.slowDown(bus_id, 0.0, hold_sec)
                    elif ctype == "traci:releaseHold":
                        bus_id = cmd.get("fleetCode") or cmd.get("busId")
                        if bus_id in traci.vehicle.getIDList() and traci.vehicle.isStopped(bus_id):
                            traci.vehicle.resume(bus_id)
                    elif ctype == "traci:perturb":
                        bus_id = cmd.get("fleetCode") or cmd.get("busId")
                        delay_sec = float(cmd.get("delaySec", 60))
                        if bus_id in traci.vehicle.getIDList():
                            traci.vehicle.slowDown(bus_id, 0.0, delay_sec)
                    elif ctype == "traci:reset":
                        for vid in list(traci.vehicle.getIDList()):
                            try:
                                traci.vehicle.remove(vid)
                            except Exception:
                                pass
                        step = 0
                        ensure_all_vehicles_active(manifest, step)

                await asyncio.sleep(max(0.05, 0.45 / max(1.0, speed_multiplier)))
    finally:
        traci.close()

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--ws", default="ws://localhost:3000/ws/traci")
    parser.add_argument("--cfg", default="casabus_traci.sumocfg")
    parser.add_argument("--net", default="casabus.net.xml")
    parser.add_argument("--fleet", default="casabus_fleet.json")
    parser.add_argument("--gui", action="store_true", help="Launch sumo-gui instead of headless sumo")
    args = parser.parse_args()
    asyncio.run(run_bridge(args.ws, args.cfg, args.net, args.fleet, args.gui))
`;

  const runSh = `#!/usr/bin/env bash
set -e
netconvert --node-files=casabus.nod.xml --edge-files=casabus.edg.xml --connection-files=casabus.con.xml --proj.utm=true --junctions.join=true --junctions.join-dist=5 --geometry.remove=false -o casabus.net.xml
python3 traci_bridge.py --ws ws://localhost:3000/ws/traci --cfg casabus_traci.sumocfg --net casabus.net.xml --fleet casabus_fleet.json
`;

  const runBat = `@echo off
netconvert --node-files=casabus.nod.xml --edge-files=casabus.edg.xml --connection-files=casabus.con.xml --proj.utm=true --junctions.join=true --junctions.join-dist=5 --geometry.remove=false -o casabus.net.xml
python traci_bridge.py --ws ws://localhost:3000/ws/traci --cfg casabus_traci.sumocfg --net casabus.net.xml --fleet casabus_fleet.json
`;

  return {
    'casabus.nod.xml': nodes.join('\n'),
    'casabus.edg.xml': edges.join('\n'),
    'casabus.con.xml': connections.join('\n'),
    'casabus.rou.xml': rouXml.join('\n'),
    'casabus_traci.rou.xml': traciRouXml.join('\n'),
    'casabus.add.xml': busStops.join('\n'),
    'casabus.sumocfg': sumocfg,
    'casabus_traci.sumocfg': traciSumocfg,
    'casabus_fleet.json': fleetManifestJson,
    'traci_bridge.py': traciBridgePy,
    'build_and_run_sumo.sh': runSh,
    'build_and_run_sumo.bat': runBat,
  };
}
