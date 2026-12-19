/**
 * Builds data/roads.json: OSRM road options per leg plus OSM food stops near each line.
 * Run once (`npm run roads`) and commit the output. Public OSRM: under 1 request per second.
 */
import fs from "node:fs";

type LL = [number, number]; // [lat, lon]
const PLACES: Record<string, LL> = {
  vellore: [12.9165, 79.1325], chennai: [13.0827, 80.2707],
  mamallapuram: [12.6208, 80.1945], puducherry: [11.9416, 79.8083],
};
// Shaping points are approximate and unverified (see spec).
const PORUR: LL = [13.0358, 80.1567];
const ROUTES: Record<string, { id: string; mode: "car" | "cab"; label: string; via: LL[] }[]> = {
  "vellore>chennai": [
    { id: "car-porur", mode: "car", label: "Your car via Porur", via: [[13.0473, 80.0945], PORUR] },
    { id: "car-maduravoyal", mode: "car", label: "Your car via Maduravoyal", via: [[13.0653, 80.17]] },
    { id: "car-orr", mode: "car", label: "Your car via Outer Ring Road", via: [[13.043, 80.065], [12.8913, 80.081]] },
    { id: "cab", mode: "cab", label: "Cab (fastest road)", via: [] },
  ],
  "chennai>mamallapuram": [
    { id: "car", mode: "car", label: "Your car", via: [] },
    { id: "cab", mode: "cab", label: "Cab", via: [] },
  ],
  "mamallapuram>puducherry": [
    { id: "car", mode: "car", label: "Your car", via: [] },
    { id: "cab", mode: "cab", label: "Cab", via: [] },
  ],
  "chennai>puducherry": [
    { id: "car", mode: "car", label: "Your car", via: [] },
    { id: "cab", mode: "cab", label: "Cab", via: [] },
  ],
};
const UA = "WaySplit/0.1 (buildathon route data script)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rad = (d: number) => (d * Math.PI) / 180;
function km(a: LL, b: LL) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}
const inChennai = ([lat, lon]: LL) => lat >= 12.9 && lat <= 13.2 && lon > 80.03;

async function osrm(points: LL[]) {
  const coords = points.map(([lat, lon]) => `${lon},${lat}`).join(";");
  const url = `https://router.project-osrm.org/route/v1/driving/${coords}?overview=full&geometries=geojson&annotations=duration`;
  const res = await fetch(url, { headers: { "User-Agent": UA } });
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const j: any = await res.json();
  if (j.code !== "Ok") throw new Error(`OSRM ${j.code}`);
  const r = j.routes[0];
  const line: LL[] = r.geometry.coordinates.map(([lon, lat]: [number, number]) => [lat, lon]);
  let city = 0, hwy = 0;
  // Walk segments; geometry has one more point per leg than its annotation, so index by leg.
  let base = 0;
  for (const l of r.legs) {
    const d: number[] = l.annotation.duration;
    for (let i = 0; i < d.length; i++) {
      const mid: LL = [(line[base + i][0] + line[base + i + 1][0]) / 2, (line[base + i][1] + line[base + i + 1][1]) / 2];
      if (inChennai(mid)) city += d[i]; else hwy += d[i];
    }
    base += d.length;
  }
  return { line, km: r.distance / 1000, cityMin: Math.round(city / 60), hwyMin: Math.round(hwy / 60) };
}

/** Cumulative km to the nearest vertex of `line`, and the offset from it. */
function nearest(line: LL[], p: LL) {
  let best = { d: Infinity, at: 0 }, run = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) run += km(line[i - 1], line[i]);
    const d = km(line[i], p);
    if (d < best.d) best = { d, at: run };
  }
  return best;
}
function thin(line: LL[], minKm: number) {
  const out: LL[] = [line[0]];
  for (const p of line.slice(1)) if (km(out[out.length - 1], p) >= minKm) out.push(p);
  out.push(line[line.length - 1]);
  return out;
}

async function overpass(lines: LL[][]) {
  // Long legs make huge queries that public servers reject; keep at most ~180 points.
  const total = lines[0].reduce((n, p, i, a) => n + (i ? km(a[i - 1], p) : 0), 0);
  const pts = thin(lines.flat(), Math.max(0.6, (total * lines.length) / 180)).map(([a, b]) => `${a.toFixed(5)},${b.toFixed(5)}`).join(",");
  const q = `[out:json][timeout:120];nwr["amenity"~"^(restaurant|fast_food)$"]["name"](around:400,${pts});out center tags;`;
  const hosts = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter"];
  for (const host of hosts) {
    try {
      const res = await fetch(host, { method: "POST", headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded" },
        body: "data=" + encodeURIComponent(q) });
      if (!res.ok) { console.warn(`  overpass ${host} ${res.status}`); await sleep(10000); continue; }
      return ((await res.json()) as any).elements as any[];
    } catch (e) { console.warn(`  overpass ${host} ${(e as Error).message}`); }
  }
  return [];
}

async function main() {
  // `npm run roads -- a>b c>d` rebuilds only those pairs and keeps the rest of the file.
  const only = process.argv.slice(2);
  const out: Record<string, unknown> = only.length && fs.existsSync("data/roads.json")
    ? JSON.parse(fs.readFileSync("data/roads.json", "utf8")) : {};
  for (const [pair, opts] of Object.entries(ROUTES)) {
    if (only.length && !only.includes(pair)) continue;
    const [a, b] = pair.split(">");
    console.log(pair);
    const options: { id: string; mode: string; label: string; hits: string[]; km: number; hwyMin: number; cityMin: number; line: number[][] }[] = [];
    for (const o of opts) {
      const r = await osrm([PLACES[a], ...o.via, PLACES[b]]);
      await sleep(1500);
      // Only a line within 1.2 km of the Porur point counts as passing Porur.
      const hits = r.line.some((p) => km(p, PORUR) <= 1.2) ? ["porur"] : [];
      options.push({ id: o.id, mode: o.mode, label: o.label, hits, km: Math.round(r.km * 10) / 10,
        hwyMin: r.hwyMin, cityMin: r.cityMin, line: thin(r.line, 0.25).map(([lat, lon]) => [+lon.toFixed(5), +lat.toFixed(5)]) });
      console.log(`  ${o.id}: ${r.km.toFixed(1)} km, hwy ${r.hwyMin} min, city ${r.cityMin} min, hits ${hits.join(",") || "-"}`);
    }
    const els = await overpass(options.map((o) => o.line.map(([lon, lat]) => [lat, lon] as LL)));
    await sleep(2000);
    const stops = els.map((e) => {
      const p: LL = [e.lat ?? e.center?.lat, e.lon ?? e.center?.lon];
      const dv = e.tags["diet:vegetarian"];
      const veg = dv === "only" ? "only" : dv === "yes" ? "yes" : dv === "no" ? "no" : "unknown";
      const on: Record<string, { atKm: number; detourMin: number }> = {};
      for (const o of options) {
        const n = nearest(o.line.map(([lon, lat]) => [lat, lon] as LL), p);
        // Heuristic: there and back at 20 km/h plus 3 min to pull in and out.
        if (n.d <= 0.4) on[o.id] = { atKm: Math.round(n.at * 10) / 10, detourMin: Math.round((2 * n.d / 20) * 60 + 3) };
      }
      return { id: `osm-${e.type[0]}${e.id}`, name: String(e.tags.name), lat: +p[0].toFixed(5), lon: +p[1].toFixed(5),
        veg, toilets: e.tags.toilets === "yes", source: "osm", on };
    }).filter((s) => Object.keys(s.on).length && !Number.isNaN(s.lat));
    // Keep 8: diet-tagged first, then toilets, then spread along the first option.
    const first = options[0].id;
    const ranked = stops.sort((x, y) => Number(y.veg !== "unknown") - Number(x.veg !== "unknown")
      || Number(y.toilets) - Number(x.toilets) || (x.on[first]?.atKm ?? 999) - (y.on[first]?.atKm ?? 999));
    const keep: typeof stops = [];
    for (const s of ranked) {
      if (keep.length >= 8) break;
      const at = Object.values(s.on)[0].atKm;
      if (keep.some((k) => Math.abs(Object.values(k.on)[0].atKm - at) < 3 && k.veg === "unknown" && s.veg === "unknown")) continue;
      keep.push(s);
    }
    console.log(`  stops: ${stops.length} found, kept ${keep.length} (${keep.filter((s) => s.veg !== "unknown").length} diet-tagged)`);
    out[pair] = { from: PLACES[a], to: PLACES[b], options, stops: keep };
  }
  fs.writeFileSync("data/roads.json", JSON.stringify(out));
  console.log("wrote data/roads.json");
}
main().catch((e) => { console.error(e); process.exit(1); });
