"""
Google Maps Routes API audit for Casabus lines.
Queries real driving time and distance terminus-to-terminus
and stop-by-stop for all 20 routes.

Usage:
    python3 scripts/gmaps_route_audit.py
"""
import json, re, sys, time, urllib.request
from pathlib import Path

API_KEY   = "AIzaSyCTGK-awhbCoKi-AzDlHVyKDHEoR5Vpwpk"
API_URL   = "https://routes.googleapis.com/directions/v2:computeRoutes"
TS_FILE   = Path(__file__).parent.parent / "src/server/casablancaRoadRoutes.ts"
OUT_FILE  = Path(__file__).parent / "gmaps_audit_results.json"
PAUSE_SEC = 0.55   # stay well under free-tier rate limit


def call_api(lat1, lng1, lat2, lng2):
    body = json.dumps({
        "origin":      {"location": {"latLng": {"latitude": lat1, "longitude": lng1}}},
        "destination": {"location": {"latLng": {"latitude": lat2, "longitude": lng2}}},
        "travelMode":  "DRIVE",
        "routingPreference": "TRAFFIC_UNAWARE",
    }).encode()
    req = urllib.request.Request(API_URL, data=body, method="POST", headers={
        "Content-Type": "application/json",
        "X-Goog-Api-Key": API_KEY,
        "X-Goog-FieldMask": "routes.distanceMeters,routes.duration",
    })
    try:
        with urllib.request.urlopen(req, timeout=12) as r:
            d = json.loads(r.read())
            route = (d.get("routes") or [{}])[0]
            dist = route.get("distanceMeters")
            dur_raw = route.get("duration", "")
            dur = int(re.sub(r"\D", "", dur_raw)) if dur_raw else None
            return (int(dist), int(dur)) if dist and dur else None
    except Exception as e:
        print(f"    API error: {e}", flush=True)
        return None


def parse_ts():
    """Extract route metadata and stop lat/lngs from the TypeScript source."""
    src = TS_FILE.read_text(encoding="utf-8")

    # Each route is a JSON-like object starting with "routeId"
    # Split on that marker — ignore the TypeScript header
    raw_blocks = re.split(r'\{\s*\n\s*"routeId"', src)

    routes = []
    for blk in raw_blocks[1:]:   # first element is TypeScript boilerplate
        # Restore the opening brace we split on
        blk = '{"routeId"' + blk

        route_id  = re.search(r'"routeId":\s*"(\w+)"', blk)
        short     = re.search(r'"shortName":\s*"(\w+)"', blk)
        headway   = re.search(r'"scheduledHeadwaySec":\s*(\d+)', blk)
        base_spd  = re.search(r'"baseSpeedKmh":\s*([\d.]+)', blk)
        total_len = re.search(r'"totalLengthMeters":\s*([\d.]+)', blk)

        if not (route_id and short and headway and base_spd):
            continue

        # Parse stops — find the "stops": [...] section
        stops_match = re.search(r'"stops":\s*\[(.+?)\]\s*(?:,|\n\s*\})', blk, re.DOTALL)
        stops = []
        if stops_match:
            for m in re.finditer(
                r'"id":\s*"([^"]+)"[^}]*?"name":\s*"([^"]+)"[^}]*?"lat":\s*([\d.\-]+)[^}]*?"lng":\s*([\d.\-]+)',
                stops_match.group(1), re.DOTALL
            ):
                stops.append({
                    "id":   m.group(1),
                    "name": m.group(2),
                    "lat":  float(m.group(3)),
                    "lng":  float(m.group(4)),
                })

        if len(stops) < 2:
            continue

        routes.append({
            "shortName":          short.group(1),
            "headwaySec":         int(headway.group(1)),
            "baseSpeedKmh":       float(base_spd.group(1)),
            "totalLengthMeters":  float(total_len.group(1)) if total_len else None,
            "stops":              stops,
        })

    return routes


def audit(routes):
    results = []
    n_routes = len(routes)

    for idx, route in enumerate(routes):
        name   = route["shortName"]
        stops  = route["stops"]
        base   = route["baseSpeedKmh"]
        H      = route["headwaySec"]
        L      = route["totalLengthMeters"]
        buses  = 5 if (L or 0) > 16000 else 4

        print(f"\n[{idx+1:02d}/{n_routes}] {name}  ({len(stops)} stops  base={base}km/h  H={H}s  buses={buses})", flush=True)

        # ── 1. Terminus-to-terminus ──────────────────────────────────────────
        o, d = stops[0], stops[-1]
        print(f"    terminus: {o['name'][:35]} → {d['name'][:35]}", flush=True)
        t_res = call_api(o["lat"], o["lng"], d["lat"], d["lng"])
        time.sleep(PAUSE_SEC)

        if t_res:
            t_dist, t_dur = t_res
            t_kmh = round(t_dist / t_dur * 3.6, 1)
            print(f"    result  : {t_dist}m  {t_dur}s  ({t_kmh} km/h driving)", flush=True)
        else:
            t_dist = t_dur = t_kmh = None
            print("    result  : FAILED", flush=True)

        # ── 2. Stop-by-stop segments ─────────────────────────────────────────
        segments = []
        total_seg_dist = 0
        total_seg_dur  = 0

        for j in range(len(stops) - 1):
            a, b = stops[j], stops[j + 1]
            res = call_api(a["lat"], a["lng"], b["lat"], b["lng"])
            time.sleep(PAUSE_SEC)

            if res:
                sd, sdur = res
                s_kmh = round(sd / sdur * 3.6, 1)
                total_seg_dist += sd
                total_seg_dur  += sdur
                segments.append({
                    "from": a["name"], "to": b["name"],
                    "distanceMeters": sd, "drivingTimeSec": sdur, "impliedKmh": s_kmh,
                })
                print(f"    seg {j+1:02d}: {a['name'][:25]:<26}→ {b['name'][:25]:<26} {sd}m {sdur}s {s_kmh}km/h", flush=True)
            else:
                segments.append({
                    "from": a["name"], "to": b["name"],
                    "distanceMeters": None, "drivingTimeSec": None, "impliedKmh": None,
                })
                print(f"    seg {j+1:02d}: FAILED", flush=True)

        # ── 3. Feasibility analysis ──────────────────────────────────────────
        # Average stop dwell: 15s boarding + acceleration + deceleration
        avg_dwell = 15
        n_stops   = len(stops)
        dwell_tot = n_stops * avg_dwell
        turnaround = 20   # terminus turnaround layover

        if t_dur is not None:
            # Total one-way with dwells
            one_way = t_dur + dwell_tot + turnaround
            # Cycle = 2 × one_way; must fit in buses × headway
            cycle_avail = buses * H
            deficit = round(one_way * 2 - cycle_avail)

            # What base speed makes the schedule exactly feasible?
            travel_budget = cycle_avail / 2 - dwell_tot - turnaround
            needed_kmh = round(t_dist / travel_budget * 3.6, 1) if (travel_budget > 0 and t_dist) else None

            # How different is the simulated base speed from reality?
            # t_kmh = driving time on open road; real commercial speed (with dwells):
            commercial_kmh = round(t_dist / (t_dur + dwell_tot) * 3.6, 1) if t_dist else None

            rec = None
            if deficit > 0:
                rec = (f"Infeasible by {deficit}s. Need {needed_kmh}km/h base, "
                       f"or headway {round(one_way*2/buses)}s, or add 1 bus.")
            else:
                rec = (f"Feasible (margin {abs(deficit)}s). "
                       f"Road speed {t_kmh}km/h, commercial {commercial_kmh}km/h, base {base}km/h.")
        else:
            one_way = deficit = needed_kmh = commercial_kmh = None
            rec = "API call failed — no analysis possible."

        analysis = {
            "oneWayWithDwellSec": round(one_way) if one_way else None,
            "cycleAvailableSec":  buses * H,
            "deficitSec":         deficit,
            "feasible":           deficit is not None and deficit <= 0,
            "neededBaseKmh":      needed_kmh,
            "commercialKmh":      commercial_kmh,
            "roadOnlyKmh":        t_kmh,
            "recommendation":     rec,
        }

        status = "✅ FEASIBLE" if analysis["feasible"] else f"❌ LATE +{deficit}s"
        print(f"\n    ANALYSIS: {status}  |  road={t_kmh}km/h  commercial={commercial_kmh}km/h  need={needed_kmh}km/h", flush=True)
        if rec:
            print(f"    → {rec}", flush=True)

        results.append({
            "shortName": name,
            "headwaySec": H,
            "baseSpeedKmh": base,
            "buses": buses,
            "terminus": {
                "from": stops[0]["name"],
                "to":   stops[-1]["name"],
                "distanceMeters":  t_dist,
                "drivingTimeSec":  t_dur,
                "roadOnlyKmh":     t_kmh,
            },
            "segments": segments,
            "analysis": analysis,
        })

        # Save incrementally so we don't lose work if interrupted
        OUT_FILE.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")

    return results


def print_summary(results):
    print("\n\n" + "=" * 90)
    print("FINAL SUMMARY — Google Maps Driving Times vs Casabus Simulator Config")
    print("=" * 90)
    print(f"{'Route':<6} {'SimBase':>8} {'RoadKmh':>8} {'CommKmh':>8} {'NeedKmh':>8} {'Headway':>8} {'Status'}")
    print("-" * 90)

    for r in results:
        a  = r["analysis"]
        road = a["roadOnlyKmh"] or "?"
        comm = a["commercialKmh"] or "?"
        need = a["neededBaseKmh"] or "?"
        status = "OK" if a["feasible"] else f"LATE +{a['deficitSec']}s"
        print(f"{r['shortName']:<6} {r['baseSpeedKmh']:>8.0f} {str(road):>8} {str(comm):>8} {str(need):>8} {r['headwaySec']:>8}   {status}")

    ok  = [r for r in results if r["analysis"]["feasible"]]
    bad = [r for r in results if not r["analysis"]["feasible"]]
    print(f"\n{len(ok)}/{len(results)} routes feasible at current simulator base speeds\n")

    if bad:
        print("Routes needing adjustment:")
        for r in bad:
            a = r["analysis"]
            print(f"  {r['shortName']}: base={r['baseSpeedKmh']}km/h → need {a['neededBaseKmh']}km/h  ({a['recommendation']})")

    # Suggest updated baseSpeedKmh values
    print("\nSuggested baseSpeedKmh updates (rounded up 10% safety margin):")
    for r in results:
        a = r["analysis"]
        if not a["feasible"] and a["neededBaseKmh"]:
            suggested = round(a["neededBaseKmh"] * 1.10, 0)
            print(f"  {r['shortName']}: {r['baseSpeedKmh']} → {suggested:.0f} km/h")


if __name__ == "__main__":
    print("Parsing casablancaRoadRoutes.ts...", flush=True)
    routes = parse_ts()
    print(f"Parsed {len(routes)} routes", flush=True)
    if not routes:
        print("ERROR: no routes parsed — check regex", file=sys.stderr)
        sys.exit(1)

    for r in routes:
        print(f"  {r['shortName']}: {len(r['stops'])} stops", flush=True)

    print(f"\nTotal Routes API calls: ~{sum(len(r['stops']) + 1 for r in routes)}", flush=True)
    print(f"Estimated time: ~{sum(len(r['stops'])+1 for r in routes)*PAUSE_SEC/60:.1f} minutes\n", flush=True)

    results = audit(routes)
    OUT_FILE.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print(f"\nResults saved to {OUT_FILE}", flush=True)
    print_summary(results)
