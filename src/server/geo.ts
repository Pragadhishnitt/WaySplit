/**
 * Live geo lookups for any place in India, all on free services:
 * Nominatim (places, opening hours), OSRM (roads), Overpass (food stops).
 * Every answer is cached on disk, requests are spaced to each service's fair-use limit, and every call is time-boxed.
 */
import fs from "node:fs";
import path from "node:path";
import type { Stop } from "../types";

const UA = "WaySplit/0.2 (buildathon group trip planner)";
const CACHE_DIR = path.join(process.cwd(), "data/cache");
type LL = [number, number]; // [lat, lon]

/* ---------- tiny disk cache ---------- */
const stores = new Map<string, Record<string, unknown>>();
function store(name: string) {
  if (!stores.has(name)) {
    let v: Record<string, unknown> = {};
    try { v = JSON.parse(fs.readFileSync(path.join(CACHE_DIR, `${name}.json`), "utf8")); } catch { /* empty */ }
    stores.set(name, v);
  }
  return stores.get(name)!;
}
function save(name: string) {
  try { fs.mkdirSync(CACHE_DIR, { recursive: true }); fs.writeFileSync(path.join(CACHE_DIR, `${name}.json`), JSON.stringify(stores.get(name))); }
  catch { /* read-only disk: memory cache still works */ }
}
async function cachedCall<T>(name: string, key: string, fn: () => Promise<T>): Promise<T> {
  const s = store(name);
  if (key in s) return s[key] as T;
  const v = await fn();
  s[key] = v; save(name);
  return v;
}

/* ---------- polite spacing per host ---------- */
const lanes = new Map<string, Promise<void>>();
function spaced<T>(lane: string, gapMs: number, fn: () => Promise<T>): Promise<T> {
  const prev = lanes.get(lane) ?? Promise.resolve();
  const run = prev.then(fn);
  lanes.set(lane, run.then(() => new Promise((r) => setTimeout(r, gapMs)), () => new Promise((r) => setTimeout(r, gapMs))));
  return run;
}
async function getJson(url: string, ms = 12000, init?: RequestInit) {
  const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...(init?.headers ?? {}) }, signal: AbortSignal.timeout(ms), cache: "no-store" });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

const rad = (d: number) => (d * Math.PI) / 180;
export function km(a: LL, b: LL) {
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/* ---------- places ---------- */
export type Place = { name: string; display: string; lat: number; lon: number; radiusKm: number; hours?: string | null };
const norm = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");

function toPlace(r: any): Place {
  const [s, n, w, e] = (r.boundingbox ?? []).map(Number);
  const lat = Number(r.lat), lon = Number(r.lon);
  // Town radius from its bounding box: half the diagonal, held to 1.5..22 km.
  const half = Number.isFinite(s) ? km([s, w], [n, e]) / 2 : 5;
  return { name: r.name || String(r.display_name).split(",")[0], display: r.display_name, lat, lon,
    radiusKm: Math.round(Math.min(22, Math.max(1.5, half)) * 10) / 10, hours: r.extratags?.opening_hours ?? null };
}

/** One place in India by name. Null when Nominatim has nothing. */
export function geocode(q: string, near?: { lat: number; lon: number }): Promise<Place | null> {
  const key = norm(q) + (near ? `@${near.lat.toFixed(2)},${near.lon.toFixed(2)}` : "");
  return cachedCall("places", key, () => spaced("nominatim", 1100, async () => {
    const vb = near ? `&viewbox=${near.lon - 0.3},${near.lat + 0.3},${near.lon + 0.3},${near.lat - 0.3}&bounded=1` : "";
    const j = await getJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&countrycodes=in&limit=1&extratags=1${vb}`);
    return j?.[0] ? toPlace(j[0]) : null;
  }));
}

/** Suggestions for the place picker: towns and cities first. */
export function suggest(q: string): Promise<Place[]> {
  return cachedCall("suggest", norm(q), () => spaced("nominatim", 1100, async () => {
    const j: any[] = await getJson(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&countrycodes=in&limit=8&featureType=settlement`);
    const seen = new Set<string>();
    return j.map(toPlace).filter((p) => !seen.has(p.display) && seen.add(p.display)).slice(0, 6);
  }));
}

/** Opening hours for a sight near a place, from its OSM opening_hours tag. Close minute when the tag is a simple daily range. */
export async function sightHours(name: string, near: Place): Promise<{ closeMin: number | null; raw: string | null }> {
  const p = await geocode(name, near).catch(() => null);
  const raw = p?.hours ?? null;
  if (!raw) return { closeMin: null, raw: null };
  // Accept "HH:MM-HH:MM" or "Mo-Su HH:MM-HH:MM"; anything more complex counts as unknown.
  const m = /^(?:Mo-Su\s+)?(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(raw.trim());
  return { closeMin: m ? +m[3] * 60 + +m[4] : null, raw };
}

/* ---------- roads ---------- */
export type RoadOption = { id: string; mode: "car" | "cab"; label: string; km: number; hwyMin: number; cityMin: number; line: [number, number][] };

function thin(line: LL[], minKm: number) {
  const out: LL[] = [line[0]];
  for (const p of line.slice(1)) if (km(out[out.length - 1], p) >= minKm) out.push(p);
  out.push(line[line.length - 1]);
  return out;
}
/** The named road a route spends most distance on, e.g. "NH544". */
function mainRoad(r: any) {
  const by = new Map<string, number>();
  for (const l of r.legs) for (const s of l.steps ?? []) {
    const n = (s.ref || s.name || "").split(";")[0].trim();
    if (n) by.set(n, (by.get(n) ?? 0) + s.distance);
  }
  return [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
}

/** Up to 3 road options (OSRM alternatives) plus a cab on the fastest. City time = time inside either town's radius. */
export function roadOptions(a: Place, b: Place): Promise<RoadOption[]> {
  const key = `${a.lat.toFixed(4)},${a.lon.toFixed(4)}>${b.lat.toFixed(4)},${b.lon.toFixed(4)}`;
  return cachedCall("routes", key, () => spaced("osrm", 1100, async () => {
    const url = `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&annotations=duration&alternatives=2&steps=true`;
    const j: any = await getJson(url, 20000);
    if (j.code !== "Ok" || !j.routes?.length) return [];
    const cityA = Math.min(15, Math.max(3, a.radiusKm)), cityB = Math.min(15, Math.max(3, b.radiusKm));
    const opts = j.routes.slice(0, 3).map((r: any, i: number) => {
      const line: LL[] = r.geometry.coordinates.map(([lon, lat]: [number, number]) => [lat, lon]);
      let city = 0, hwy = 0, base = 0;
      for (const l of r.legs) {
        const d: number[] = l.annotation.duration;
        for (let k = 0; k < d.length; k++) {
          const p = line[base + k];
          if (km(p, [a.lat, a.lon]) <= cityA || km(p, [b.lat, b.lon]) <= cityB) city += d[k]; else hwy += d[k];
        }
        base += d.length;
      }
      const via = mainRoad(r);
      return { id: i === 0 ? "car" : `car-${i + 1}`, mode: "car" as const, label: `Your car${via ? ` via ${via}` : ""}`,
        km: Math.round(r.distance / 100) / 10, hwyMin: Math.round(hwy / 60), cityMin: Math.round(city / 60),
        line: thin(line, 0.3).map(([lat, lon]) => [+lon.toFixed(5), +lat.toFixed(5)] as [number, number]) };
    });
    // Alternatives that are barely different are noise for a group deciding.
    const kept = opts.filter((o: RoadOption, i: number) => i === 0 || Math.abs(o.km - opts[0].km) > 3 || o.label !== opts[0].label);
    return [...kept, { ...kept[0], id: "cab", mode: "cab" as const, label: `Cab${kept[0].label.replace("Your car", "")}` }];
  }));
}

/* ---------- food stops ---------- */
const OVERPASS = ["https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass-api.de/api/interpreter"];

function nearest(line: LL[], p: LL) {
  let best = { d: Infinity, at: 0 }, run = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) run += km(line[i - 1], line[i]);
    const d = km(line[i], p);
    if (d < best.d) best = { d, at: run };
  }
  return best;
}

/** Up to 8 named restaurants within 400 m of the routes, with detour minutes per option. Empty on failure. */
const failedAt = new Map<string, number>();
export async function foodStops(options: RoadOption[], towns: Place[] = []): Promise<{ stops: Stop[]; ok: boolean }> {
  if (!options.length) return { stops: [], ok: true };
  const lines = options.filter((o) => o.mode === "car").map((o) => o.line.map(([lon, lat]) => [lat, lon] as LL));
  const key = lines.map((l) => `${l[0]}|${l[l.length - 1]}|${l.length}`).join(";");
  // A failed lookup is not retried for 10 minutes: the plan still works without food stops.
  if (Date.now() - (failedAt.get(key) ?? 0) < 600_000) return { stops: [], ok: false };
  // Highway stretches only: inside a town there are thousands of restaurants and the query times out.
  const outside = (p: LL) => towns.every((t) => km(p, [t.lat, t.lon]) > Math.min(15, Math.max(3, t.radiusKm)));
  try {
    const stops = await cachedCall("stops", key, async () => {
      const total = lines[0].reduce((n, p, i, arr) => n + (i ? km(arr[i - 1], p) : 0), 0);
      const hwy = lines.flat().filter(outside);
      const pts = thin(hwy.length > 1 ? hwy : lines.flat(), Math.max(0.6, (total * lines.length) / 180));
      // Small chunks, each retried across mirrors: public Overpass pools fail big queries at random.
      const ask = async (chunk: LL[]) => {
        const q = `[out:json][timeout:20];nwr["amenity"~"^(restaurant|fast_food)$"]["name"](around:400,${chunk.map(([la, lo]) => `${la.toFixed(5)},${lo.toFixed(5)}`).join(",")});out center tags 120;`;
        for (const host of [OVERPASS[0], OVERPASS[0], OVERPASS[1]]) {
          try {
            const j: any = await spaced(`overpass:${host}`, 800, () => getJson(host, 25000,
              { method: "POST", body: "data=" + encodeURIComponent(q), headers: { "Content-Type": "application/x-www-form-urlencoded" } }));
            if (Array.isArray(j?.elements)) return j.elements as any[];
          } catch { /* next try */ }
        }
        return null;
      };
      const chunks: LL[][] = [];
      for (let i = 0; i < pts.length; i += 45) chunks.push(pts.slice(Math.max(0, i - 1), i + 45));
      const got = await Promise.all(chunks.map(ask));
      if (got.every((g) => g === null)) throw new Error("overpass unavailable");
      const seenEl = new Set<string>();
      const els = got.flatMap((g) => g ?? []).filter((e) => !seenEl.has(`${e.type}${e.id}`) && seenEl.add(`${e.type}${e.id}`));
      const all = els.map((e) => {
        const p: LL = [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon];
        const dv = e.tags["diet:vegetarian"];
        const on: Stop["on"] = {};
        for (const o of options) {
          const n = nearest(o.line.map(([lon, lat]) => [lat, lon] as LL), p);
          if (n.d <= 0.4) on[o.id] = { atKm: Math.round(n.at * 10) / 10, detourMin: Math.round((2 * n.d / 20) * 60 + 3) };
        }
        return { id: `osm-${e.type[0]}${e.id}`, name: String(e.tags.name), lat: +p[0].toFixed(5), lon: +p[1].toFixed(5),
          veg: (dv === "only" || dv === "yes" || dv === "no" ? dv : "unknown") as Stop["veg"], toilets: e.tags.toilets === "yes",
          source: "osm" as const, on };
      }).filter((s) => Object.keys(s.on).length && Number.isFinite(s.lat));
      // Keep 8: diet-tagged first, then toilets, then spread along the route.
      const first = options[0].id;
      all.sort((x, y) => Number(y.veg !== "unknown") - Number(x.veg !== "unknown") || Number(y.toilets) - Number(x.toilets)
        || (x.on[first]?.atKm ?? 999) - (y.on[first]?.atKm ?? 999));
      const keep: Stop[] = [];
      for (const s of all) {
        if (keep.length >= 8) break;
        const at = Object.values(s.on)[0].atKm;
        if (s.veg === "unknown" && keep.some((k) => k.veg === "unknown" && Math.abs(Object.values(k.on)[0].atKm - at) < 5)) continue;
        keep.push(s);
      }
      return keep;
    });
    return { stops, ok: true };
  } catch { failedAt.set(key, Date.now()); return { stops: [], ok: false }; }
}

/** True when the line passes within `radiusKm` of a point. */
export function passes(line: [number, number][], p: { lat: number; lon: number }, radiusKm: number) {
  return line.some(([lon, lat]) => km([lat, lon], [p.lat, p.lon]) <= radiusKm);
}
