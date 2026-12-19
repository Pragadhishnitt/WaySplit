// npx tsx scripts/check-transit.ts — validates src/server/transit.ts against data/transit.json and new pairs.
import fs from "node:fs";
import { findServices, feedLabel, type Point } from "../src/server/transit";

const P: Record<string, Point> = {
  vellore: { lat: 12.9165, lon: 79.1325, radiusKm: 12 }, chennai: { lat: 13.0827, lon: 80.2707, radiusKm: 22 },
  mamallapuram: { lat: 12.6208, lon: 80.1945, radiusKm: 1.5 }, puducherry: { lat: 11.9416, lon: 79.8083, radiusKm: 6 },
  bengaluru: { lat: 12.9716, lon: 77.5946, radiusKm: 20 }, mysuru: { lat: 12.2958, lon: 76.6394, radiusKm: 8 },
  kochi: { lat: 9.9312, lon: 76.2673, radiusKm: 12 }, munnar: { lat: 10.0889, lon: 77.0595, radiusKm: 5 },
  mumbai: { lat: 19.076, lon: 72.8777, radiusKm: 25 }, pune: { lat: 18.5204, lon: 73.8567, radiusKm: 15 },
  hyderabad: { lat: 17.385, lon: 78.4867, radiusKm: 20 }, vijayawada: { lat: 16.5062, lon: 80.648, radiusKm: 10 },
};
const legacy = JSON.parse(fs.readFileSync("data/transit.json", "utf8")) as Record<string, { bus: unknown[]; train: unknown[] }>;
const pairs = ["vellore>chennai", "chennai>mamallapuram", "mamallapuram>puducherry", "chennai>puducherry",
  "bengaluru>mysuru", "kochi>munnar", "mumbai>pune", "hyderabad>vijayawada"];

const m0 = process.memoryUsage().rss;
let t = performance.now();
findServices(P.vellore, P.chennai, { maxPerMode: 1e9 });
const loadMs = performance.now() - t;
const m = process.memoryUsage();
console.log(`first call (load + query): ${loadMs.toFixed(0)} ms; rss +${((m.rss - m0) / 1e6).toFixed(0)} MB (rss ${(m.rss / 1e6).toFixed(0)} MB, heap ${(m.heapUsed / 1e6).toFixed(0)} MB)`);

console.log("\npair                       bus  train   legacy bus/train   ms   feeds");
for (const k of pairs) {
  const [a, b] = k.split(">");
  t = performance.now();
  const r = findServices(P[a], P[b], { maxPerMode: 1e9 });
  const ms = performance.now() - t;
  const L = legacy[k];
  const feeds = [...new Set([...r.bus, ...r.train].map((s) => feedLabel(s.feed)))].join(", ");
  console.log(`${k.padEnd(25)} ${String(r.bus.length).padStart(4)} ${String(r.train.length).padStart(6)}   ${(L ? `${L.bus.length}/${L.train.length}` : "-").padStart(16)} ${ms.toFixed(1).padStart(5)}   ${feeds}`);
  const ex = r.bus[0] ?? r.train[0];
  if (ex) console.log(`    e.g. ${JSON.stringify(ex)}`);
}
const capped = findServices(P.vellore, P.chennai);
console.log(`\ndefault cap: vellore>chennai -> ${capped.bus.length} bus, ${capped.train.length} train`);
