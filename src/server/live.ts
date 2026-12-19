import fs from "node:fs";
import path from "node:path";
import type { Overlay, Plan } from "../types";
import { key, type TripIn } from "./data";

const DAY = 1440;
const SHORT_KM = 350;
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
type PlanLeg = Plan["legs"][number];
const roadKm = (l: PlanLeg) => Math.min(...l.options.filter((o) => o.km != null).map((o) => o.km!));
const shortLeg = (l: PlanLeg) => roadKm(l) <= SHORT_KM;
/** Saved endpoints of a leg's road, as [lat, lon]. */
function ends(l: PlanLeg): [[number, number], [number, number]] | null {
  const line = l.options.find((o) => (o.mode === "car" || o.mode === "cab") && o.line?.length)?.line;
  return line ? [[line[0][1], line[0][0]], [line[line.length - 1][1], line[line.length - 1][0]]] : null;
}

// Each MTC feed answer is cached for 30 seconds.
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

/* TomTom free tier: 2,500 non-tile requests a day. Spend it carefully:
 * one shared answer per route for 5 minutes (car and cab share a road), in-flight calls de-duplicated,
 * and a hard daily cap kept on disk so restarts don't reset it. Past the cap the screen shows typical times. */
const TT_TTL = 5 * 60_000;
const TT_DAILY_CAP = Number(process.env.TOMTOM_DAILY_CAP ?? 2000);
const TT_USAGE = path.join(process.cwd(), "data/.tomtom-usage.json");
const ttCache = new Map<string, { at: number; data: { min: number; delayMin: number } | null }>();
const ttFlight = new Map<string, Promise<{ min: number; delayMin: number } | null>>();
const istDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
function spend(): boolean {
  let u = { day: istDay(), calls: 0 };
  try { const x = JSON.parse(fs.readFileSync(TT_USAGE, "utf8")); if (x.day === u.day) u = x; } catch { /* first call today */ }
  if (u.calls >= TT_DAILY_CAP) return false;
  u.calls++;
  try { fs.writeFileSync(TT_USAGE, JSON.stringify(u)); } catch { /* read-only disk: cap still holds per process */ }
  return true;
}
export function tomtomUsage() {
  try { const x = JSON.parse(fs.readFileSync(TT_USAGE, "utf8")); return x.day === istDay() ? { ...x, cap: TT_DAILY_CAP } : { day: istDay(), calls: 0, cap: TT_DAILY_CAP }; }
  catch { return { day: istDay(), calls: 0, cap: TT_DAILY_CAP }; }
}
async function tomtomMinutes(from: [number, number], to: [number, number]) {
  const k = process.env.TOMTOM_KEY ?? process.env.TOMTOM_API_KEY;
  if (!k) return null;
  const route = `${from.join(",")}:${to.join(",")}`;
  const hit = ttCache.get(route);
  if (hit && Date.now() - hit.at < TT_TTL) return hit.data;
  if (ttFlight.has(route)) return ttFlight.get(route)!;
  const p = (async () => {
    if (!spend()) return hit?.data ?? null; // over budget: keep the last answer if any, else typical
    const res = await fetch(`https://api.tomtom.com/routing/1/calculateRoute/${route}/json?traffic=true&travelMode=car&key=${k}`,
      { signal: AbortSignal.timeout(8000), cache: "no-store" });
    if (!res.ok) throw new Error(`TomTom ${res.status}`);
    const sum = ((await res.json()) as any)?.routes?.[0]?.summary;
    const min = typeof sum?.travelTimeInSeconds === "number" ? Math.round(sum.travelTimeInSeconds / 60) : null;
    const delayMin = typeof sum?.trafficDelayInSeconds === "number" ? Math.round(sum.trafficDelayInSeconds / 60) : 0;
    const data = min != null ? { min, delayMin } : null;
    ttCache.set(route, { at: Date.now(), data });
    return data;
  })().finally(() => ttFlight.delete(route));
  ttFlight.set(route, p);
  return p;
}

// The start lever spans -120..+600 min and live counts within 90 min of now:
// skip the call when no lever position could use the answer.
// Upper bound gets 4 h of slack: a late earlier leg can push the departure past the lever's reach.
const SHIFT_MIN = -120, SHIFT_MAX = 600, LIVE_WINDOW = 90, CHAIN_SLACK = 240;
const couldUseLive = (startAbs: number, nowAbs: number) =>
  nowAbs >= startAbs + SHIFT_MIN - LIVE_WINDOW && nowAbs <= startAbs + SHIFT_MAX + LIVE_WINDOW + CHAIN_SLACK;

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
export async function liveFor(trip: TripIn, plan: Plan, now = Date.now()): Promise<Overlay> {
  const nowAbs = nowAbsFor(plan.startDate, now);
  const today = Math.floor(nowAbs / DAY) + 1; // trip day number that is today in India
  const legs = plan.legs.filter((l) => l.day === today && shortLeg(l));
  if (!legs.length) return NONE;
  const road: Overlay["road"] = {}, trafficDelay: NonNullable<Overlay["trafficDelay"]> = {}, delays: Overlay["delays"] = {};
  const mtc = legs.some((l) => l.options.some((o) => o.services?.some((s) => s.feed === "mtc")))
    ? await mtcDelays().catch(() => null) : null;
  for (const l of legs) {
    const e = ends(l);
    const useRoad = couldUseLive((l.day - 1) * DAY + l.earliest, nowAbs);
    for (const o of l.options) {
      if (o.mode === "car" || o.mode === "cab") {
        if (!useRoad || !e) continue;
        const m = await tomtomMinutes(e[0], e[1]).catch(() => null);
        if (m != null) {
          road[`${l.id}/${o.id}`] = m.min;
          if (m.delayMin > 0) trafficDelay[`${l.id}/${o.id}`] = m.delayMin;
        }
      } else if (mtc) {
        const base = (l.day - 1) * DAY;
        const soon = (o.services ?? []).filter((s) => s.feed === "mtc" && base + s.dep >= nowAbs - 60 && base + s.dep <= nowAbs + 180);
        const found = soon.flatMap((s) => (mtc.has(s.trip) ? [{ trip: s.trip, delayMin: mtc.get(s.trip)! }] : []));
        if (found.length) delays[`${l.id}/${o.id}`] = found;
      }
    }
  }
  if (!Object.keys(road).length && !Object.keys(delays).length) return { ...NONE, nowAbs };
  return { mode: "live", asOf: hhmm(nowAbs), nowAbs, road, trafficDelay, delays };
}

/** One real capture, stored by place pair so it can be replayed for any trip. Never shown as live. */
export type Sample = { capturedAt: string; minuteOfDay: number; pairs: Record<string, { road: Record<string, number>; delays: Record<string, { trip: string; delayMin: number }[]> }> };
const SAMPLE = path.join(process.cwd(), "data/live-sample.json");

export function recordedFor(trip: TripIn, plan: Plan): Overlay {
  if (!fs.existsSync(SAMPLE)) return NONE;
  const s: Sample = JSON.parse(fs.readFileSync(SAMPLE, "utf8"));
  const road: Overlay["road"] = {}, delays: Overlay["delays"] = {};
  let day = 0;
  plan.legs.forEach((l, i) => {
    const pair = pairOf(trip.legs[i]), p = s.pairs[pair];
    if (!p || !shortLeg(l) || (day && l.day !== day)) return; // one capture describes one day
    day = l.day;
    for (const [opt, m] of Object.entries(p.road)) if (l.options.some((o) => o.id === opt)) road[`${l.id}/${opt}`] = m;
    for (const [opt, d] of Object.entries(p.delays)) if (l.options.some((o) => o.id === opt)) delays[`${l.id}/${opt}`] = d;
  });
  if (!day) return NONE;
  const nowAbs = (day - 1) * DAY + s.minuteOfDay;
  return { mode: "recorded", asOf: `${s.capturedAt.slice(0, 10)} ${hhmm(s.minuteOfDay)}`, nowAbs, road, delays };
}
