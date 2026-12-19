import curated from "../../data/curated.json";
import extras from "../../data/extras.json";
import roads from "../../data/roads.json";
import transit from "../../data/transit.json";
import type { Leg, Option, Plan, Service, Stop } from "../types";

type RoadOption = { id: string; mode: "car" | "cab"; label: string; hits: string[]; km: number; hwyMin: number; cityMin: number;
  line: [number, number][] };
type RoadLeg = { from: [number, number]; to: [number, number]; options: RoadOption[]; stops: Stop[] };
type Curated = { name: string; lat: number; lon: number; veg: Stop["veg"]; toilets: boolean };

export const ROADS = roads as unknown as Record<string, RoadLeg>;
const TRANSIT = transit as unknown as Record<string, { bus: Service[]; train: Service[] }>;
const EXTRAS = extras as any;
const CURATED = curated as unknown as Curated[];

export type TripLegIn = { from: string; to: string; day: number; earliest: string; arriveBy?: string };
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
  if (!Array.isArray(body.legs) || !body.legs.length || body.legs.length > 6) throw new PlanError("Send 1 to 6 legs.");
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

export function buildPlan(trip: TripIn): Plan {
  const legs: Leg[] = trip.legs.map((l, i) => {
    const a = key(l.from), b = key(l.to), pair = `${a}>${b}`;
    const r = ROADS[pair], t = TRANSIT[pair];
    if (!r && !t) throw new PlanError(`We have no data for ${l.from} to ${l.to}. Supported: Vellore to Chennai, Chennai to Mamallapuram, Mamallapuram to Puducherry, Chennai to Puducherry.`, 404);
    const earliest = mins(l.earliest);
    if (earliest == null) throw new PlanError(`Leg ${i + 1}: earliest must be HH:MM.`);
    const options: Option[] = [];
    for (const o of r?.options ?? []) {
      if (o.mode === "car" && !trip.ownCar) continue;
      const toll = EXTRAS.tolls?.[pair] ?? 0;
      const vehicleCost = o.mode === "car"
        ? Math.round((o.km / EXTRAS.car.kmPerLitre) * EXTRAS.car.fuelPerLitre + toll)
        : Math.round(o.km * EXTRAS.cab.perKm);
      options.push({ id: o.id, mode: o.mode, label: o.label, hits: o.hits, line: o.line, hwyMin: o.hwyMin, cityMin: o.cityMin,
        km: o.km, vehicleCost, seats: o.mode === "car" ? EXTRAS.car.seats : EXTRAS.cab.seats });
    }
    for (const mode of ["bus", "train"] as const) {
      const services = t?.[mode] ?? [];
      if (!services.length) continue;
      const city = services.every((s) => s.feed === "mtc");
      options.push({ id: mode, mode, hits: [], fare: EXTRAS.fares?.[pair]?.[mode] ?? null, services,
        label: mode === "train" ? "Train (Indian Railways)" : city ? "Chennai city bus (MTC)" : "TNSTC bus",
        line: r ? [[r.from[1], r.from[0]], [r.to[1], r.to[0]]] : undefined });
    }
    const sight = EXTRAS.sights?.[b];
    return { id: `l${i + 1}`, from: l.from, to: l.to, day: Math.max(1, Math.round(Number(l.day) || 1)), earliest,
      arriveBy: mins(l.arriveBy), visit: sight ? { name: sight.name, needMin: sight.needMin, closeMin: sight.closeMin } : null,
      options, stops: r ? [...r.stops, ...curatedOn(r)] : [] };
  });
  return { startDate: trip.startDate, ownCar: !!trip.ownCar, avoid: (trip.avoid ?? []).map((s) => String(s).toLowerCase()), legs };
}
