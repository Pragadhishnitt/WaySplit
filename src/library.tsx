import { action, createLibrary, defineComponent, defineFunction, reactive, useDataSources, useIsQueryLoading, useStateField, useTriggerAction } from "@openuidev/react-lang";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { z } from "zod/v4";
import * as calc from "./calc";

const any = z.any();
const fns = [
  defineFunction({ name: "Timeline", description: "Every leg with chosen option, times and knock-on effects",
    params: z.object({ plan: any, live: any, people: any, picks: any, halts: any, haltMins: z.number(), shiftMin: z.number(), dodge: z.boolean() }),
    fn: (a) => calc.timeline(a.plan, a.live ?? null, a.people ?? [], a.picks ?? {}, a.halts ?? {}, a.haltMins, a.shiftMin, a.dodge) }),
  defineFunction({ name: "ActiveLeg", description: "Leg being inspected: the tapped one, else the first with a problem",
    params: z.object({ legs: any, wanted: z.string() }), returns: z.string(), fn: (a) => calc.activeLeg(a.legs, a.wanted) }),
  defineFunction({ name: "Totals", description: "Cost per head, problem count, finish time and how much is live",
    params: z.object({ legs: any, live: any }), fn: (a) => calc.totals(a.legs, a.live ?? null) }),
  defineFunction({ name: "StopFit", description: "Who can eat where on the active road leg",
    params: z.object({ plan: any, legs: any, legId: z.string(), people: any, maxDetour: z.number(), strictVeg: z.boolean(), needToilet: z.boolean().default(false) }),
    fn: (a) => calc.stopFit(a.plan, a.legs, a.legId, a.people ?? [], a.maxDetour, a.strictVeg, a.needToilet) }),
  defineFunction({ name: "MapsUrl", description: "Google Maps link for one leg",
    params: z.object({ plan: any, legs: any, legId: z.string(), halts: any }),
    returns: z.string(), fn: (a) => calc.mapsUrl(a.plan, a.legs, a.legId, a.halts ?? {}) }),
];
const rows = (v: unknown) => (Array.isArray(v) ? v : []) as calc.Row[];

/* ---------- shared bits ---------- */
const ICON: Record<string, string> = { car: "🚗", cab: "🚕", bus: "🚌", train: "🚆" };
const MODE: Record<string, string> = { car: "Car", cab: "Cab", bus: "Bus", train: "Train" };
const dur = (m: number | null) => (m == null ? "" : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const toMin = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

type Strategy = "fastest" | "cheapest" | "car" | "reset";
type NavBus = {
  strategyRef: React.MutableRefObject<((s: Strategy) => void) | null>;
  haltRef: React.MutableRefObject<((legId: string, stopId: string) => void) | null>;
  legsRef: React.MutableRefObject<calc.Row[]>;
  haltsRef: React.MutableRefObject<Record<string, string>>;
};
const NavCtx = createContext<NavBus | null>(null);

/** The live_legs result, read from the renderer, so a recorded capture is never labelled live. */
function useLive() {
  const ds = useDataSources();
  const q = Object.values(ds?.queries ?? {}).find((x) => x.toolName === "live_legs");
  const d = (q?.data ?? null) as { mode?: string; asOf?: string } | null;
  return { mode: d?.mode ?? "none", asOf: d?.asOf ?? "", loading: !!q?.loading };
}
/** Where an option's cost comes from, read from the plan_trip result. */
function useCostNotes(legId: string) {
  const ds = useDataSources();
  const q = Object.values(ds?.queries ?? {}).find((x) => x.toolName === "plan_trip");
  const leg = ((q?.data as any)?.legs ?? []).find((l: any) => l.id === legId);
  return Object.fromEntries(((leg?.options ?? []) as any[]).map((o) => [o.id, String(o.costNote ?? "")])) as Record<string, string>;
}
function usePlanData() {
  const ds = useDataSources();
  const q = Object.values(ds?.queries ?? {}).find((x) => x.toolName === "plan_trip");
  return (q?.data ?? null) as any;
}
function Basis({ basis, delayMin }: { basis: string; delayMin?: number }) {
  const live = useLive();
  if (!basis) return null;
  const recorded = basis === "live" && live.mode === "recorded";
  const text = recorded ? `recorded ${live.asOf}` : basis === "live" ? `live ${live.asOf}` : basis;
  return <span className={`ws-badge ws-b-${recorded ? "recorded" : basis}`}>
    {text}{delayMin ? ` · ${delayMin > 0 ? `${delayMin} min late` : `${-delayMin} min early`}` : ""}</span>;
}
const Skeleton = ({ lines = 3 }: { lines?: number }) => (
  <div className="ws-card ws-skel" aria-busy="true">{Array.from({ length: lines }, (_, i) => <div key={i} className="ws-skel-line" style={{ width: `${90 - i * 15}%` }} />)}</div>
);
function Flags({ l }: { l: calc.Row }) {
  const f: [string, string][] = [];
  if (l.gap) f.push(["bad", "No option works"]);
  if (l.slipped) f.push(["bad", `Slipped to day ${l.departDay}`]);
  if (l.unrealisticArriveBy) f.push(["bad", `Unrealistic arrive-by: fastest road/rail arrives ${l.fastestArriveText}`]);
  else if (l.lateBy > 0) f.push(["bad", `Late by ${dur(l.lateBy)}`]);
  if (l.dodgeAdvice) f.push(["warn", l.dodgeAdvice]);
  if (l.visitShort) f.push(["bad", l.visitNote]);
  else if (l.visitNote) f.push(["ok", l.visitNote]);
  if (l.night) f.push(["warn", "Night arrival"]);
  if (!f.length) return null;
  return <div className="ws-flags">{f.map(([t, s]) => <span key={s} className={`ws-flag ws-flag-${t}`}>{t === "bad" ? "⚠ " : t === "warn" ? (s.startsWith("Heavy") ? "🚦 " : "☾ ") : "✓ "}{s}</span>)}</div>;
}

/* ---------- TripMap ---------- */
const STYLE = "https://tiles.openfreemap.org/styles/liberty";
const TripMap = defineComponent({ name: "TripMap", description: "Map of all legs; tap a leg to inspect it",
  props: z.object({ plan: any, legs: any, selected: reactive(z.string()), active: z.string() }),
  component: ({ props }) => {
    const f = useStateField("leg", props.selected);
    const nav = useContext(NavCtx);
    const box = useRef<HTMLDivElement>(null);
    const map = useRef<any>(null);
    const ready = useRef(false);
    const applyRef = useRef<() => void>(() => {});
    const pick = useRef(f.setValue);
    pick.current = f.setValue;
    const [expanded, setExpanded] = useState(false);
    const plan = props.plan as any, legs = rows(props.legs);
    const activeRow = legs.find((x) => x.id === props.active) ?? legs[0];
    const activePlanLeg = (plan?.legs ?? []).find((l: any) => l.id === props.active);
    const activeOpt = activePlanLeg?.options?.find((o: any) => o.id === activeRow?.picked) ?? activePlanLeg?.options?.[0];
    const activeHaltId = nav?.haltsRef.current?.[props.active] ?? "";

    const features = (plan?.legs ?? []).flatMap((leg: any) => {
      const r = legs.find((x) => x.id === leg.id);
      const o = leg.options?.find((x: any) => x.id === r?.picked) ?? leg.options?.[0];
      if (!o?.line?.length) return [];
      const transit = o.mode === "bus" || o.mode === "train";
      const line = transit ? [o.line[0], o.line[o.line.length - 1]] : o.line;
      return [{ type: "Feature", properties: { id: leg.id, transit, active: leg.id === props.active },
        geometry: { type: "LineString", coordinates: line } }];
    });

    // City/place pins for every leg's endpoints
    const cityMap = new Map<string, { name: string; coord: [number, number]; active: boolean; legId: string }>();
    for (const leg of (plan?.legs ?? [])) {
      const r = legs.find((x) => x.id === leg.id);
      const o = leg.options?.find((x: any) => x.id === r?.picked) ?? leg.options?.[0];
      if (!o?.line?.length) continue;
      const isAct = leg.id === props.active;
      if (!cityMap.has(leg.from) || isAct) cityMap.set(leg.from, { name: leg.from, coord: o.line[0], active: isAct, legId: leg.id });
      if (!cityMap.has(leg.to) || isAct) cityMap.set(leg.to, { name: leg.to, coord: o.line[o.line.length - 1], active: isAct, legId: leg.id });
    }
    const cityFeatures = [...cityMap.values()].map((c) => ({
      type: "Feature",
      properties: { name: c.name, active: c.active, legId: c.legId },
      geometry: { type: "Point", coordinates: c.coord },
    }));

    // Food / restroom stops along the active road leg
    const stopFeatures = (activePlanLeg?.stops ?? [])
      .filter((s: any) => activeOpt && s.on?.[activeOpt.id])
      .slice(0, 12)
      .map((s: any) => ({
        type: "Feature",
        properties: {
          id: s.id,
          name: s.name,
          legId: activePlanLeg.id,
          selected: s.id === activeHaltId,
          veg: s.veg === "only" ? 2 : s.veg === "yes" ? 1 : 0,
        },
        geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      }));

    const data = { type: "FeatureCollection", features };
    const cityData = { type: "FeatureCollection", features: cityFeatures };
    const stopData = { type: "FeatureCollection", features: stopFeatures };
    const key = JSON.stringify([
      features.map((x: any) => [x.properties.id, x.properties.active, x.geometry.coordinates.length]),
      activeHaltId,
      stopFeatures.length,
    ]);

    const fitAll = () => {
      const m = map.current;
      if (!m) return;
      const pts = features.flatMap((x: any) => x.geometry.coordinates) as [number, number][];
      if (pts.length) {
        const lons = pts.map((p) => p[0]), lats = pts.map((p) => p[1]);
        m.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 40, duration: 400 });
      }
    };

    useEffect(() => {
      let dead = false;
      (async () => {
        const maplibre = (await import("maplibre-gl")).default;
        if (dead || !box.current || map.current) return;
        const m = new maplibre.Map({ container: box.current, style: STYLE, center: [79.9, 12.6], zoom: 6.5,
          attributionControl: { compact: true }, cooperativeGestures: true });
        map.current = m;
        m.on("load", () => {
          box.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
          m.addSource("legs", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          m.addSource("cities", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          m.addSource("stops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          const base = { source: "legs", layout: { "line-cap": "round", "line-join": "round" } } as const;
          m.addLayer({ ...base, id: "legs-hit", type: "line", paint: { "line-color": "#000", "line-opacity": 0, "line-width": 22 } });
          m.addLayer({ ...base, id: "legs-road", type: "line", filter: ["!", ["get", "transit"]],
            paint: { "line-color": ["case", ["get", "active"], "#0f766e", "#94a3b8"], "line-width": ["case", ["get", "active"], 6, 3.5] } });
          m.addLayer({ id: "legs-transit", type: "line", source: "legs", filter: ["get", "transit"],
            paint: { "line-color": ["case", ["get", "active"], "#7c3aed", "#94a3b8"], "line-width": ["case", ["get", "active"], 5, 3],
              "line-dasharray": [2, 1.5] } });
          m.addLayer({ id: "stops-dots", type: "circle", source: "stops",
            paint: {
              "circle-radius": ["case", ["get", "selected"], 8, 5.5],
              "circle-color": ["case", ["get", "selected"], "#7c3aed", ["==", ["get", "veg"], 2], "#15803d", ["==", ["get", "veg"], 1], "#0f766e", "#d97706"],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
            } });
          m.addLayer({ id: "city-dots", type: "circle", source: "cities",
            paint: {
              "circle-radius": ["case", ["get", "active"], 6.5, 4.5],
              "circle-color": ["case", ["get", "active"], "#0f1f1c", "#475569"],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
            } });
          m.addLayer({ id: "city-labels", type: "symbol", source: "cities",
            layout: { "text-field": ["get", "name"], "text-size": 11, "text-offset": [0, 1.2], "text-anchor": "top", "text-font": ["Noto Sans Bold"] },
            paint: { "text-color": "#0f1f1c", "text-halo-color": "#ffffff", "text-halo-width": 1.5 } });

          m.on("click", "legs-hit", (e: any) => { const id = e.features?.[0]?.properties?.id; if (id) pick.current(id); });
          m.on("click", "city-dots", (e: any) => { const id = e.features?.[0]?.properties?.legId; if (id) pick.current(id); });
          m.on("click", "stops-dots", (e: any) => {
            const p = e.features?.[0]?.properties;
            if (p?.id && p?.legId) nav?.haltRef.current?.(p.legId, p.id);
          });
          for (const lyr of ["legs-hit", "city-dots", "stops-dots"]) {
            m.on("mouseenter", lyr, () => (m.getCanvas().style.cursor = "pointer"));
            m.on("mouseleave", lyr, () => (m.getCanvas().style.cursor = ""));
          }
          ready.current = true;
          applyRef.current();
        });
      })();
      return () => { dead = true; map.current?.remove(); map.current = null; ready.current = false; };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    // Latest data, applied when the map finishes loading or whenever the legs change.
    applyRef.current = () => {
      const m = map.current;
      const src = ready.current ? m?.getSource("legs") : null;
      if (!src) return;
      src.setData(data);
      m.getSource("cities")?.setData(cityData);
      m.getSource("stops")?.setData(stopData);
      fitAll();
    };
    useEffect(() => {
      applyRef.current();
    }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

    useEffect(() => {
      const t = setTimeout(() => map.current?.resize(), 60);
      return () => clearTimeout(t);
    }, [expanded]);

    return <section className={`ws-card ws-map-card ws-sec-map${expanded ? " ws-map-expanded" : ""}`}>
      <div className="ws-map-wrap">
        <div ref={box} className="ws-map" data-testid="map" aria-label="Map of trip legs" />
        {activeRow && <div className="ws-map-hud">
          <span className="ws-map-pill">
            <b>Day {activeRow.day}</b> · {activeRow.from} → {activeRow.to}
            {activeOpt?.km ? <span className="ws-mono"> · {Math.round(activeOpt.km)} km</span> : null}
          </span>
          <span className="ws-map-btns">
            <button type="button" className="ws-map-btn" onClick={fitAll} title="Fit all legs">⌖ Fit</button>
            <button type="button" className="ws-map-btn" onClick={() => setExpanded((v) => !v)} aria-pressed={expanded}>
              {expanded ? "✕ Shrink" : "⤢ Expand"}
            </button>
          </span>
        </div>}
      </div>
      <div className="ws-map-legend">
        <span><i className="ws-key-road" /> road</span>
        <span><i className="ws-key-transit" /> bus / train</span>
        {stopFeatures.length > 0 && <span><i className="ws-key-stop" /> food stops (tap pin)</span>}
      </div>
    </section>;
  } });

/* ---------- Day strip: each day's legs on a 05:00 to 24:00 clock ---------- */
const STRIP0 = 300, STRIP1 = 1440;
const pct = (m: number) => `${(Math.max(0, Math.min(1, (m - STRIP0) / (STRIP1 - STRIP0))) * 100).toFixed(2)}%`;
function DayStrip({ legs, day, active, onPick }: { legs: calc.Row[]; day: number; active: string; onPick: (id: string) => void }) {
  const blocks = legs.filter((l) => !l.gap && (l.departDay === day || l.arriveDay === day)).map((l) => {
    const a = l.departDay === day ? toMin(l.departText) : 0, b = l.arriveDay === day ? toMin(l.arriveText) : 1440;
    const late = l.lateBy > 0 && l.arriveDay === day ? Math.max(a, b - l.lateBy) : null;
    return { l, a, b, late };
  });
  return <div className="ws-strip" aria-hidden>
    {[6, 9, 12, 15, 18, 21].map((h) => <span key={h} className="ws-tick" style={{ left: pct(h * 60) }}><i>{h}</i></span>)}
    {blocks.map(({ l, a, b, late }) => <button key={l.id} tabIndex={-1} className={`ws-blk ws-blk-${l.mode}${l.id === active ? " ws-blk-on" : ""}`}
      title={`${l.from} → ${l.to} (${l.departText}–${l.arriveText})`}
      style={{ left: pct(a), width: `calc(${pct(b)} - ${pct(a)})` }} onClick={() => onPick(l.id)}>
      {late != null && <span className="ws-blk-late" style={{ left: `${((late - a) / Math.max(1, b - a)) * 100}%` }} />}
      <span className="ws-blk-ico">{ICON[l.mode]}</span></button>)}
  </div>;
}

/* ---------- LegChain ---------- */
const LegChain = defineComponent({ name: "LegChain", description: "Legs grouped by day with knock-on warnings. Omit for one-leg trips",
  props: z.object({ legs: any, selected: reactive(z.string()), active: z.string() }),
  component: ({ props }) => {
    const f = useStateField("leg", props.selected);
    const nav = useContext(NavCtx);
    const loading = useIsQueryLoading();
    const list = rows(props.legs);
    if (nav) nav.legsRef.current = list;
    if (!list.length) return loading ? <Skeleton lines={4} /> : null;
    const days = [...new Set(list.map((l) => l.day))];
    const apply = (s: Strategy) => nav?.strategyRef.current?.(s);
    return <section className="ws-card ws-sec-chain">
      <div className="ws-sec-head">
        <h2 className="ws-h2">Your legs</h2>
        <div className="ws-strat" role="group" aria-label="One-tap trip optimizer">
          <button type="button" onClick={() => apply("fastest")} title="Pick earliest arrival for every leg (0 model calls)">⚡ Fastest</button>
          <button type="button" onClick={() => apply("cheapest")} title="Pick lowest fare for every leg (0 model calls)">💰 Cheapest</button>
          <button type="button" onClick={() => apply("car")} title="Prefer own car / cab where available">🚗 Road</button>
          <button type="button" onClick={() => apply("reset")} title="Reset custom picks">↺ Reset</button>
        </div>
      </div>
      {days.map((d) => {
        const dayLegs = list.filter((l) => l.day === d);
        return <div key={d} className="ws-day">
          <div className="ws-day-label">Day {d}</div>
          <DayStrip legs={list} day={d} active={props.active} onPick={(id) => f.setValue(id)} />
          <ol className="ws-chain">{dayLegs.map((l, idx) => {
            const bad = l.gap || l.slipped || l.lateBy > 0 || l.visitShort;
            const prev = idx > 0 ? dayLegs[idx - 1] : null;
            const bufferMin = prev && !prev.gap && !l.gap && prev.arriveDay === l.departDay
              ? toMin(l.departText) - toMin(prev.arriveText) : null;
            return <React.Fragment key={l.id}>
              {bufferMin != null && bufferMin >= 0 && (
                <li className={`ws-buffer${bufferMin < 25 ? " ws-buffer-tight" : ""}`}>
                  <span>{bufferMin < 25 ? "⚠" : "⏱"} {dur(bufferMin)} transfer buffer in {l.from}</span>
                </li>
              )}
              <li className={`ws-chain-item${bad ? " ws-bad" : ""}`}>
                <button className="ws-leg" data-testid={`leg-${l.id}`} aria-pressed={l.id === props.active} onClick={() => f.setValue(l.id)}>
                  <span className="ws-leg-icon" aria-hidden>{l.gap ? "✕" : ICON[l.mode]}</span>
                  <span className="ws-leg-body">
                    <span className="ws-leg-title">{l.from} → {l.to}</span>
                    <span className="ws-leg-time ws-mono">{l.gap ? "no option" : <>{MODE[l.mode]} · {l.departText} → {l.arriveText}{l.arriveDay !== l.day ? ` (day ${l.arriveDay})` : ""}</>}
                      {" "}<Basis basis={l.basis} delayMin={l.delayMin} /></span>
                    <Flags l={l} />
                  </span>
                </button>
              </li>
            </React.Fragment>;
          })}</ol>
        </div>;
      })}
    </section>;
  } });

/* ---------- LegOptions ---------- */
const LegOptions = defineComponent({ name: "LegOptions", description: "Car, cab, bus and train choices for the active leg",
  props: z.object({ legs: any, picks: reactive(z.record(z.string(), z.string())), active: z.string() }),
  component: ({ props }) => {
    const f = useStateField("picks", props.picks);
    const nav = useContext(NavCtx);
    const loading = useIsQueryLoading();
    const list = rows(props.legs);
    const leg = list.find((l) => l.id === props.active);
    const notes = useCostNotes(props.active);

    if (nav) {
      nav.strategyRef.current = (s: Strategy) => {
        if (s === "reset") { f.setValue({}); return; }
        const next: Record<string, string> = {};
        for (const l of list) {
          const open = l.options.filter((o) => !o.blocked && o.durationMin != null);
          if (!open.length) continue;
          const sorted = [...open].sort((a, b) => {
            if (s === "cheapest") return (a.perHead ?? 1e9) - (b.perHead ?? 1e9) || (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9);
            if (s === "car") return Number(b.mode === "car") - Number(a.mode === "car") || Number(b.mode === "cab") - Number(a.mode === "cab") || (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9);
            return (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9);
          });
          next[l.id] = sorted[0].id;
        }
        f.setValue(next);
      };
    }

    if (!leg) return loading ? <Skeleton lines={5} /> : null;
    const durs = leg.options.filter((o) => !o.blocked && o.durationMin != null).map((o) => o.durationMin!);
    const maxDur = durs.length ? Math.max(...durs) : 0;
    const minDur = durs.length ? Math.min(...durs) : 0;

    return <section className="ws-card ws-sec-options">
      <div className="ws-sec-head">
        <h2 className="ws-h2">Day {leg.day} · {leg.from} → {leg.to}</h2>
        <span className="ws-muted ws-small">{leg.options.filter((o) => !o.blocked).length} of {leg.options.length} available</span>
      </div>
      <Flags l={leg} />
      <div className="ws-options">{leg.options.map((o) => {
        const barW = o.durationMin && maxDur > 0 ? Math.max(14, Math.round((o.durationMin / maxDur) * 100)) : 0;
        const fastest = !o.blocked && o.durationMin != null && o.durationMin === minDur && durs.length > 1;
        return <button key={o.id} className={`ws-opt${o.selected ? " ws-opt-on" : ""}`} data-testid={`o-${o.id}`} disabled={o.blocked} aria-pressed={o.selected}
          onClick={() => f.setValue({ ...((f.value as object) ?? {}), [leg.id]: o.id })}>
          <span className="ws-opt-head">
            <span className="ws-opt-mode"><span aria-hidden>{ICON[o.mode]}</span> {o.label}{o.ref ? <span className="ws-ref"> {o.mode === "train" ? "#" : ""}{o.ref}</span> : null}</span>
            <span className="ws-opt-badges">
              {fastest && <span className="ws-badge ws-b-timetable">Fastest</span>}
              {o.selected && <span className="ws-chosen">Chosen</span>}
            </span>
          </span>
          {o.departText ? <span className="ws-opt-time ws-mono">
            <b>{o.departText}</b> → <b>{o.arriveText}</b>{o.arriveDay != null && o.arriveDay !== leg.day ? ` (day ${o.arriveDay})` : ""}
            <span className="ws-muted"> · {dur(o.durationMin)}</span>
          </span> : null}
          {barW > 0 && !o.blocked && <span className="ws-dur-bar" aria-hidden><span style={{ width: `${barW}%` }} /></span>}
          <span className="ws-opt-meta">
            <Basis basis={o.basis} delayMin={o.delayMin} />
            {o.approx && <span className="ws-badge ws-b-approx">approx.</span>}
            <span className={`${o.perHead == null ? "ws-unknown" : "ws-cost"} ws-mono`}>{o.perHead == null ? "fare unknown"
              : `${o.mode === "train" ? "from " : o.mode === "bus" || o.mode === "cab" ? "≈ " : ""}${rupees(o.perHead)} / head`}</span>
          </span>
          {notes[o.id] && <span className="ws-muted ws-small">{o.perHead == null && (o.mode === "bus" || o.mode === "train") ? "No fare source for this route yet" : notes[o.id]}</span>}
          {o.boardAt && <span className="ws-muted ws-small">Board {o.boardAt} → {o.alightAt}</span>}
          {o.blocked && <span className="ws-why">✕ {o.why}</span>}
        </button>;
      })}
      </div>
      {leg.missing.length > 0 && <p className="ws-muted ws-small">None in our data: {leg.missing.map((m) => MODE[m].toLowerCase()).join(", ")}.</p>}
    </section>;
  } });

/* ---------- StopMatrix ---------- */
const FIT: Record<string, [string, string]> = { yes: ["✓", "yes"], maybe: ["?", "maybe"], no: ["✕", "no"], unknown: ["·", "unknown"] };
const StopMatrix = defineComponent({ name: "StopMatrix", description: "Traveller x stop matrix for the active road leg; tap to add a halt",
  props: z.object({ rows: any, halts: reactive(z.record(z.string(), z.string())), legId: z.string() }),
  component: ({ props }) => {
    const f = useStateField("halts", props.halts);
    const nav = useContext(NavCtx);
    const cur = (f.value ?? {}) as Record<string, string>;
    if (nav) {
      nav.haltsRef.current = cur;
      nav.haltRef.current = (legId: string, stopId: string) => {
        const prev = (f.value ?? {}) as Record<string, string>;
        f.setValue({ ...prev, [legId]: prev[legId] === stopId ? "" : stopId });
      };
    }
    const list = ((props.rows as any[]) ?? []);
    const ds = useDataSources();
    const planLeg = ((Object.values(ds?.queries ?? {}).find((x) => x.toolName === "plan_trip")?.data as any)?.legs ?? []).find((l: any) => l.id === props.legId);
    const people: string[] = list[0]?.cells?.map((c: any) => c.name) ?? [];
    return <section className="ws-card ws-sec-matrix">
      <h2 className="ws-h2">Who can eat where</h2>
      {!list.length ? <p className="ws-muted ws-small">{planLeg?.stopsNote ?? "No food stops to show. Food stops apply to car and cab legs, within your max detour."}</p> :
      <>
        <div className="ws-matrix-wrap"><table className="ws-matrix">
          <thead><tr><th scope="col">Stop · detour</th>{people.map((p) => <th key={p} scope="col">{p}</th>)}</tr></thead>
          <tbody>{list.map((r) => {
            const on = cur[props.legId] === r.id;
            return <tr key={r.id} data-testid={`s-${r.id}`} className={`${r.veto ? "ws-veto" : ""}${on ? " ws-halt" : ""}`}
              onClick={() => !r.veto && f.setValue({ ...cur, [props.legId]: cur[props.legId] === r.id ? "" : r.id })}>
              <th scope="row"><button className="ws-stop" disabled={r.veto} aria-pressed={on}>
                <span className="ws-stop-name">{on ? "● " : ""}{r.name}</span>
                <span className="ws-muted ws-small">+{r.detourMin} min · km {r.atKm}{r.toilets ? " · 🚻" : ""} · {r.source === "curated" ? "checked" : "OSM tag"}{r.veto ? " · vetoed" : ""}</span>
              </button></th>
              {r.cells.map((c: any) => <td key={c.name} className={`ws-fit ws-fit-${c.fit}`}><span aria-hidden>{FIT[c.fit][0]}</span> {FIT[c.fit][1]}</td>)}
            </tr>;
          })}</tbody>
        </table></div>
        <p className="ws-muted ws-small">Tap a stop (or pin on the map) to add a meal halt to this leg. Diet is from OpenStreetMap tags; “unknown” means untagged, not non-veg.</p>
      </>}
    </section>;
  } });

/* ---------- TripSummary ---------- */
const TripSummary = defineComponent({ name: "TripSummary", description: "Finish time, problems and cost per head",
  props: z.object({ totals: any }),
  component: ({ props }) => {
    const t = props.totals as any;
    const loading = useIsQueryLoading();
    const live = useLive();
    const nav = useContext(NavCtx);
    const plan = usePlanData();
    const [copied, setCopied] = useState(false);

    if (!t) return loading ? <Skeleton lines={2} /> : null;
    const liveText = t.liveLegs ? `${t.liveLegs} ${t.liveLegs === 1 ? "leg" : "legs"} ${t.liveMode === "recorded" ? `recorded ${live.asOf}` : `live ${live.asOf}`}`
      : live.loading ? "checking live data…" : "no live data · typical times";

    const copyBrief = async () => {
      const legs = nav?.legsRef.current ?? [];
      const halts = nav?.haltsRef.current ?? {};
      const lines = [
        `🧭 WaySplit Crew Brief (${plan?.startDate ?? "Trip"})`,
        `Arrive: ${t.endsText || "—"} | Est. ${rupees(t.perHead)}${t.unknownFares ? "+?" : ""} / head`,
        "",
        ...legs.map((l) => {
          const opt = l.options.find((o) => o.selected);
          const haltId = halts[l.id];
          const stop = haltId ? plan?.legs?.find((pl: any) => pl.id === l.id)?.stops?.find((s: any) => s.id === haltId) : null;
          const main = l.gap
            ? `Day ${l.day}: ${l.from} → ${l.to} — ⚠ No option works`
            : `Day ${l.day}: ${l.from} → ${l.to} via ${MODE[l.mode]}${opt?.ref ? ` #${opt.ref}` : ""} (${l.departText} → ${l.arriveText})${l.perHead != null ? ` · ${rupees(l.perHead)}/head` : ""}`;
          return stop ? `${main}\n   🍽️ Meal halt: ${stop.name}` : main;
        }),
      ];
      try {
        await navigator.clipboard.writeText(lines.join("\n"));
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
      } catch {
        // ignore clipboard errors
      }
    };

    return <section className="ws-card ws-summary ws-sec-summary" data-testid="summary">
      <div className="ws-sum-main">
        <div><div className="ws-muted ws-small">You arrive</div><div className="ws-big ws-mono">{t.endsText || "—"}</div></div>
        <div className="ws-right"><div className="ws-muted ws-small">Per head</div>
          <div className="ws-big ws-mono">{rupees(t.perHead)}{t.unknownFares ? <span className="ws-plus">+?</span> : null}</div></div>
      </div>
      <div className="ws-sum-bottom">
        <div className="ws-sum-chips">
          <span className={`ws-chip ${t.problems ? "ws-chip-bad" : "ws-chip-ok"}`}>{t.problems ? `⚠ ${t.problems} of ${t.legs} legs have a problem` : `✓ ${t.legs === 1 ? "Leg works" : `All ${t.legs} legs work`}`}</span>
          {t.unknownFares ? <span className="ws-chip ws-chip-warn">{t.unknownFares} unknown {t.unknownFares === 1 ? "fare" : "fares"}</span> : null}
          <span className={`ws-chip ${t.liveLegs ? (t.liveMode === "recorded" ? "ws-chip-rec" : "ws-chip-live") : ""}`}>{liveText}</span>
        </div>
        <button type="button" className="ws-brief-btn" onClick={copyBrief} title="Copy WhatsApp-ready crew brief (0 model calls)">
          {copied ? "✓ Copied brief!" : "📋 Copy crew brief"}
        </button>
      </div>
    </section>;
  } });

/* ---------- Levers ---------- */
const Lever = defineComponent({ name: "Lever", description: "Numeric slider bound to a $variable",
  props: z.object({ label: z.string(), value: reactive(z.number()), min: z.number(), max: z.number(), step: z.number(), unit: z.string().optional() }),
  component: ({ props }) => {
    const f = useStateField(props.label, props.value);
    const v = Number(f.value ?? 0);
    const set = (n: number) => f.setValue(Math.min(props.max, Math.max(props.min, n)));
    const shown = props.min < 0 && v > 0 ? `+${v}` : String(v);
    return <div className="ws-lever">
      <div className="ws-lever-top"><span>{props.label}</span><b className="ws-mono">{shown}{props.unit}</b></div>
      <div className="ws-lever-row">
        <button className="ws-step" aria-label={`${props.label} minus`} disabled={v <= props.min} onClick={() => set(v - props.step)}>−</button>
        <input type="range" aria-label={props.label} min={props.min} max={props.max} step={props.step} value={v}
          onChange={(e) => f.setValue(Number(e.target.value))} />
        <button className="ws-step" aria-label={`${props.label} plus`} disabled={v >= props.max} onClick={() => set(v + props.step)}>+</button>
      </div>
    </div>;
  } });

const Toggle = defineComponent({ name: "Toggle", description: "On/off veto bound to a $variable",
  props: z.object({ label: z.string(), value: reactive(z.boolean()) }),
  component: ({ props }) => {
    const f = useStateField(props.label, props.value);
    return <button className="ws-toggle" role="switch" aria-checked={!!f.value} data-testid={`t-${props.label}`} aria-pressed={!!f.value}
      onClick={() => f.setValue(!f.value)}><span>{props.label}</span><span className="ws-pill" aria-hidden><span /></span></button>;
  } });

const LeverPanel = defineComponent({ name: "LeverPanel", description: "Group of levers and vetoes",
  props: z.object({ levers: z.array(z.union([Lever.ref, Toggle.ref])) }),
  component: ({ props, renderNode }) => <section className="ws-card ws-sec-levers"><h2 className="ws-h2">What-if levers</h2><div className="ws-levers">{renderNode(props.levers)}</div></section> });

const Notice = defineComponent({ name: "Notice", description: "Short caveat or tip. Never put computed numbers here",
  props: z.object({ tone: z.enum(["info", "warn"]), text: z.string() }),
  component: ({ props }) => <p className={`ws-notice ws-notice-${props.tone} ws-sec-notice`}>{props.tone === "warn" ? "⚠ " : "ℹ "}{props.text}</p> });

const TapButton = defineComponent({ name: "TapButton", description: "Button",
  props: z.object({ label: z.string(), action: action(), variant: z.enum(["primary", "secondary"]).optional() }),
  component: ({ props }) => { const t = useTriggerAction();
    return <button className={`ws-btn ws-btn-${props.variant ?? "secondary"}`} data-testid={`b-${props.label}`} onClick={() => t(props.label, undefined, props.action)}>{props.label}</button>; } });

const ActionBar = defineComponent({ name: "ActionBar", description: "Sticky bottom buttons",
  props: z.object({ buttons: z.array(TapButton.ref) }),
  component: ({ props, renderNode }) => <div className="ws-actionbar ws-sec-bar">{renderNode(props.buttons)}</div> });

/* ---------- Tour itinerary: the model writes the story, @Timeline supplies the facts ---------- */
const DayCard = defineComponent({ name: "DayCard", description: "One tour day: place, a short title and 2-4 highlights in words. Never put times, prices or distances in the text",
  props: z.object({ day: z.number(), place: z.string(), title: z.string(), highlights: z.array(z.string()), legs: any, emoji: z.string().optional() }),
  component: ({ props }) => {
    const list = rows(props.legs);
    // The leg that brings the group to this day's place.
    const leg = list.find((l) => l.day === props.day && l.to.toLowerCase() === props.place.toLowerCase())
      ?? list.find((l) => l.day === props.day);
    const bad = !!leg && (leg.gap || leg.slipped || leg.lateBy > 0 || leg.visitShort);
    return <article className={`ws-daycard${bad ? " ws-daycard-bad" : ""}`}>
      <div className="ws-daycard-head">
        <span className="ws-daycard-num">Day {props.day}</span>
        <span className="ws-daycard-emoji" aria-hidden>{props.emoji ?? "📍"}</span>
      </div>
      <h3>{props.place}</h3>
      <p className="ws-daycard-title">{props.title}</p>
      <ul>{(props.highlights ?? []).slice(0, 4).map((h) => <li key={h}>{h}</li>)}</ul>
      {leg && <div className="ws-daycard-facts">
        {leg.gap ? <span className="ws-flag ws-flag-bad">⚠ No way to get here</span>
          : <span className="ws-chip">{ICON[leg.mode]} {leg.from} → arrive {leg.arriveText}{leg.arriveDay !== leg.day ? ` (day ${leg.arriveDay})` : ""}</span>}
        <Flags l={leg} />
      </div>}
    </article>;
  } });

const Itinerary = defineComponent({ name: "Itinerary", description: "Tour plan: one DayCard per day, swipeable",
  props: z.object({ days: z.array(DayCard.ref) }),
  component: ({ props, renderNode }) => <section className="ws-itinerary ws-sec-itinerary" aria-label="Day by day"><div className="ws-itin-track">{renderNode(props.days)}</div></section> });

const Section = z.union([Itinerary.ref, TripMap.ref, LegChain.ref, LegOptions.ref, StopMatrix.ref, TripSummary.ref, LeverPanel.ref, Notice.ref, ActionBar.ref]);
const Cockpit = defineComponent({ name: "Cockpit", description: "The one screen. Sections render top to bottom",
  props: z.object({ title: z.string(), summary: z.string(), sections: z.array(Section) }),
  component: ({ props, renderNode }) => {
    const strategyRef = useRef<((s: Strategy) => void) | null>(null);
    const haltRef = useRef<((legId: string, stopId: string) => void) | null>(null);
    const legsRef = useRef<calc.Row[]>([]);
    const haltsRef = useRef<Record<string, string>>({});
    const rootRef = useRef<HTMLElement>(null);
    const jumpTo = (sel: string) => {
      rootRef.current?.querySelector(sel)?.scrollIntoView({ behavior: "smooth", block: "start" });
    };
    return <NavCtx.Provider value={{ strategyRef, haltRef, legsRef, haltsRef }}>
      <main ref={rootRef} className="ws-cockpit">
        <header className="ws-head"><h1>{props.title}</h1><p>{props.summary}</p></header>
        <nav className="ws-jumpbar" aria-label="Quick sections">
          <button type="button" onClick={() => jumpTo(".ws-sec-map")}>🗺️ Map</button>
          <button type="button" onClick={() => jumpTo(".ws-sec-chain")}>🔀 Legs</button>
          <button type="button" onClick={() => jumpTo(".ws-sec-options")}>⚡ Options</button>
          <button type="button" onClick={() => jumpTo(".ws-sec-matrix")}>🍽️ Food</button>
          <button type="button" onClick={() => jumpTo(".ws-sec-levers")}>🎛️ Levers</button>
        </nav>
        <div className="ws-cockpit-grid">{renderNode(props.sections)}</div>
      </main>
    </NavCtx.Provider>;
  } });

export const library = createLibrary({ root: "Cockpit",
  components: [Cockpit, Itinerary, DayCard, TripMap, LegChain, LegOptions, StopMatrix, TripSummary, LeverPanel, Lever, Toggle, Notice, ActionBar, TapButton],
  functions: fns });
