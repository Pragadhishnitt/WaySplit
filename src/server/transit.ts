// Server only (node:fs, node:zlib). India-wide direct bus/train lookup over data/transit-index.json.gz,
// built by scripts/transit_index.py. Same semantics as scripts/transit.py, but for any two points.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import type { Service } from "../types";

export type Point = { lat: number; lon: number; radiusKm: number };

type Raw = {
  v: number; built: string;
  feeds: { key: string; agency: string; mode: "train" | "bus"; city: boolean }[];
  stops: [number, number, string][]; cals: [string, string, string][]; refs: string[];
  pats: [number, number[], number[], number[], string, (number | string)[]][];
};

type Index = {
  feeds: Raw["feeds"]; cals: Raw["cals"]; refs: string[];
  lat: Float64Array; lon: Float64Array; name: string[];
  grid: Map<number, number[]>;
  // patterns, CSR-style: pattern p covers positions pStart[p]..pStart[p+1]
  pFeed: Int32Array; pStart: Int32Array; pStop: Int32Array; pArr: Int32Array; pDep: Int32Array; pApprox: Uint8Array;
  // trips of pattern p: tStart[p]..tStart[p+1]
  tStart: Int32Array; tBase: Int32Array; tCal: Int32Array; tRef: Int32Array; tId: string[];
  // stop -> positions (global position index into pStop) where it appears
  sStart: Int32Array; sPos: Int32Array; posPat: Int32Array;
};

// Only the bundled index belongs in the deployment trace. A runtime override
// points to a separate file supplied by the host.
function readIndex() {
  if (process.env.TRANSIT_INDEX) return fs.readFileSync(/* turbopackIgnore: true */ process.env.TRANSIT_INDEX);
  return fs.readFileSync(path.join(process.cwd(), "data", "transit-index.json.gz"));
}
const CELL = 0.1; // degrees, ~11 km
const cellKey = (i: number, j: number) => i * 100000 + j;

let cache: Index | null = null;

function load(): Index {
  if (cache) return cache;
  const raw: Raw = JSON.parse(zlib.gunzipSync(readIndex()).toString("utf8"));
  const nS = raw.stops.length, nP = raw.pats.length;
  const lat = new Float64Array(nS), lon = new Float64Array(nS), name: string[] = new Array(nS);
  const grid = new Map<number, number[]>();
  for (let i = 0; i < nS; i++) {
    const s = raw.stops[i];
    lat[i] = s[0]; lon[i] = s[1]; name[i] = s[2];
    const k = cellKey(Math.floor(s[0] / CELL), Math.floor(s[1] / CELL));
    const c = grid.get(k);
    if (c) c.push(i); else grid.set(k, [i]);
  }
  let nPos = 0, nT = 0;
  for (const p of raw.pats) { nPos += p[1].length; nT += p[5].length / 4; }
  const pFeed = new Int32Array(nP), pStart = new Int32Array(nP + 1), pStop = new Int32Array(nPos);
  const pArr = new Int32Array(nPos), pDep = new Int32Array(nPos), pApprox = new Uint8Array(nPos), posPat = new Int32Array(nPos);
  const tStart = new Int32Array(nP + 1), tBase = new Int32Array(nT), tCal = new Int32Array(nT), tRef = new Int32Array(nT);
  const tId: string[] = new Array(nT);
  const sCount = new Int32Array(nS + 1);
  let pos = 0, t = 0;
  for (let p = 0; p < nP; p++) {
    const [f, st, ar, dp, ap, tr] = raw.pats[p];
    pFeed[p] = f; pStart[p] = pos; tStart[p] = t;
    for (let i = 0; i < st.length; i++, pos++) {
      pStop[pos] = st[i]; pArr[pos] = ar[i]; pDep[pos] = dp[i]; posPat[pos] = p;
      pApprox[pos] = ap.charCodeAt(i) === 49 ? 1 : 0;
      if (st[i] >= 0) sCount[st[i] + 1]++;
    }
    for (let i = 0; i < tr.length; i += 4, t++) {
      tBase[t] = tr[i] as number; tCal[t] = tr[i + 1] as number; tRef[t] = tr[i + 2] as number; tId[t] = tr[i + 3] as string;
    }
  }
  pStart[nP] = pos; tStart[nP] = t;
  for (let i = 0; i < nS; i++) sCount[i + 1] += sCount[i];
  const sStart = sCount, sPos = new Int32Array(sStart[nS]), fill = sStart.slice(0, nS);
  for (let q = 0; q < nPos; q++) if (pStop[q] >= 0) sPos[fill[pStop[q]]++] = q;
  cache = { feeds: raw.feeds, cals: raw.cals, refs: raw.refs, lat, lon, name, grid,
    pFeed, pStart, pStop, pArr, pDep, pApprox, tStart, tBase, tCal, tRef, tId, sStart, sPos, posPat };
  return cache;
}

/** Stops within the radius, using transit.py's distance (equirectangular, cos of the query latitude). */
function near(ix: Index, p: Point): Uint8Array {
  const mark = new Uint8Array(ix.lat.length);
  const cos = Math.cos((p.lat * Math.PI) / 180);
  const dLat = p.radiusKm / 111, dLon = p.radiusKm / (111 * Math.max(cos, 1e-6));
  for (let i = Math.floor((p.lat - dLat) / CELL); i <= Math.floor((p.lat + dLat) / CELL); i++)
    for (let j = Math.floor((p.lon - dLon) / CELL); j <= Math.floor((p.lon + dLon) / CELL); j++) {
      const c = ix.grid.get(cellKey(i, j));
      if (!c) continue;
      for (const s of c) if (111 * Math.hypot(ix.lat[s] - p.lat, (ix.lon[s] - p.lon) * cos) <= p.radiusKm) mark[s] = 1;
    }
  return mark;
}

export function findServices(from: Point, to: Point, opts?: { maxPerMode?: number }): { bus: Service[]; train: Service[] } {
  const ix = load();
  const max = opts?.maxPerMode ?? 150;
  const A = near(ix, from), B = near(ix, to);
  const out = { bus: new Map<string, Service>(), train: new Map<string, Service>() };
  const seen = new Uint8Array(ix.pFeed.length);
  for (let s = 0; s < B.length; s++) {
    if (!B[s]) continue;
    for (let k = ix.sStart[s]; k < ix.sStart[s + 1]; k++) {
      const p = ix.posPat[ix.sPos[k]];
      if (seen[p]) continue;
      seen[p] = 1;
      const lo = ix.pStart[p], hi = ix.pStart[p + 1];
      // end: first stop of the trip inside `to` with an arrival time
      let e = -1;
      for (let q = lo; q < hi; q++) { const st = ix.pStop[q]; if (st >= 0 && B[st] && ix.pArr[q] >= 0) { e = q; break; } }
      if (e < 0) continue;
      const feed = ix.feeds[ix.pFeed[p]];
      // boarding: the LAST stop before `end` inside `from` with a departure; city buses only at the first stop
      let b = -1;
      for (let q = feed.city ? Math.min(lo, e - 1) : e - 1; q >= lo; q--) {
        const st = ix.pStop[q];
        if (st >= 0 && A[st] && ix.pDep[q] >= 0) { b = q; break; }
      }
      if (b < 0) continue;
      const dur = ix.pArr[e] - ix.pDep[b];
      if (dur <= 0) continue;
      const mode = feed.mode === "train" ? "train" : "bus";
      const fromName = ix.name[ix.pStop[b]], toName = ix.name[ix.pStop[e]];
      const approx = ix.pApprox[b] === 1 || ix.pApprox[e] === 1;
      for (let t = ix.tStart[p]; t < ix.tStart[p + 1]; t++) {
        const dep = ix.tBase[t] + ix.pDep[b];
        const [start, end, dow] = ix.cals[ix.tCal[t]];
        const shift = Math.floor(dep / 1440) % 7; // times past 24:00 belong to a later weekday
        let days = "";
        for (let i = 0; i < 7; i++) days += dow[(((i - shift) % 7) + 7) % 7];
        const svc: Service = { dep: dep % 1440, dur, from: fromName, to: toName, ref: ix.refs[ix.tRef[t]],
          feed: feed.key, trip: ix.tId[t], dow: days, start, end, approx };
        out[mode].set([svc.dep, dur, fromName, days, end, feed.city ? svc.trip : ""].join("\u0001"), svc);
      }
    }
  }
  const fin = (m: Map<string, Service>) => [...m.values()].sort((x, y) => x.dep - y.dep).slice(0, max);
  return { bus: fin(out.bus), train: fin(out.train) };
}

const LABELS: Record<string, string> = {
  rail: "Indian Railways", tnstc: "TNSTC", mtc: "MTC", "karnataka-ksrtc": "KSRTC (Karnataka)",
  "kerala-ksrtc": "KSRTC (Kerala)", apsrtc: "APSRTC", tgsrtc: "TGSRTC", msrtc: "MSRTC", gsrtc: "GSRTC",
  hrtc: "HRTC", upsrtc: "UPSRTC", utc: "Uttarakhand Transport", rsrtc: "RSRTC", haryana: "Haryana Roadways",
  punbus: "PUNBUS", pepsu: "PRTC (PEPSU)", jksrtc: "JKSRTC", ktcl: "Kadamba (KTCL)", astc: "ASTC",
  wbtc: "WBTC", bsrtc: "BSRTC", snt: "SNT Sikkim", apsts: "APSTS",
};

export function feedLabel(feed: string): string {
  return LABELS[feed] ?? cache?.feeds.find((f) => f.key === feed)?.agency ?? feed.toUpperCase();
}
