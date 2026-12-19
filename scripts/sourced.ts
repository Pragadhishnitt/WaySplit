/**
 * Builds data/sourced.json: real, sourced cost data (fuel, tolls, fares, sight hours).
 * Run: `npx tsx scripts/sourced.ts`. Every number comes from a page fetched at run time;
 * anything that cannot be fetched/parsed is written as null with a note. Nothing is guessed.
 * Polite: one request at a time, >=1 s apart, descriptive User-Agent.
 */
import fs from "node:fs";

const UA = "Mozilla/5.0 (compatible; WaySplit-data-script/0.1; trip-planner research)";
const OVERPASS = "https://maps.mail.ru/osm/tools/overpass/api/interpreter"; // overpass-api.de times out from here
const notes: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, init: RequestInit = {}): Promise<string | null> {
  await sleep(1100);
  try {
    const res = await fetch(url, { ...init, headers: { "User-Agent": UA, ...(init.headers || {}) }, signal: AbortSignal.timeout(45000) });
    if (!res.ok) { notes.push(`HTTP ${res.status} for ${url}`); return null; }
    return await res.text();
  } catch (e) {
    notes.push(`fetch failed for ${url}: ${(e as Error).message}`);
    return null;
  }
}
const text = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");

// ---------- fuel ----------
async function fuel() {
  const source = "https://www.bankbazaar.com/fuel/petrol-price-chennai.html";
  const html = await get(source);
  const m = html && text(html).match(/(\d{1,2} \w{3} \d{4}) UPDATED DAILY Petrol Price, Chennai ₹ ?(\d{2,3}\.\d{2})/);
  if (!m) { notes.push("fuel: could not parse petrol price from bankbazaar"); return { petrolPerLitre: null, city: "Chennai", asOf: null, source }; }
  return { petrolPerLitre: Number(m[2]), city: "Chennai", asOf: new Date(m[1] + " UTC").toISOString().slice(0, 10), source };
}

// ---------- tolls ----------
type Pt = [number, number]; // lon, lat
function segDist(p: Pt, a: Pt, b: Pt) {
  const k = Math.cos((p[1] * Math.PI) / 180);
  const [ax, ay, bx, by, px, py] = [a[0] * k, a[1], b[0] * k, b[1], p[0] * k, p[1]];
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
  return 111320 * Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
const distToLine = (p: Pt, line: Pt[]) => Math.min(...line.slice(1).map((b, i) => segDist(p, line[i], b)));

/**
 * Toll plazas in the region. Coordinates are OSM barrier=toll_booth nodes (fetched via Overpass,
 * 2026-12-19). `fee` page = goodreturns.in plaza page (mirrors NHAI TIS fee notification incl.
 * "Fee Effective Date"). The OSM-node -> NHAI-plaza identification is by name/location:
 *  - OSM "Walajapet Toll" (NH48, Walajapet) = NHAI "Chennasamudram" (NH48 Poonamalle–Walajahpet)
 *  - OSM "Nemili" = NHAI "Nemili (Sriperumbudur)"
 *  - unnamed OSM nodes at 13.0435,80.1496 on the Chennai Bypass = NHAI "Vanagaram (Chennai Bypass) - Porur" (inferred from location)
 *  - unnamed OSM nodes at 12.3469,79.7800 on NH45 = NHAI "Athur (Tindivanam)" (inferred: next NH45 plaza after Paranur toward Tindivanam)
 *  - unnamed OSM nodes at 11.9832,79.7884 (Tindivanam–Puducherry road) = NHAI "Morattandi" (inferred from location)
 * ECR plazas and the ORR plaza are state-operated; no public fee page could be fetched -> fee null.
 */
const PLAZAS: { name: string; at: Pt; osm: string; fee?: string }[] = [
  { name: "Chennasamudram (OSM: Walajapet Toll)", at: [79.4011945, 12.9110696], osm: "node/2288704056", fee: "https://www.goodreturns.in/chennasamudram-toll-plaza-tp598.html" },
  { name: "Nemili (Sriperumbudur)", at: [79.9689152, 12.982032], osm: "node/1500077183", fee: "https://www.goodreturns.in/nemili-sriperumbudur-toll-plaza-tp620.html" },
  { name: "Vanagaram (Chennai Bypass) - Porur", at: [80.1495079, 13.0435161], osm: "node/7794358352", fee: "https://www.goodreturns.in/vanagaram-chennai-bypass-toll-plaza-tp642.html" },
  { name: "Paranur (Chengalpet)", at: [79.9820084, 12.724165], osm: "node/792279407", fee: "https://www.goodreturns.in/paranur-chengalpet-toll-plaza-tp626.html" },
  { name: "Athur (Tindivanam)", at: [79.7800109, 12.3469309], osm: "node/1704411250", fee: "https://www.goodreturns.in/athur-tindivanam-toll-plaza-tp595.html" },
  { name: "Morattandi", at: [79.788437, 11.9831921], osm: "node/2526637174", fee: "https://www.goodreturns.in/morattandi-toll-plaza-tp616.html" },
  { name: "Varadharajapuram Toll Plaza (Outer Ring Road)", at: [80.0802328, 12.930088], osm: "node/14350233141" },
  { name: "ECR Toll Plaza (Uthandi, TNRDC)", at: [80.2420328, 12.8616276], osm: "node/7170102939" },
  { name: "ECR Toll Plaze, Kovalam", at: [80.2447173, 12.7841455], osm: "node/7780356722" },
  { name: "ECR Toll Plaza, Poonjeri", at: [80.1698013, 12.6154129], osm: "node/5103999360" },
  { name: "unnamed toll booth near Mamallapuram", at: [80.1840372, 12.6194396], osm: "node/6307724614" },
];

const feeCache = new Map<string, number | null>();
async function carFee(url: string): Promise<number | null> {
  if (feeCache.has(url)) return feeCache.get(url)!;
  const html = await get(url);
  const m = html && text(html).match(/Car\/Jeep\/Van \|? ?([\d,]+\.\d\d)/);
  const v = m ? Number(m[1].replace(/,/g, "")) : null;
  if (v == null) notes.push(`toll: could not parse car fee from ${url}`);
  feeCache.set(url, v);
  return v;
}

async function verifyOsm() {
  // Confirms the hardcoded plaza nodes still exist as barrier=toll_booth in OSM.
  const ids = PLAZAS.map((p) => p.osm.split("/")[1]).join(",");
  const body = new URLSearchParams({ data: `[out:json][timeout:30];node(id:${ids});out tags;` });
  const res = await get(OVERPASS, { method: "POST", body });
  if (!res) { notes.push("toll: Overpass verification of plaza nodes failed; used stored OSM coordinates"); return; }
  const found = new Set((JSON.parse(res).elements as { id: number; tags?: Record<string, string> }[])
    .filter((e) => e.tags?.barrier === "toll_booth").map((e) => `node/${e.id}`));
  for (const p of PLAZAS) if (!found.has(p.osm)) notes.push(`toll: OSM ${p.osm} (${p.name}) no longer a toll_booth`);
}

async function tolls() {
  const roads = JSON.parse(fs.readFileSync("data/roads.json", "utf8"));
  await verifyOsm();
  const out: Record<string, unknown> = {};
  for (const pair of ["vellore>chennai", "chennai>mamallapuram", "mamallapuram>puducherry", "chennai>puducherry"]) {
    const opt = roads[pair].options[0]; // primary "Your car" route
    const on = PLAZAS.filter((p) => distToLine(p.at, opt.line) <= 300);
    const plazas = [];
    for (const p of on)
      plazas.push({ name: p.name, fee: p.fee ? await carFee(p.fee) : null, source: p.fee ?? `https://www.openstreetmap.org/${p.osm}` });
    const car = plazas.length && plazas.every((p) => p.fee != null) ? plazas.reduce((s, p) => s + (p.fee as number), 0) : plazas.length ? null : 0;
    out[pair] = { car, plazas };
  }
  return out;
}

// ---------- fares ----------
const CLASSES = ["", "1A", "2A", "3A", "CC", "FC", "SL", "2S", "3E", "GN", "EA", "EC", "EV", "VC", "VS"]; // erail n_Classes
/** Decodes erail getTrains.aspx rows (field 41 = fare string, field 21 = class flags; per erail_all_35.js). */
async function erail(from: string, to: string) {
  const url = `https://erail.in/rail/getTrains.aspx?Station_From=${from}&Station_To=${to}&DataSource=0&Language=0&Cache=true`;
  const raw = await get(url);
  const trains: { no: string; name: string; from: string; to: string; fares: Record<string, number> }[] = [];
  for (const r of (raw ?? "").split("^").slice(1)) {
    const a = r.split("~"), d = (a[41] || "").split(":"), fares: Record<string, number> = {};
    for (let c = 1; c < CLASSES.length; c++) {
      const adult = Number((d[c + 1] || "").split(",")[0]);
      if (adult > 0 && (a[21]?.[c - 1] === "1" || CLASSES[c] === "GN")) fares[CLASSES[c]] = adult;
    }
    trains.push({ no: a[0], name: a[1], from: a[6], to: a[8], fares });
  }
  return { url, trains };
}
async function trainFare(pair: string, from: string, to: string) {
  const transit = JSON.parse(fs.readFileSync("data/transit.json", "utf8"));
  const refs = new Set((transit[pair]?.train ?? []).map((t: { ref: string }) => t.ref));
  const { url, trains } = await erail(from, to);
  const ours = trains.filter((t) => refs.has(t.no));
  const pick = (cls: string) => ours.filter((t) => t.fares[cls]).sort((x, y) => x.fares[cls] - y.fares[cls])[0];
  const t2s = pick("2S"), tgn = pick("GN");
  const t = t2s ?? tgn;
  if (!t) { notes.push(`train ${pair}: no 2S/GN fare found on erail for trains in transit.json`); return null; }
  const cls = t2s ? "2S" : "GN";
  return { amount: t.fares[cls], basis: `${cls === "2S" ? "2S (reserved second sitting)" : "GN (unreserved general)"} adult fare, train ${t.no} ${t.name}, ${t.from}–${t.to} (erail fare data)`, source: url };
}

async function busRates() {
  let source = "https://www.arasubus.tn.gov.in/fare.php"; // official TN STU fare structure (paise per passenger-km)
  let html = await get(source);
  if (!html) { source = source.replace("https://", "http://"); html = await get(source); }
  const t = html ? text(html.replace(/<\/t[dh]>/g, " | ")) : ""; // keep table cell boundaries
  const r = (label: string) => { const m = t.match(new RegExp(" " + label + " \\| (\\d+) \\|")); return m ? Number(m[1]) : null; };
  return { source, ordinary: r("Ordinary"), express: r("Express"), ultraDeluxe: r("Ultra Deluxe") };
}

async function fares() {
  const roads = JSON.parse(fs.readFileSync("data/roads.json", "utf8"));
  const rates = await busRates();
  const busFare = (pair: string, desc: string) => {
    const km = roads[pair].options.find((o: { mode?: string; id: string }) => o.id === "cab" || o.mode === "cab")?.km ?? roads[pair].options[0].km;
    if (rates.ultraDeluxe == null) return null;
    return {
      amount: Math.round((rates.ultraDeluxe / 100) * km),
      basis: `COMPUTED, not a ticket price: official TNSTC Ultra Deluxe rate ${rates.ultraDeluxe} paise/passenger-km × ${km} km road distance (data/roads.json), ${desc}; excludes rounding, toll and levy surcharges`,
      source: rates.source,
    };
  };
  notes.push(`bus: official per-km rates (paise) from ${rates.source}: ordinary ${rates.ordinary}, express ${rates.express}, ultra deluxe ${rates.ultraDeluxe}. Bus amounts are rate×km, not printed fares.`);
  return {
    "vellore>chennai": { bus: busFare("vellore>chennai", "Vellore–Chennai"), train: await trainFare("vellore>chennai", "KPD", "PER") },
    "chennai>mamallapuram": { bus: null, train: null },
    "chennai>puducherry": { bus: busFare("chennai>puducherry", "Chennai–Puducherry via NH45 road distance"), train: await trainFare("chennai>puducherry", "MS", "PDY") },
  };
}

// ---------- sights ----------
async function sights() {
  const body = new URLSearchParams({ data: '[out:json][timeout:30];nwr(around:600,12.6166,80.1993)["name"~"Shore Temple",i];out tags;' });
  const res = await get(OVERPASS, { method: "POST", body });
  const els = res ? (JSON.parse(res).elements as { type: string; id: number; tags: Record<string, string> }[]) : [];
  const withHours = els.find((e) => e.tags.opening_hours);
  const main = withHours ?? els.find((e) => e.tags.historic || e.tags.tourism) ?? els[0];
  const oh = withHours?.tags.opening_hours ?? null;
  if (!res) {
    // Overpass down: last manual check (2026-12-19, maps.mail.ru Overpass) found way/370135158
    // "Mamallapuram Shore Temple" and way/390473765 "Shore Temple Complex, Mahabalipuram", neither with opening_hours.
    notes.push("Shore Temple: Overpass unavailable this run; last check 2026-12-19 found no opening_hours on OSM way/370135158 or way/390473765.");
    return { mamallapuram: { name: "Shore Temple Complex, Mahabalipuram", opening_hours: null, openMin: null, closeMin: null, source: "https://www.openstreetmap.org/way/390473765" } };
  }
  const m = oh?.match(/^(?:Mo-Su )?(\d\d):(\d\d)-(\d\d):(\d\d)$/);
  if (!oh) notes.push("Shore Temple: no opening_hours tag on any OSM object named 'Shore Temple' (checked " + els.map((e) => `${e.type}/${e.id}`).join(", ") + "); Wikidata Q1144279 has no opening-hours claim either. Keep the app's hours flagged as unverified.");
  return {
    mamallapuram: {
      name: main?.tags.name ?? "Shore Temple",
      opening_hours: oh,
      openMin: m ? +m[1] * 60 + +m[2] : null,
      closeMin: m ? +m[3] * 60 + +m[4] : null,
      source: main ? `https://www.openstreetmap.org/${main.type}/${main.id}` : OVERPASS,
    },
  };
}

async function main() {
  const out = {
    fetchedAt: new Date().toISOString(),
    fuel: await fuel(),
    tolls: await tolls(),
    fares: await fares(),
    sights: await sights(),
    notes,
  };
  notes.push(
    "tolls: car = one-way single-journey Car/Jeep/Van fee summed over plazas within 300 m of the primary car route (roads.json options[0]); null if any plaza on the route has no sourced fee.",
    "tolls: vellore>chennai 'via Outer Ring Road' option additionally passes Vanagaram and Varadharajapuram (ORR, fee unsourced).",
    "tolls: ECR (Chennai–Mamallapuram) plazas are TNRDC/state-run; tnrdc.com/toll-rates and toll.co.in had no fetchable car rate, so fees are null.",
    "tolls: mamallapuram>puducherry matches (Poonjeri / unnamed booth) are 66–82 m from the line near the Mamallapuram end; they may sit on a slip road rather than the through route.",
    "chennai>mamallapuram bus (MTC 588 etc.): no current official MTC fare table reachable (mtcbus.tn.gov.in times out; livechennai.com table looks outdated). Left null.",
  );
  fs.writeFileSync("data/sourced.json", JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}
main();
