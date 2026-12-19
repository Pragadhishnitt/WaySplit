"""Builds data/transit-index.json.gz: an India-wide timetable index from unofficial GTFS feeds.

Generalises scripts/transit.py (4 fixed place pairs) so src/server/transit.ts can find direct
bus/train services between any two points at request time. Standard library only.

Trips are compressed by stop PATTERN: trips with the same stop sequence and the same time offsets
(minutes from the trip's first timed stop) share one pattern; each trip is then just
(start minute, calendar, route ref, trip_id).

Output (JSON, gzip):
  v, built,
  feeds: [{key, agency, mode: "train"|"bus", city: bool}]
  stops: [[lat, lon, name]]                     (global, only stops used by some pattern)
  cals:  [[start, end, dow]]                     (dow = Mon..Sun as 0/1)
  refs:  [route short name]
  pats:  [[feed, stops[], arr[], dep[], approx, trips[]]]
         stops[i] = global stop index, or -1 for a stop with no coordinates
         arr/dep  = minute offsets from the trip start, -1 when the feed leaves the time blank
         approx   = "" or a string of 0/1 per pattern stop (1 = timepoint "0", i.e. estimated)
         trips    = flat [start, cal, ref, trip_id, start, cal, ref, trip_id, ...]
Run: python3 -I scripts/transit_index.py   (from the project root)
"""
import collections, csv, datetime, gzip, io, json, os, sys, time, urllib.request, zipfile

BASE = "https://raw.githubusercontent.com/reclaimchennai/India_GTFS/main/"
# key: (path, mode, city bus?)  South India first: these must always be present.
FEEDS = {
    "rail": ("india/indian-railways.zip", "train", False),
    "tnstc": ("tamil-nadu/tnstc/bus.zip", "bus", False),
    "mtc": ("tamil-nadu/chennai/mtc-bus.zip", "bus", True),
    "karnataka-ksrtc": ("karnataka/ksrtc/bus.zip", "bus", False),
    "kerala-ksrtc": ("kerala/ksrtc/bus.zip", "bus", False),
    "apsrtc": ("andhra-pradesh/apsrtc.zip", "bus", False),
    "tgsrtc": ("telangana/tgsrtc.zip", "bus", False),
    "msrtc": ("maharashtra/msrtc/bus.zip", "bus", False),
    "gsrtc": ("gujarat/gsrtc/bus.zip", "bus", False),
    "hrtc": ("himachal-pradesh/hrtc/bus.zip", "bus", False),
    "upsrtc": ("uttar-pradesh/upsrtc/bus.zip", "bus", False),
    "utc": ("uttarakhand/utc/bus.zip", "bus", False),
    "rsrtc": ("rajasthan/rsrtc/bus.zip", "bus", False),
    "haryana": ("haryana/haryana-roadways.zip", "bus", False),
    "punbus": ("punjab/punbus/bus.zip", "bus", False),
    "pepsu": ("punjab/pepsu/bus.zip", "bus", False),
    "jksrtc": ("jammu-and-kashmir/jksrtc/bus.zip", "bus", False),
    "ktcl": ("goa/ktcl-bus.zip", "bus", False),
    "astc": ("assam/astc/bus.zip", "bus", False),
    "wbtc": ("west-bengal/wbtc/bus.zip", "bus", False),
    "bsrtc": ("bihar/bsrtc/bus.zip", "bus", False),
    "snt": ("sikkim/snt/bus.zip", "bus", False),
    "apsts": ("arunachal-pradesh/apsts/bus.zip", "bus", False),
}
DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
OUT = "data/transit-index.json.gz"


def warn(*a):
    print("WARNING:", *a, file=sys.stderr, flush=True)


def mins(t):
    """Same as transit.py: HH:MM[:SS] -> minutes, seconds dropped. None when blank."""
    t = (t or "").strip()
    if not t:
        return None
    p = t.split(":")
    return int(p[0]) * 60 + int(p[1])


def fetch(key, path):
    local = f"data/gtfs/{key}.zip"
    if not os.path.exists(local):
        print(f"  downloading {path}", flush=True)
        urllib.request.urlretrieve(BASE + path, local + ".part")
        os.replace(local + ".part", local)
    return local


def reader(z, name):
    f = io.TextIOWrapper(z.open(name), encoding="utf-8-sig", newline="")
    r = csv.reader(f)
    head = [h.strip() for h in next(r)]
    return {h: i for i, h in enumerate(head)}, r


def rows(z, name):
    return csv.DictReader(io.TextIOWrapper(z.open(name), encoding="utf-8-sig", newline=""))


def calendars(z, key):
    """service_id -> (start, end, dow). calendar.txt first; calendar_dates.txt-only services best-effort."""
    names = set(z.namelist())
    cal = {}
    if "calendar.txt" in names:
        for c in rows(z, "calendar.txt"):
            c = {k.strip(): (v or "").strip() for k, v in c.items() if k}
            cal[c["service_id"]] = (c["start_date"], c["end_date"], "".join("1" if c.get(d) == "1" else "0" for d in DAYS))
    if "calendar_dates.txt" in names:
        dates = collections.defaultdict(list)
        for c in rows(z, "calendar_dates.txt"):
            sid, d, ex = c["service_id"].strip(), c["date"].strip(), c["exception_type"].strip()
            if sid not in cal and ex == "1":
                dates[sid].append(d)
        if dates:
            warn(f"{key}: {len(dates)} services only in calendar_dates.txt; deriving weekday mask + date range")
        for sid, ds in dates.items():
            ds.sort()
            dow = ["0"] * 7
            for d in ds:
                dow[datetime.date(int(d[:4]), int(d[4:6]), int(d[6:])).weekday()] = "1"
            cal[sid] = (ds[0], ds[-1], "".join(dow))
    return cal


class Index:
    def __init__(self):
        self.feeds, self.stops, self.cals, self.refs, self.pats = [], [], [], [], []
        self.cal_ix, self.ref_ix, self.pat_ix = {}, {}, {}

    def intern(self, table, ix, val):
        i = ix.get(val)
        if i is None:
            i = ix[val] = len(table)
            table.append(val)
        return i

    def add_feed(self, key, path, mode, city):
        t0 = time.time()
        z = zipfile.ZipFile(fetch(key, path))
        agency = next((a.get("agency_name", "").strip() for a in rows(z, "agency.txt")), "") if "agency.txt" in z.namelist() else ""
        stops = {}
        for s in rows(z, "stops.txt"):
            try:
                stops[s["stop_id"].strip()] = (round(float(s["stop_lat"]), 5), round(float(s["stop_lon"]), 5), s["stop_name"].strip())
            except (ValueError, TypeError, KeyError):
                pass  # no coordinates: still kept in sequences as -1 (like transit.py, never "near")
        cal = calendars(z, key)
        routes = {r["route_id"].strip(): (r.get("route_short_name") or r.get("route_long_name") or "").strip()
                  for r in rows(z, "routes.txt")}
        trips = {t["trip_id"].strip(): (t["service_id"].strip(), t["route_id"].strip()) for t in rows(z, "trips.txt")}

        h, rd = reader(z, "stop_times.txt")
        it, ia, idp, ist, isq = h["trip_id"], h["arrival_time"], h["departure_time"], h["stop_id"], h["stop_sequence"]
        itp = h.get("timepoint")
        times = collections.defaultdict(list)
        for r in rd:
            if len(r) <= max(it, ia, idp, ist, isq):
                continue
            tp = r[itp].strip() if itp is not None and itp < len(r) else ""
            times[r[it].strip()].append((int(float(r[isq])), r[ist].strip(), mins(r[ia]), mins(r[idp]), tp))

        # timepoint semantics (tnstc in transit.py): "0" = estimated time. Only trust it when the feed's
        # trip origins are mostly marked exact; feeds that set 0 everywhere (rail, tgsrtc) carry no signal.
        first_tp = collections.Counter(min(seq)[4] for seq in times.values())
        use_tp = mode != "train" and first_tp.get("1", 0) > first_tp.get("0", 0)

        feed_ix = len(self.feeds)
        self.feeds.append({"key": key, "agency": agency, "mode": mode, "city": city})
        local_stop = {}  # feed stop_id -> global index
        n_trips = skipped_cal = n_pats0 = 0
        n_pats0 = len(self.pats)
        for tid, seq in times.items():
            info = trips.get(tid)
            if info is None:
                continue
            c = cal.get(info[0])
            if c is None:
                skipped_cal += 1
                continue
            seq.sort(key=lambda r: r[0])
            base = next((t for r in seq for t in (r[2], r[3]) if t is not None), None)
            if base is None:
                continue
            sidx = []
            for r in seq:
                g = local_stop.get(r[1])
                if g is None:
                    s = stops.get(r[1])
                    if s is None:
                        g = -1
                    else:
                        g = local_stop[r[1]] = len(self.stops)
                        self.stops.append(list(s))
                sidx.append(g)
            arr = tuple(-1 if r[2] is None else r[2] - base for r in seq)
            dep = tuple(-1 if r[3] is None else r[3] - base for r in seq)
            approx = "".join("1" if r[4] == "0" else "0" for r in seq) if use_tp else ""
            if "1" not in approx:
                approx = ""
            pk = (feed_ix, tuple(sidx), arr, dep, approx)
            p = self.pat_ix.get(pk)
            if p is None:
                p = self.pat_ix[pk] = len(self.pats)
                self.pats.append([feed_ix, list(sidx), list(arr), list(dep), approx, []])
            ref = self.intern(self.refs, self.ref_ix, routes.get(info[1], ""))
            ci = self.intern(self.cals, self.cal_ix, c)
            self.pats[p][5].extend((base, ci, ref, tid))
            n_trips += 1
        if skipped_cal:
            warn(f"{key}: skipped {skipped_cal} trips with no calendar")
        stat = {"feed": key, "agency": agency, "trips": n_trips, "patterns": len(self.pats) - n_pats0,
                "stops": len(local_stop), "timepoint": use_tp, "sec": round(time.time() - t0, 1)}
        print("  ", stat, flush=True)
        return stat


def main():
    os.makedirs("data/gtfs", exist_ok=True)
    only = set(sys.argv[1:])
    idx, stats, skipped = Index(), [], []
    t0 = time.time()
    for key, (path, mode, city) in FEEDS.items():
        if only and key not in only:
            continue
        print(f"{key}:", flush=True)
        n = (len(idx.feeds), len(idx.stops), len(idx.pats))
        try:
            stats.append(idx.add_feed(key, path, mode, city))
        except Exception as e:  # skip broken/missing feeds, roll back partial state
            warn(f"{key}: skipped ({type(e).__name__}: {e})")
            skipped.append(key)
            del idx.feeds[n[0]:], idx.stops[n[1]:], idx.pats[n[2]:]
            idx.pat_ix = {k: v for k, v in idx.pat_ix.items() if v < n[2]}
    out = {"v": 1, "built": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds"),
           "feeds": idx.feeds, "stops": idx.stops, "cals": [list(c) for c in idx.cals], "refs": idx.refs,
           "pats": idx.pats}
    raw = json.dumps(out, separators=(",", ":"), ensure_ascii=False).encode()
    with open(OUT + ".part", "wb") as f:
        f.write(gzip.compress(raw, 6))
    os.replace(OUT + ".part", OUT)
    print(f"\n{'feed':16} {'trips':>8} {'patterns':>9} {'stops':>7}  agency")
    for s in stats:
        print(f"{s['feed']:16} {s['trips']:>8} {s['patterns']:>9} {s['stops']:>7}  {s['agency']}")
    if skipped:
        print("skipped:", ", ".join(skipped))
    print(f"total: {sum(s['trips'] for s in stats)} trips, {len(idx.pats)} patterns, {len(idx.stops)} stops; "
          f"json {len(raw) / 1e6:.1f} MB, gz {os.path.getsize(OUT) / 1e6:.1f} MB; {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
