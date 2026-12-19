"""Builds data/transit.json from unofficial GTFS feeds. Standard library only."""
import collections, csv, io, json, math, os, urllib.request, zipfile
BASE = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/"
FEEDS = {"tnstc": "tamil-nadu/tnstc/bus.zip", "rail": "india/indian-railways.zip",
         "mtc": "tamil-nadu/chennai/mtc-bus.zip"}
# name: (lat, lon, radius_km)
PLACES = {"vellore": (12.9165, 79.1325, 12), "chennai": (13.0827, 80.2707, 22),
          "mamallapuram": (12.6208, 80.1945, 1.5), "puducherry": (11.9416, 79.8083, 6)}
LEGS = [("vellore", "chennai"), ("chennai", "mamallapuram"),
        ("mamallapuram", "puducherry"), ("chennai", "puducherry")]

def near(s, place):
    la, lo, r = PLACES[place]
    return 111 * math.hypot(float(s["stop_lat"]) - la,
                            (float(s["stop_lon"]) - lo) * math.cos(math.radians(la))) <= r

def mins(t):
    h, m, _ = t.split(":")
    return int(h) * 60 + int(m)

out = {f"{a}>{b}": {"bus": {}, "train": {}} for a, b in LEGS}
os.makedirs("data/gtfs", exist_ok=True)
for feed, path in FEEDS.items():
    local = f"data/gtfs/{feed}.zip"
    if not os.path.exists(local):
        urllib.request.urlretrieve(BASE + path, local)
    z = zipfile.ZipFile(local)
    rows = lambda n: csv.DictReader(io.TextIOWrapper(z.open(n), encoding="utf-8-sig"))
    stops = {s["stop_id"]: s for s in rows("stops.txt") if s.get("stop_lat")}
    cal = {c["service_id"]: c for c in rows("calendar.txt")}
    routes = {r["route_id"]: r.get("route_short_name") or r.get("route_long_name", "") for r in rows("routes.txt")}
    trips = {t["trip_id"]: t for t in rows("trips.txt")}
    times = collections.defaultdict(list)
    for r in rows("stop_times.txt"):
        times[r["trip_id"]].append(r)
    for tid, seq in times.items():
        seq.sort(key=lambda r: int(r["stop_sequence"]))
        trip = trips[tid]
        c = cal[trip["service_id"]]
        for a, b in LEGS:
            end = next((i for i, r in enumerate(seq) if r["stop_id"] in stops and near(stops[r["stop_id"]], b)
                        and r["arrival_time"]), None)
            if end is None:
                continue
            starts = [r for r in seq[:end] if r["stop_id"] in stops and near(stops[r["stop_id"]], a) and r["departure_time"]]
            if feed == "mtc":  # city buses: board only where the route starts
                starts = [r for r in starts if r is seq[0]]
            if not starts:
                continue
            s, e = starts[-1], seq[end]
            dep, dur = mins(s["departure_time"]), mins(e["arrival_time"]) - mins(s["departure_time"])
            if dur <= 0:
                continue
            days = [c[d] for d in ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")]
            shift = (dep // 1440) % 7  # times past 24:00 belong to a later weekday
            days = "".join(days[(i - shift) % 7] for i in range(7))
            svc = {"dep": dep % 1440, "dur": dur, "from": stops[s["stop_id"]]["stop_name"],
                   "to": stops[e["stop_id"]]["stop_name"], "ref": routes.get(trip["route_id"], ""),
                   "dow": days, "start": c["start_date"], "end": c["end_date"], "feed": feed, "trip": tid,
                   "approx": feed == "tnstc" and "0" in (s.get("timepoint"), e.get("timepoint"))}
            mode = "train" if feed == "rail" else "bus"
            out[f"{a}>{b}"][mode][(svc["dep"], dur, svc["from"], days, svc["end"], tid if feed == "mtc" else "")] = svc

result = {k: {m: sorted(v.values(), key=lambda s: s["dep"]) for m, v in modes.items()} for k, modes in out.items()}
json.dump(result, open("data/transit.json", "w"))
for k, v in result.items():
    print(k, {m: len(x) for m, x in v.items()})
