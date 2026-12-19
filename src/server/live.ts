import fs from "node:fs";
import path from "node:path";
import type { Overlay, Plan } from "../types";
import { buildPlan, key, ROADS, type TripIn } from "./data";

const DAY = 1440;
const SHORT_KM = 60;
const MTC = "https://maps.reclaim.city/mapsv2/rt/";
export const NONE: Overlay = { mode: "none", asOf: "", nowAbs: -99999, road: {}, delays: {} };

/** Minutes since startDate 00:00 in India time (UTC+5:30, no DST). */
export function nowAbsFor(startDate: string, now = Date.now()) {
  return Math.floor((now - Date.parse(`${startDate}T00:00:00+05:30`)) / 60000);
}
const hhmm = (abs: number) => {
  const x = ((abs % DAY) + DAY) % DAY;
  return `${String(Math.floor(x / 60)).padStart(2, "0")}:${String(x % 60).padStart(2, "0")}`;
};
const pairOf = (l: { from: string; to: string }) => `${key(l.from)}>${key(l.to)}`;
const shortLeg = (pair: string) => {
  const r = ROADS[pair];
  return !!r && Math.min(...r.options.map((o) => o.km)) <= SHORT_KM;
};

// Each upstream answer is cached for 30 seconds.
const cache = new Map<string, { at: number; data: unknown }>();
async function cached<T>(url: string, init?: RequestInit): Promise<T> {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 30_000) return hit.data as T;
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(8000), cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  const data = await res.json();
  cache.set(url, { at: Date.now(), data });
  return data as T;
}

async function tomtomMinutes(from: [number, number], to: [number, number]) {
  const k = process.env.TOMTOM_KEY;
  if (!k) return null;
  const url = `https://api.tomtom.com/routing/1/calculateRoute/${from.join(",")}:${to.join(",")}/json?traffic=true&travelMode=car&key=${k}`;
  const j: any = await cached(url);
  const s = j?.routes?.[0]?.summary?.travelTimeInSeconds;
  return typeof s === "number" ? Math.round(s / 60) : null;
}

type TripUpdates = { entity?: { tripUpdate?: { trip?: { tripId?: string }; stopTimeUpdate?: { arrival?: { delay?: number }; departure?: { delay?: number } }[] } }[] };
async function mtcDelays(): Promise<Map<string, number> | null> {
  const status: any = await cached(`${MTC}status.json`);
  // Stale feed: return no delays rather than old ones.
  if (!status?.ok || Date.now() / 1000 - Number(status.generated) > 300) return null;
  const tu = await cached<TripUpdates>(`${MTC}trip_updates.json`);
  const out = new Map<string, number>();
  for (const e of tu.entity ?? []) {
    const id = e.tripUpdate?.trip?.tripId, u = e.tripUpdate?.stopTimeUpdate?.[0];
    const d = u?.departure?.delay ?? u?.arrival?.delay;
    if (id && typeof d === "number") out.set(id, Math.round(d / 60));
  }
  return out;
}

/** Real upstream calls for the eligible legs of `plan`, keyed "legId/optionId". */
export async function liveFor(trip: TripIn, plan: Plan = buildPlan(trip), now = Date.now()): Promise<Overlay> {
  const nowAbs = nowAbsFor(plan.startDate, now);
  const today = Math.floor(nowAbs / DAY) + 1; // trip day number that is today in India
  const legs = plan.legs.filter((l, i) => l.day === today && shortLeg(pairOf(trip.legs[i])));
  if (!legs.length) return NONE;
  const road: Overlay["road"] = {}, delays: Overlay["delays"] = {};
  const mtc = legs.some((l) => l.options.some((o) => o.services?.some((s) => s.feed === "mtc")))
    ? await mtcDelays().catch(() => null) : null;
  for (const l of legs) {
    const r = ROADS[pairOf(trip.legs[plan.legs.indexOf(l)])];
    for (const o of l.options) {
      if (o.mode === "car" || o.mode === "cab") {
        const m = await tomtomMinutes(r.from, r.to).catch(() => null);
        if (m != null) road[`${l.id}/${o.id}`] = m;
      } else if (mtc) {
        const base = (l.day - 1) * DAY;
        const soon = (o.services ?? []).filter((s) => s.feed === "mtc" && base + s.dep >= nowAbs - 60 && base + s.dep <= nowAbs + 180);
        const found = soon.flatMap((s) => (mtc.has(s.trip) ? [{ trip: s.trip, delayMin: mtc.get(s.trip)! }] : []));
        if (found.length) delays[`${l.id}/${o.id}`] = found;
      }
    }
  }
  if (!Object.keys(road).length && !Object.keys(delays).length) return { ...NONE, nowAbs };
  return { mode: "live", asOf: hhmm(nowAbs), nowAbs, road, delays };
}

/** One real capture, stored by place pair so it can be replayed for any trip. Never shown as live. */
export type Sample = { capturedAt: string; minuteOfDay: number; pairs: Record<string, { road: Record<string, number>; delays: Record<string, { trip: string; delayMin: number }[]> }> };
const SAMPLE = path.join(process.cwd(), "data/live-sample.json");

export function recordedFor(trip: TripIn, plan: Plan = buildPlan(trip)): Overlay {
  if (!fs.existsSync(SAMPLE)) return NONE;
  const s: Sample = JSON.parse(fs.readFileSync(SAMPLE, "utf8"));
  const road: Overlay["road"] = {}, delays: Overlay["delays"] = {};
  let day = 0;
  plan.legs.forEach((l, i) => {
    const pair = pairOf(trip.legs[i]), p = s.pairs[pair];
    if (!p || !shortLeg(pair) || (day && l.day !== day)) return; // one capture describes one day
    day = l.day;
    for (const [opt, m] of Object.entries(p.road)) if (l.options.some((o) => o.id === opt)) road[`${l.id}/${opt}`] = m;
    for (const [opt, d] of Object.entries(p.delays)) if (l.options.some((o) => o.id === opt)) delays[`${l.id}/${opt}`] = d;
  });
  if (!day) return NONE;
  const nowAbs = (day - 1) * DAY + s.minuteOfDay;
  return { mode: "recorded", asOf: `${s.capturedAt.slice(0, 10)} ${hhmm(s.minuteOfDay)}`, nowAbs, road, delays };
}
