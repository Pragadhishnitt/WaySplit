import type { Leg, Mode, Option, Overlay, Person, Plan, Service, Stop } from "./types";

const DAY = 1440;
// Minutes between legs. Public transport gets longer: the next bus may leave from another terminus.
const CONNECT_ROAD = 20, CONNECT_PUBLIC = 60;
// Live traffic only describes now. Outside this window of the departure time, fall back to typical times.
const LIVE_WINDOW = 90;
export const hhmm = (m: number) => {
  const x = ((Math.round(m) % DAY) + DAY) % DAY;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
/** Time-of-day heuristic. NOT live traffic. */
export const cityFactor = (m: number) =>
  m >= 450 && m < 630 ? 1.5 : m >= 990 && m < 1260 ? 1.6 : m >= 630 && m < 990 ? 1.2 : 1;
const ok = (p: any): p is Plan => !!p && !!p.startDate && Array.isArray(p.legs) && p.legs.length > 0;
const dayOf = (abs: number) => Math.floor(abs / DAY) + 1;

function runsOn(s: Service, startDate: string, dayIndex: number) {
  const d = new Date(`${startDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dayIndex);
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, "");
  return ymd >= s.start && ymd <= s.end && s.dow[(d.getUTCDay() + 6) % 7] === "1";
}
/** Earliest-arriving departure at or after `ready`, today or else tomorrow. */
function nextService(list: Service[], startDate: string, ready: number, late: (s: Service, k: number) => number) {
  const first = Math.floor(ready / DAY);
  for (let k = first; k <= first + 1; k++) {
    const found = list.filter((s) => k * DAY + s.dep + late(s, k) >= ready && runsOn(s, startDate, k))
      .map((s) => ({ s, dep: k * DAY + s.dep + late(s, k), arr: k * DAY + s.dep + late(s, k) + s.dur }))
      .sort((a, b) => a.arr - b.arr)[0];
    if (found) return found;
  }
  return null;
}

function evaluate(plan: Plan, live: Overlay | null, leg: Leg, o: Option, heads: number, start: number, free: number | null,
  carHere: boolean, dodge: boolean, stopId: string, haltMins: number) {
  const hits = o.hits.filter((h) => plan.avoid.includes(h));
  let why = "";
  if (o.mode === "car" && !carHere) why = "your car is not here";
  else if (o.mode === "car" && heads > (o.seats ?? 4)) why = "not enough seats";
  else if (dodge && hits.length) why = `passes ${hits.join(", ")}`;
  const road = o.mode === "car" || o.mode === "cab";
  const ready = Math.max(start, free == null ? 0 : free + (road ? CONNECT_ROAD : CONNECT_PUBLIC));
  let dep: number | null = null, arr: number | null = null, ref = "", approx = false, halt = 0, boardAt = "", alightAt = "", basis = "typical", delayMin = 0;
  const key = `${leg.id}/${o.id}`;
  if (road) {
    const stop = leg.stops.find((s) => s.id === stopId)?.on[o.id];
    const hwy = o.hwyMin ?? 0;
    dep = ready;
    halt = stop ? Math.round(stop.detourMin) + haltMins : 0;
    const lm = live?.road?.[key];
    const fresh = lm != null && Math.abs(ready - live!.nowAbs) <= LIVE_WINDOW;
    if (fresh) {
      basis = "live";
      const explicitDelay = live?.trafficDelay?.[key];
      const baseMin = hwy + (o.cityMin ?? 0);
      delayMin = explicitDelay != null ? explicitDelay : Math.max(0, lm! - baseMin);
    } else {
      const city = Math.round((o.cityMin ?? 0) * cityFactor((ready + hwy) % DAY));
      delayMin = Math.max(0, city - (o.cityMin ?? 0));
    }
    arr = ready + (fresh ? lm! : hwy + Math.round((o.cityMin ?? 0) * cityFactor((ready + hwy) % DAY))) + halt;
  } else {
    const today = live ? Math.floor(live.nowAbs / DAY) : -1, delays = live?.delays?.[key] ?? [];
    const late = (s: Service, k: number) => (k === today ? delays.find((d) => d.trip === s.trip)?.delayMin ?? 0 : 0);
    const n = nextService(o.services ?? [], plan.startDate, ready, late);
    if (n) {
      dep = n.dep; arr = n.arr; ref = n.s.ref; approx = n.s.approx; boardAt = n.s.from; alightAt = n.s.to;
      const k = Math.floor(n.dep / DAY);
      delayMin = late(n.s, k); basis = k === today && delays.some((d) => d.trip === n.s.trip) ? "live" : "timetable";
    }
    else why = why || "no service found on this date";
  }
  const perHead = road
    ? o.vehicleCost == null ? null : Math.ceil((o.vehicleCost * Math.ceil(heads / (o.seats ?? 4))) / heads)
    : o.fare ?? null;
  return { id: o.id, mode: o.mode, label: o.label, ref, approx, basis, delayMin, perHead, blocked: why !== "", why, dep, arr, halt, boardAt, alightAt };
}

export function timeline(plan: any, live: Overlay | null, people: Person[], picks: Record<string, string>, halts: Record<string, string>,
  haltMins: number, shift: number, dodge: boolean) {
  if (!ok(plan)) return [];
  const heads = Math.max(1, people?.length ?? 1);
  let free: number | null = null, carHere = plan.ownCar;
  return plan.legs.map((leg) => {
    const start = (leg.day - 1) * DAY + leg.earliest + shift;
    const stopId = halts?.[leg.id] ?? "";
    const all = leg.options.map((o) => evaluate(plan, live, leg, o, heads, start, free, carHere, dodge, stopId, haltMins));
    const open = all.filter((o) => !o.blocked && o.arr != null);
    // Default: your own car if it can go, else the earliest arrival. A halt never changes the default.
    const best = [...open].sort((a, b) => Number(b.mode === "car") - Number(a.mode === "car")
      || (a.arr! - a.halt) - (b.arr! - b.halt) || (a.perHead ?? 1e9) - (b.perHead ?? 1e9))[0];
    const chosen = open.find((o) => o.id === picks?.[leg.id]) ?? best ?? null;
    let visitNote = "", used = 0;
    if (chosen && leg.visit) {
      const v = leg.visit, left = v.closeMin - (chosen.arr! % DAY);
      used = Math.max(0, Math.min(v.needMin, left));
      visitNote = left >= v.needMin ? `Full visit: ${v.name}`
        : left > 0 ? `Only ${left} min at ${v.name}` : `${v.name} is closed when you arrive`;
    }
    free = chosen ? chosen.arr! + used : Math.max(start, free ?? 0);
    carHere = carHere && chosen?.mode === "car";
    const due = leg.arriveBy == null ? null : (leg.day - 1) * DAY + leg.arriveBy;
    const lateBy = chosen && due != null ? Math.max(0, chosen.arr! - due) : 0;
    const fastestOpen = [...open].sort((a, b) => a.arr! - b.arr!)[0] ?? null;
    const unrealisticArriveBy = due != null && !!fastestOpen && fastestOpen.arr! > due;
    const fastestArriveText = fastestOpen ? hhmm(fastestOpen.arr!) : "";
    const heavyTraffic = !!chosen && (chosen.mode === "car" || chosen.mode === "cab") && chosen.delayMin >= 15;
    const betterAlt = heavyTraffic
      ? open.find((o) => o.id !== chosen!.id && (o.arr! - o.halt) < (chosen!.arr! - chosen!.halt))
        ?? open.find((o) => o.id !== chosen!.id && o.delayMin < chosen!.delayMin)
      : null;
    const dodgeAdvice = heavyTraffic
      ? betterAlt
        ? `Heavy traffic (+${chosen!.delayMin} min) — better to dodge via ${betterAlt.label} (${hhmm(betterAlt.arr!)})`
        : `Heavy traffic (+${chosen!.delayMin} min) — consider dodging or shifting start`
      : "";
    const clock = chosen ? chosen.arr! % DAY : 0;
    return {
      id: leg.id, from: leg.from, to: leg.to, day: leg.day, gap: !chosen,
      picked: chosen?.id ?? "", mode: chosen?.mode ?? "", basis: chosen?.basis ?? "", delayMin: chosen?.delayMin ?? 0,
      departText: chosen ? hhmm(chosen.dep!) : "", arriveText: chosen ? hhmm(chosen.arr!) : "",
      departDay: chosen ? dayOf(chosen.dep!) : leg.day, arriveDay: chosen ? dayOf(chosen.arr!) : leg.day,
      slipped: !!chosen && dayOf(chosen.dep!) > leg.day, lateBy,
      unrealisticArriveBy, fastestArriveText, dodgeAdvice,
      night: !!chosen && (clock >= 21 * 60 || clock < 5 * 60),
      visitNote, visitShort: !!leg.visit && !!chosen && used < leg.visit.needMin,
      perHead: chosen?.perHead ?? null,
      missing: (["cab", "bus", "train"] as Mode[]).filter((m) => !leg.options.some((o) => o.mode === m)),
      options: all.map(({ dep, arr, halt, ...o }) => ({ ...o, selected: o.id === chosen?.id,
        departText: dep == null ? "" : hhmm(dep), arriveText: arr == null ? "" : hhmm(arr),
        arriveDay: arr == null ? null : dayOf(arr), durationMin: dep == null ? null : arr! - dep })),
    };
  });
}
export type Row = ReturnType<typeof timeline>[number];
const trouble = (l: Row) => l.gap || l.slipped || l.lateBy > 0 || l.visitShort;

export function activeLeg(rows: Row[], wanted: string) {
  if (!rows?.length) return "";
  return (rows.find((l) => l.id === wanted) ?? rows.find(trouble) ?? rows[0]).id;
}
export function totals(rows: Row[], live: Overlay | null = null) {
  if (!rows?.length) return null;
  const last = rows[rows.length - 1];
  return { perHead: rows.reduce((n, l) => n + (l.perHead ?? 0), 0),
    unknownFares: rows.filter((l) => !l.gap && l.perHead == null).length,
    problems: rows.filter(trouble).length, legs: rows.length,
    liveLegs: rows.filter((l) => l.basis === "live").length, liveAsOf: live && live.mode !== "none" ? live.asOf : "", liveMode: live?.mode ?? "none",
    endsText: last.gap ? "" : `Day ${last.arriveDay}, ${last.arriveText}` };
}
function verdict(s: Stop, p: Person) {
  if (p.diet === "any" || s.veg === "only") return "yes";
  if (s.veg === "yes") return p.diet === "strict-veg" ? "maybe" : "yes";
  return s.veg === "no" ? "no" : "unknown";
}
export function stopFit(plan: any, rows: Row[], legId: string, people: Person[], maxDetour: number,
  strictOnly: boolean, needToilet = false) {
  const row = rows?.find((l) => l.id === legId);
  if (!ok(plan) || !row || (row.mode !== "car" && row.mode !== "cab")) return [];
  return plan.legs.find((l) => l.id === legId)!.stops
    .filter((s) => s.on[row.picked] && s.on[row.picked].detourMin <= maxDetour)
    .map((s) => {
      const cells = (people ?? []).map((p) => ({ name: p.name, fit: verdict(s, p) }));
      const veto = (strictOnly && (people ?? []).some((p, i) => p.diet === "strict-veg" && cells[i].fit !== "yes"))
        || (needToilet && !s.toilets);
      return { id: s.id, name: s.name, detourMin: Math.round(s.on[row.picked].detourMin),
        atKm: Math.round(s.on[row.picked].atKm), source: s.source, toilets: s.toilets, veto, cells };
    })
    .sort((a, b) => Number(a.veto) - Number(b.veto) || a.detourMin - b.detourMin)
    .slice(0, 6);
}
export function mapsUrl(plan: any, rows: Row[], legId: string, halts: Record<string, string>) {
  const row = rows?.find((l) => l.id === legId);
  if (!ok(plan) || !row) return "";
  const leg = plan.legs.find((l) => l.id === legId)!;
  const o = leg.options.find((x) => x.id === row.picked);
  const transit = o?.mode === "bus" || o?.mode === "train";
  const q = new URLSearchParams({ api: "1", origin: leg.from, destination: leg.to,
    travelmode: transit ? "transit" : "driving" });
  if (o && !transit && o.line?.length) {
    // Mobile browsers honour at most 3 waypoints: 2 to hold the road, 1 halt.
    const pts = [0.45, 0.75].map((f) => {
      const [lon, lat] = o.line![Math.floor(o.line!.length * f)];
      return { at: (o.km ?? 0) * f, q: `${lat},${lon}` };
    });
    const s = leg.stops.find((x) => x.id === halts?.[legId]);
    if (s?.on[o.id]) pts.push({ at: s.on[o.id].atKm, q: `${s.lat},${s.lon}` });
    q.set("waypoints", pts.sort((a, b) => a.at - b.at).map((p) => p.q).join("|"));
  }
  return `https://www.google.com/maps/dir/?${q}`;
}
