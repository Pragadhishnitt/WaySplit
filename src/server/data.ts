import curated from "../../data/curated.json";
import extras from "../../data/extras.json";
import roads from "../../data/roads.json";
import sourced from "../../data/sourced.json";
import transit from "../../data/transit.json";
import type { Leg, Option, Plan, Service, Stop } from "../types";
import { foodStops, geocode, passes, roadOptions, sightHours, type Place } from "./geo";
import { feedLabel, findServices } from "./transit";

type RoadOption = { id: string; mode: "car" | "cab"; label: string; hits: string[]; km: number; hwyMin: number; cityMin: number;
  line: [number, number][] };
type RoadLeg = { from: [number, number]; to: [number, number]; options: RoadOption[]; stops: Stop[] };
type Curated = { name: string; lat: number; lon: number; veg: Stop["veg"]; toilets: boolean };

export const ROADS = roads as unknown as Record<string, RoadLeg>;
const TRANSIT = transit as unknown as Record<string, { bus: Service[]; train: Service[] }>;
const EXTRAS = extras as any;
export const SOURCED = sourced as any;
const CURATED = curated as unknown as Curated[];

export type TripLegIn = { from: string; to: string; day: number; earliest: string; arriveBy?: string; visit?: { name: string; needMin?: number } };
export type TripIn = { startDate: string; ownCar: boolean; avoid?: string[]; legs: TripLegIn[] };

export const key = (s: string) => s.trim().toLowerCase().replace(/^pondicherry$/, "puducherry").replace(/^mahabalipuram$/, "mamallapuram");
const mins = (t: string | undefined) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(t ?? "").trim());
  return m ? +m[1] * 60 + +m[2] : null;
};
const rad = (d: number) => (d * Math.PI) / 180;
const km = (a: [number, number], b: [number, number]) => {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
};

export class PlanError extends Error { constructor(msg: string, public status = 400) { super(msg); } }

export function validTrip(body: any): TripIn {
  if (!body || typeof body !== "object") throw new PlanError("Send a trip object.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(body.startDate ?? ""))) throw new PlanError("startDate must be YYYY-MM-DD.");
  if (!Array.isArray(body.legs) || !body.legs.length || body.legs.length > 8) throw new PlanError("Send 1 to 8 legs.");
  for (const [i, l] of body.legs.entries()) if (!String(l?.from ?? "").trim() || !String(l?.to ?? "").trim()) throw new PlanError(`Leg ${i + 1} needs a from and a to place.`);
  return body as TripIn;
}

/** Curated stops get `on` entries for every option line they sit within 400 m of. */
function curatedOn(r: RoadLeg): Stop[] {
  return CURATED.flatMap((c, i) => {
    const on: Stop["on"] = {};
    for (const o of r.options) {
      let run = 0, best = { d: Infinity, at: 0 };
      o.line.forEach(([lon, lat], j) => {
        if (j) run += km([o.line[j - 1][1], o.line[j - 1][0]], [lat, lon]);
        const d = km([lat, lon], [c.lat, c.lon]);
        if (d < best.d) best = { d, at: run };
      });
      if (best.d <= 0.4) on[o.id] = { atKm: Math.round(best.at * 10) / 10, detourMin: Math.round((2 * best.d / 20) * 60 + 3) };
    }
    return Object.keys(on).length ? [{ id: `cur-${i}`, name: c.name, lat: c.lat, lon: c.lon, veg: c.veg, toilets: c.toilets, source: "curated" as const, on }] : [];
  });
}

const TNSTC_UD_PAISE_PER_KM = 100; // official Ultra Deluxe rate, http://www.arasubus.tn.gov.in/fare.php (sourced.ts)
const PLACE_OF: Record<string, Place> = {};
for (const [pair, r] of Object.entries(ROADS)) {
  const [a, b] = pair.split(">");
  PLACE_OF[a] = { name: a, display: a, lat: r.from[0], lon: r.from[1], radiusKm: 6 };
  PLACE_OF[b] = { name: b, display: b, lat: r.to[0], lon: r.to[1], radiusKm: 6 };
}
async function place(name: string): Promise<Place> {
  const p = PLACE_OF[key(name)] ?? await geocode(name).catch(() => null);
  if (!p) throw new PlanError(`Couldn't find “${name}” on the map. Try the town's name as it appears on maps.`, 404);
  return p;
}
const fuel = () => SOURCED.fuel?.petrolPerLitre ?? null;
function roadCost(o: { mode: "car" | "cab"; km: number }, toll: number | null) {
  const f = fuel();
  const vehicleCost = o.mode === "car" ? Math.round((o.km / EXTRAS.car.kmPerLitre) * (f ?? EXTRAS.car.fuelPerLitre) + (toll ?? 0))
    : Math.round(o.km * EXTRAS.cab.perKm + (toll ?? 0));
  const tollText = toll != null ? `+ ₹${toll} tolls` : "tolls unknown";
  const costNote = o.mode === "car"
    ? `fuel ${f != null ? `₹${f}/l Chennai (${SOURCED.fuel.asOf})` : "assumed price"} at ${EXTRAS.car.kmPerLitre} km/l ${tollText}`
    : `est. ₹${EXTRAS.cab.perKm}/km ${tollText}`;
  return { vehicleCost, costNote, seats: o.mode === "car" ? EXTRAS.car.seats : EXTRAS.cab.seats };
}

export async function buildPlan(trip: TripIn, opts: { stops?: boolean } = {}): Promise<Plan> {
  const avoid = (trip.avoid ?? []).map((s) => String(s).toLowerCase());
  // Areas to dodge, found on the map once per plan.
  const needsLookup = trip.legs.some(l => !ROADS[key(l.from) + ">" + key(l.to)]);
  const avoidAt = (await Promise.all((needsLookup ? avoid : []).map(async (n) => [n, await geocode(n).catch(() => null)] as const)))
    .filter(([, p]) => p) as [string, Place][];
  const legs: Leg[] = await Promise.all(trip.legs.map(async (l, i) => {
    const a = key(l.from), b = key(l.to), pair = `${a}>${b}`;
    const earliest = mins(l.earliest);
    if (earliest == null) throw new PlanError(`Leg ${i + 1}: earliest must be HH:MM.`);
    const [A, B] = await Promise.all([place(l.from), place(l.to)]);
    const legacy = ROADS[pair];
    const options: Option[] = [];
    let stops: Stop[] = [];
    let stopsNote = "";

    /* road: checked offline data for the original pairs, live OSRM + Overpass for the rest */
    if (legacy) {
      const toll: number | null = SOURCED.tolls?.[pair]?.car ?? null;
      for (const [n, o] of legacy.options.entries()) {
        if (o.mode === "car" && !trip.ownCar) continue;
        // Sourced tolls describe the primary road, which the cab and the Maduravoyal option share.
        const tollHere = n === 0 || o.mode === "cab" || o.id === "car-maduravoyal" ? toll : null;
        options.push({ id: o.id, mode: o.mode, label: o.label, hits: o.hits, line: o.line, hwyMin: o.hwyMin, cityMin: o.cityMin, km: o.km, ...roadCost(o, tollHere) });
      }
      stops = [...legacy.stops, ...curatedOn(legacy)];
    } else {
      const road = await roadOptions(A, B).catch(() => []);
      for (const o of road) {
        if (o.mode === "car" && !trip.ownCar) continue;
        const hits = avoidAt.filter(([, p]) => passes(o.line, p, Math.max(1.2, Math.min(3, p.radiusKm)))).map(([n]) => n);
        options.push({ ...o, hits, ...roadCost(o, null) });
      }
      if (road.length && opts.stops !== false) {
        // Wait at most 8 s; a slow lookup keeps running and fills the cache for next time.
        const found = await Promise.race([foodStops(road, [A, B]), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
        if (!found) stopsNote = "Food stops are still loading from OpenStreetMap. Open this trip again in a minute.";
        else if (!found.ok) stopsNote = "OpenStreetMap is not answering right now, so there are no food stops for this leg.";
        else stops = found.stops.filter((s) => options.some((o) => s.on[o.id]));
      }
    }

    /* public transport: direct services from the timetable index */
    const t = TRANSIT[pair] ?? findServices({ lat: A.lat, lon: A.lon, radiusKm: A.radiusKm }, { lat: B.lat, lon: B.lon, radiusKm: B.radiusKm });
    const roadKm = options.find((o) => o.km)?.km ?? null;
    for (const mode of ["bus", "train"] as const) {
      const services = t?.[mode] ?? [];
      if (!services.length) continue;
      const feeds = [...new Set(services.map((s) => s.feed))];
      const f = SOURCED.fares?.[pair]?.[mode];
      // Away from the sourced pairs, only TNSTC buses get a fare: its official per-km rate times road distance.
      const est = mode === "bus" && !f && feeds.length === 1 && feeds[0] === "tnstc" && roadKm ? Math.round((roadKm * TNSTC_UD_PAISE_PER_KM) / 100) : null;
      const fare = f?.amount ?? est;
      const costNote = fare == null ? "fare not in our data"
        : mode === "bus" ? "est. from TNSTC per-km rate, not a ticket price" : "from: cheapest 2S fare on this route";
      const label = mode === "train" ? "Train (Indian Railways)"
        : feeds.length === 1 ? `${feedLabel(feeds[0])} bus` : `State bus (${feeds.map(feedLabel).join(", ")})`;
      options.push({ id: mode, mode, hits: [], fare, services, costNote, label, line: [[A.lon, A.lat], [B.lon, B.lat]] });
    }
    if (!options.length) throw new PlanError(`No road route or direct bus or train found for ${l.from} to ${l.to}.`, 404);

    /* the sight to see at the destination: from the request (tours) or the checked list */
    let visit: Leg["visit"] = null;
    const want = l.visit && typeof l.visit.name === "string" ? l.visit : null;
    if (want) {
      const h = await sightHours(want.name, B).catch(() => ({ closeMin: null }));
      const need = Math.min(480, Math.max(30, Math.round(Number(want.needMin) || 90)));
      visit = { name: h.closeMin != null ? want.name : `${want.name} (hours unknown)`, needMin: need, closeMin: h.closeMin ?? 1440 };
    } else if (EXTRAS.sights?.[b]) {
      const sight = EXTRAS.sights[b];
      visit = { name: SOURCED.sights?.[b]?.closeMin != null ? sight.name : `${sight.name} (hours unverified)`, needMin: sight.needMin,
        closeMin: SOURCED.sights?.[b]?.closeMin ?? sight.closeMin };
    }
    return { id: `l${i + 1}`, from: l.from, to: l.to, day: Math.max(1, Math.round(Number(l.day) || 1)), earliest, arriveBy: mins(l.arriveBy), visit, options, stops,
      ...(stopsNote ? { stopsNote } : {}) };
  }));
  return { startDate: trip.startDate, ownCar: !!trip.ownCar, avoid, legs };
}
