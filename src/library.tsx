import {
  action,
  createLibrary,
  defineComponent,
  defineFunction,
  reactive,
  useDataSources,
  useIsQueryLoading,
  useStateField,
  useTriggerAction,
} from "@openuidev/react-lang";
import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { z } from "zod/v4";
import * as calc from "./calc";

const any = z.any();
const fns = [
  defineFunction({
    name: "Timeline",
    description: "Every leg with chosen option, times and knock-on effects",
    params: z.object({
      plan: any,
      live: any,
      people: any,
      picks: any,
      halts: any,
      haltMins: z.number(),
      shiftMin: z.number(),
      dodge: z.boolean(),
    }),
    fn: (a) =>
      calc.timeline(
        a.plan,
        a.live ?? null,
        a.people ?? [],
        a.picks ?? {},
        a.halts ?? {},
        a.haltMins,
        a.shiftMin,
        a.dodge,
      ),
  }),
  defineFunction({
    name: "ActiveLeg",
    description: "Leg being inspected: the tapped one, else the first with a problem",
    params: z.object({ legs: any, wanted: z.string() }),
    returns: z.string(),
    fn: (a) => calc.activeLeg(a.legs, a.wanted),
  }),
  defineFunction({
    name: "Totals",
    description: "Cost per head, problem count, finish time and how much is live",
    params: z.object({ legs: any, live: any }),
    fn: (a) => calc.totals(a.legs, a.live ?? null),
  }),
  defineFunction({
    name: "StopFit",
    description: "Who can eat where on the active road leg",
    params: z.object({
      plan: any,
      legs: any,
      legId: z.string(),
      people: any,
      maxDetour: z.number(),
      strictVeg: z.boolean(),
      needToilet: z.boolean().default(false),
    }),
    fn: (a) => calc.stopFit(a.plan, a.legs, a.legId, a.people ?? [], a.maxDetour, a.strictVeg, a.needToilet),
  }),
  defineFunction({
    name: "MapsUrl",
    description: "Google Maps link for one leg",
    params: z.object({ plan: any, legs: any, legId: z.string(), halts: any }),
    returns: z.string(),
    fn: (a) => calc.mapsUrl(a.plan, a.legs, a.legId, a.halts ?? {}),
  }),
];
const rows = (v: unknown) => (Array.isArray(v) ? v : []) as calc.Row[];

/* ---------- shared bits ---------- */
import { RouteArt, ModeIcon, onCoast, savedDate } from "./RouteArt";
import {
  ChevronDown,
  ChevronUp,
  Clock3,
  Radio,
  Archive,
  Disc3,
  Check,
  LockKeyhole,
  Maximize2,
  Minimize2,
  LocateFixed,
  MapPin,
  RefreshCw,
  Plus,
  Copy,
  Route,
  SlidersHorizontal,
  Utensils,
  TriangleAlert,
  Moon,
} from "lucide-react";
export const DemoContext = createContext(false);
export const StreamContext = createContext(false);
function Tick({ value }: { value: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef(value);
  useEffect(() => {
    const el = ref.current,
      from = last.current;
    last.current = value;
    if (!el || from === value || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const clock = value.includes(":");
    const parse = (s: string) => (clock ? toMin(s) : Number(s.replace(/[^0-9]/g, "")));
    const start = parse(from),
      end = parse(value);
    if (!Number.isFinite(start + end)) return;
    let id = 0;
    const t = performance.now();
    const step = (now: number) => {
      const progress = Math.min(1, (now - t) / 240);
      const n = Math.round(end + (start - end) * (1 - progress) ** 3);
      el.textContent = progress === 1 ? value : clock ? calc.hhmm(n) : rupees(n);
      if (progress < 1) id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => cancelAnimationFrame(id);
  }, [value]);
  return (
    <span className="tick">
      <span className="sr">{value}</span>
      <span aria-hidden ref={ref}>
        {value}
      </span>
    </span>
  );
}
const MODE: Record<string, string> = { car: "Car", cab: "Cab", bus: "Bus", train: "Train" };
const dur = (m: number | null) =>
  m == null ? "" : m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim() : `${m} min`;
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};

type Strategy = "fastest" | "cheapest" | "car" | "reset";
type NavBus = {
  options: React.ReactNode;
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
  return Object.fromEntries(
    ((leg?.options ?? []) as any[]).map((o) => [o.id, String(o.costNote ?? "")]),
  ) as Record<string, string>;
}
function usePlanData() {
  const ds = useDataSources();
  const q = Object.values(ds?.queries ?? {}).find((x) => x.toolName === "plan_trip");
  return (q?.data ?? null) as any;
}
function Basis({ basis, delayMin, full = false }: { basis: string; delayMin?: number; full?: boolean }) {
  const live = useLive(),
    demo = useContext(DemoContext);
  const plan = usePlanData();
  if (!basis) return null;
  const kind = basis === "live" ? live.mode : basis;
  const Icon = kind === "live" ? Radio : kind === "recorded" ? Disc3 : Archive;
  return (
    <span className={"basis " + kind}>
      <Icon size={13} />
      {basis === "live" ? (
        (kind === "recorded" ? "Recorded " : "Live ") + live.asOf
      ) : (
        <>
          {full
            ? "Saved " + (demo ? savedDate + " " : plan?.snapshotDate ? plan.snapshotDate + " " : "") + "· "
            : ""}
          {basis}
        </>
      )}
      {!!delayMin && basis === "typical" && !full && <span> · +{delayMin} min traffic</span>}
      {!!delayMin && basis !== "typical" && (
        <span className="late">
          {" "}
          ⚠ {Math.abs(delayMin)} min {delayMin > 0 ? "late" : "early"}
        </span>
      )}
    </span>
  );
}
const Skeleton = ({ lines = 3 }: { lines?: number }) => (
  <div className="ws-card ws-skel" aria-busy="true">
    {Array.from({ length: lines }, (_, i) => (
      <div key={i} className="ws-skel-line" style={{ width: `${90 - i * 15}%` }} />
    ))}
  </div>
);
function Flags({ l }: { l: calc.Row }) {
  const f: [string, string][] = [];
  if (l.gap) f.push(["bad", "No option works"]);
  if (l.slipped) f.push(["bad", `Slipped to day ${l.departDay}`]);
  if (l.unrealisticArriveBy)
    f.push([
      "bad",
      `${l.lateBy ? "Late by " + dur(l.lateBy) : "Deadline at risk"} · fastest road/rail arrives ${l.fastestArriveText}`,
    ]);
  else if (l.lateBy > 0) f.push(["bad", `Late by ${dur(l.lateBy)}`]);
  if (l.dodgeAdvice) f.push(["warn", l.dodgeAdvice]);
  if (l.visitShort) f.push(["bad", l.visitNote]);
  else if (l.visitNote) f.push(["ok", l.visitNote]);
  if (l.night) f.push(["night", "Night arrival"]);
  if (!f.length) return null;
  return (
    <div className="ws-flags">
      {f.map(([t, s]) => (
        <span key={s} className={`ws-flag ws-flag-${t}`}>
          {t === "night" ? <Moon size={14} /> : t === "ok" ? <Check size={14} /> : <TriangleAlert size={14} />}
          {s}
        </span>
      ))}
    </div>
  );
}

/* ---------- TripMap ---------- */
const STYLE = "https://tiles.openfreemap.org/styles/liberty";
const TripMap = defineComponent({
  name: "TripMap",
  description: "Map of all legs; tap a leg to inspect it",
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
    const plan = props.plan as any,
      legs = rows(props.legs);
    const local = !!onCoast(plan);
    const [detail, setDetail] = useState(false);
    const replay = useContext(DemoContext);
    const useTiles = !!plan?.legs?.length && (!local || detail);
    const activeRow = legs.find((x) => x.id === props.active) ?? legs[0];
    const activePlanLeg = (plan?.legs ?? []).find((l: any) => l.id === props.active);
    const activeOpt =
      activePlanLeg?.options?.find((o: any) => o.id === activeRow?.picked) ?? activePlanLeg?.options?.[0];
    const activeHaltId = nav?.haltsRef.current?.[props.active] ?? "";

    const features = (plan?.legs ?? []).flatMap((leg: any) => {
      const r = legs.find((x) => x.id === leg.id);
      const o = leg.options?.find((x: any) => x.id === r?.picked) ?? leg.options?.[0];
      if (!o?.line?.length) return [];
      const transit = o.mode === "bus" || o.mode === "train";
      const line = transit ? [o.line[0], o.line[o.line.length - 1]] : o.line;
      return [
        {
          type: "Feature",
          properties: { id: leg.id, transit, active: leg.id === props.active },
          geometry: { type: "LineString", coordinates: line },
        },
      ];
    });

    // City/place pins for every leg's endpoints
    const cityMap = new Map<string, { name: string; coord: [number, number]; active: boolean; legId: string }>();
    for (const leg of plan?.legs ?? []) {
      const r = legs.find((x) => x.id === leg.id);
      const o = leg.options?.find((x: any) => x.id === r?.picked) ?? leg.options?.[0];
      if (!o?.line?.length) continue;
      const isAct = leg.id === props.active;
      if (!cityMap.has(leg.from) || isAct)
        cityMap.set(leg.from, { name: leg.from, coord: o.line[0], active: isAct, legId: leg.id });
      if (!cityMap.has(leg.to) || isAct)
        cityMap.set(leg.to, { name: leg.to, coord: o.line[o.line.length - 1], active: isAct, legId: leg.id });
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
        const lons = pts.map((p) => p[0]),
          lats = pts.map((p) => p[1]);
        m.fitBounds(
          [
            [Math.min(...lons), Math.min(...lats)],
            [Math.max(...lons), Math.max(...lats)],
          ],
          { padding: 40, duration: 0 },
        );
      }
    };

    useEffect(() => {
      if (!useTiles) return;
      let dead = false;
      (async () => {
        const maplibre = (await import("maplibre-gl")).default;
        if (dead || !box.current || map.current) return;
        const m = new maplibre.Map({
          container: box.current,
          style: STYLE,
          center: [79.9, 12.6],
          zoom: 6.5,
          attributionControl: { compact: true },
          cooperativeGestures: true,
        });
        map.current = m;
        m.on("load", () => {
          box.current?.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
          m.addSource("legs", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          m.addSource("cities", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          m.addSource("stops", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          const base = { source: "legs", layout: { "line-cap": "round", "line-join": "round" } } as const;
          m.addLayer({
            ...base,
            id: "legs-hit",
            type: "line",
            paint: { "line-color": "#000", "line-opacity": 0, "line-width": 22 },
          });
          m.addLayer({
            ...base,
            id: "legs-road",
            type: "line",
            filter: ["!", ["get", "transit"]],
            paint: {
              "line-color": ["case", ["get", "active"], "#0f766e", "#94a3b8"],
              "line-width": ["case", ["get", "active"], 6, 3.5],
            },
          });
          m.addLayer({
            id: "legs-transit",
            type: "line",
            source: "legs",
            filter: ["get", "transit"],
            paint: {
              "line-color": ["case", ["get", "active"], "#7c3aed", "#94a3b8"],
              "line-width": ["case", ["get", "active"], 5, 3],
              "line-dasharray": [2, 1.5],
            },
          });
          m.addLayer({
            id: "stops-dots",
            type: "circle",
            source: "stops",
            paint: {
              "circle-radius": ["case", ["get", "selected"], 8, 5.5],
              "circle-color": [
                "case",
                ["get", "selected"],
                "#7c3aed",
                ["==", ["get", "veg"], 2],
                "#15803d",
                ["==", ["get", "veg"], 1],
                "#0f766e",
                "#d97706",
              ],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
            },
          });
          m.addLayer({
            id: "city-dots",
            type: "circle",
            source: "cities",
            paint: {
              "circle-radius": ["case", ["get", "active"], 6.5, 4.5],
              "circle-color": ["case", ["get", "active"], "#0f1f1c", "#475569"],
              "circle-stroke-width": 2,
              "circle-stroke-color": "#ffffff",
            },
          });
          m.addLayer({
            id: "city-labels",
            type: "symbol",
            source: "cities",
            layout: {
              "text-field": ["get", "name"],
              "text-size": 11,
              "text-offset": [0, 1.2],
              "text-anchor": "top",
              "text-font": ["Noto Sans Bold"],
            },
            paint: { "text-color": "#0f1f1c", "text-halo-color": "#ffffff", "text-halo-width": 1.5 },
          });

          m.on("click", "legs-hit", (e: any) => {
            const id = e.features?.[0]?.properties?.id;
            if (id) pick.current(id);
          });
          m.on("click", "city-dots", (e: any) => {
            const id = e.features?.[0]?.properties?.legId;
            if (id) pick.current(id);
          });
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
      return () => {
        dead = true;
        map.current?.remove();
        map.current = null;
        ready.current = false;
      };
    }, [useTiles]); // eslint-disable-line react-hooks/exhaustive-deps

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
      if (!box.current) return;
      const ro = new ResizeObserver(() => {
        map.current?.resize();
        if (ready.current) applyRef.current();
      });
      ro.observe(box.current);
      return () => ro.disconnect();
    }, [useTiles]);

    const select = (id: string) => {
      pick.current(id);
      requestAnimationFrame(() =>
        document.querySelector('[data-testid="leg-' + id + '"]')?.scrollIntoView({ block: "start" }),
      );
    };
    return (
      <section
        className={"ws-sec-map" + (expanded ? " expanded" : "")}
        data-testid="map"
        aria-label="Map of trip legs"
      >
        {replay && !local && <RouteArt />}
        {local && !detail && <RouteArt plan={plan} legs={legs} active={props.active} pick={select} />}
        {useTiles && <div ref={box} className="ws-map" />}
        <div className="mapcontrols">
          <button aria-label={expanded ? "Shrink map" : "Expand map"} onClick={() => setExpanded(!expanded)}>
            {expanded ? <Minimize2 /> : <Maximize2 />}
          </button>
          {useTiles && (
            <button aria-label="Fit route" onClick={fitAll}>
              <LocateFixed />
            </button>
          )}
          {local && !replay && (
            <button onClick={() => setDetail(!detail)}>{detail ? "Overview" : "Street map"}</button>
          )}
        </div>
        {activeRow && (
          <div className="mapcard" data-mode={activeRow.mode}>
            <ModeIcon mode={activeRow.mode} />
            <div>
              <small>
                DAY {activeRow.day} · {activeRow.gap ? "No route" : MODE[activeRow.mode]}{" "}
                {activeOpt?.km && !activeRow.gap ? " · " + activeOpt.km + " km" : ""}
              </small>
              <b>
                {activeRow.from} → {activeRow.to}
              </b>
            </div>
            {!activeRow.gap && (
              <strong>{dur(activeRow.options.find((o) => o.selected)?.durationMin ?? null)}</strong>
            )}
          </div>
        )}
      </section>
    );
  },
});

function Ripple({ list }: { list: calc.Row[] }) {
  const prev = useRef(list);
  const [message, set] = useState("");
  useEffect(() => {
    const before = prev.current;
    prev.current = list;
    if (!before.length || before.length !== list.length) return;
    const lost = (r: calc.Row) => r.options.some((o) => o.why === "your car is not here");
    const changed = list.filter(
      (r, i) =>
        lost(r) !== lost(before[i]) ||
        r.visitShort !== before[i].visitShort ||
        !!r.lateBy !== !!before[i].lateBy ||
        r.slipped !== before[i].slipped ||
        r.picked !== before[i].picked ||
        r.arriveText !== before[i].arriveText,
    );
    if (!changed.length) return;
    const first = list.find((r, i) => r.mode !== before[i].mode);
    const issue = changed.find((r) => r.visitShort || r.lateBy || r.slipped);
    let text = "";
    if (first && changed.some((r) => lost(r) && !lost(before[list.indexOf(r)])))
      text =
        "Taking the " +
        MODE[first.mode].toLowerCase() +
        " leaves your car in " +
        first.from +
        ". Later legs need another ride.";
    else if (issue)
      text = issue.visitShort
        ? issue.visitNote
        : issue.slipped
          ? "The next departure is on day " + issue.departDay + "."
          : issue.to + " is now " + dur(issue.lateBy) + " late.";
    else if (first && changed.length > 1) text = "Your route changed. Check the new times below.";
    if (!text) {
      set("");
      return;
    }
    set(text);
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
      changed.forEach((r, i) =>
        document
          .querySelector('[data-testid="leg-' + r.id + '"]')
          ?.animate([{ background: "var(--flash)" }, { background: "transparent" }], {
            duration: 850,
            delay: i * 85,
          }),
      );
  }, [list]);
  useEffect(() => {
    const id = setTimeout(() => set(""), 4600);
    return () => clearTimeout(id);
  }, [message]);
  return message ? (
    <div className="ripple" role="status">
      <Route />
      {message}
    </div>
  ) : null;
}
/* ---------- LegChain ---------- */
const LegChain = defineComponent({
  name: "LegChain",
  description: "Legs grouped by day with knock-on warnings. Omit for one-leg trips",
  props: z.object({ legs: any, selected: reactive(z.string()), active: z.string() }),
  component: ({ props }) => {
    const f = useStateField("leg", props.selected);
    const nav = useContext(NavCtx);
    const loading = useIsQueryLoading();
    const list = rows(props.legs);
    const quick = useRef<HTMLDetailsElement>(null);
    if (nav) nav.legsRef.current = list;
    if (!list.length) return loading ? <Skeleton lines={4} /> : null;
    const days = [...new Set(list.map((l) => l.day))];

    const apply = (s: Strategy) => {
      nav?.strategyRef.current?.(s);
      quick.current?.removeAttribute("open");
    };
    return (
      <section className="ws-card ws-sec-chain">
        <Ripple list={list} />
        <details ref={quick} className="strategies">
          <summary>Quick picks</summary>
          <div className="ws-strat" role="group" aria-label="Trip preferences">
            <button onClick={() => apply("fastest")}>Fastest</button>
            <button onClick={() => apply("cheapest")}>Lowest cost</button>
            <button onClick={() => apply("car")}>Road</button>
            <button onClick={() => apply("reset")}>Reset</button>
          </div>
        </details>
        {days.map((d) => {
          const dayLegs = list.filter((l) => l.day === d);
          return (
            <div key={d} className="ws-day">
              <div className="ws-day-label">Day {d}</div>
              <ol className="ws-chain">
                {dayLegs.map((l, idx) => {
                  const bad = l.gap || l.slipped || l.lateBy > 0 || l.visitShort;
                  const prev = idx > 0 ? dayLegs[idx - 1] : null;
                  const bufferMin =
                    prev && !prev.gap && !l.gap && prev.arriveDay === l.departDay
                      ? toMin(l.departText) - toMin(prev.arriveText)
                      : null;
                  return (
                    <React.Fragment key={l.id}>
                      {bufferMin != null && bufferMin >= 0 && (
                        <li className={`ws-buffer${bufferMin < 25 ? " ws-buffer-tight" : ""}`}>
                          <span>
                            {bufferMin < 25 ? "⚠" : "⏱"} {dur(bufferMin)} transfer buffer in {l.from}
                          </span>
                        </li>
                      )}
                      <li
                        className={"ticket" + (l.id === props.active ? " active" : "") + (bad ? " trouble" : "")}
                        data-mode={l.mode}
                      >
                        <button
                          className="ws-leg"
                          data-testid={`leg-${l.id}`}
                          aria-expanded={l.id === props.active}
                          aria-pressed={l.id === props.active}
                          onClick={(e) => {
                            const el = e.currentTarget;
                            f.setValue(l.id);
                            requestAnimationFrame(() => el.scrollIntoView({ block: "start" }));
                          }}
                        >
                          <span className="legtop">
                            <ModeIcon mode={l.mode} />
                            <b>
                              {l.from} → {l.to}
                            </b>
                            {l.id === props.active ? <ChevronUp /> : <ChevronDown />}
                          </span>
                          <span className="legmeta">
                            {l.gap ? (
                              "No option"
                            ) : (
                              <>
                                <strong>
                                  <Tick value={l.departText} /> – <Tick value={l.arriveText} />
                                </strong>{" "}
                                {l.arriveDay !== l.day && "Day " + l.arriveDay} {MODE[l.mode]}
                              </>
                            )}
                            <Basis basis={l.basis} delayMin={l.delayMin} full />
                          </span>
                          <Flags l={l} />
                        </button>
                        {l.id === props.active && nav?.options}
                      </li>
                    </React.Fragment>
                  );
                })}
              </ol>
            </div>
          );
        })}
      </section>
    );
  },
});

/* ---------- LegOptions ---------- */
const LegOptions = defineComponent({
  name: "LegOptions",
  description: "Car, cab, bus and train choices for the active leg",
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
        if (s === "reset") {
          f.setValue({});
          return;
        }
        const next: Record<string, string> = {};
        for (const l of list) {
          const open = l.options.filter((o) => !o.blocked && o.durationMin != null);
          if (!open.length) continue;
          const sorted = [...open].sort((a, b) => {
            if (s === "cheapest")
              return (a.perHead ?? 1e9) - (b.perHead ?? 1e9) || (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9);
            if (s === "car")
              return (
                Number(b.mode === "car") - Number(a.mode === "car") ||
                Number(b.mode === "cab") - Number(a.mode === "cab") ||
                (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9)
              );
            return (a.durationMin ?? 1e9) - (b.durationMin ?? 1e9);
          });
          next[l.id] = sorted[0].id;
        }
        f.setValue(next);
      };
    }

    if (nav && !nav.options) nav.legsRef.current = list;
    if (!leg) return loading ? <Skeleton lines={5} /> : null;
    return (
      <section className="ws-sec-options" aria-label="Travel options">
        {!nav?.options && <Ripple list={list} />}
        {!nav?.options && (
          <>
            <h2>
              {leg.from} → {leg.to}
            </h2>
            <Basis full basis={leg.basis} delayMin={leg.delayMin} />
            <Flags l={leg} />
          </>
        )}
        <div className="ws-options">
          {[...leg.options]
            .sort((a, b) => Number(a.blocked) - Number(b.blocked))
            .map((o) => (
              <button
                key={o.id}
                className="option"
                data-mode={o.mode}
                data-testid={`o-${o.id}`}
                disabled={o.blocked}
                aria-pressed={o.selected}
                onClick={() => f.setValue({ ...((f.value as object) ?? {}), [leg.id]: o.id })}
              >
                <span className="optname">
                  <ModeIcon mode={o.mode} />
                  {MODE[o.mode]}
                  {o.selected && <Check size={16} />}
                </span>
                {o.blocked ? (
                  <span className="blocked">
                    <LockKeyhole size={14} /> Blocked · {o.why}
                  </span>
                ) : (
                  <>
                    <strong>
                      <Tick value={o.departText} /> → <Tick value={o.arriveText} />
                      {o.arriveDay !== leg.day && " D" + o.arriveDay}
                    </strong>
                    <span className="sub">
                      {dur(o.durationMin)} ·{" "}
                      {o.perHead == null ? (
                        "fare unknown"
                      ) : (
                        <>
                          {o.mode === "train" ? "from " : "≈ "}
                          <Tick value={rupees(o.perHead)} />
                        </>
                      )}
                    </span>
                    <Basis basis={o.basis} delayMin={o.delayMin} />
                  </>
                )}
                <small>
                  {o.label}
                  {o.ref ? " · " + o.ref : ""}
                  {o.approx ? " · approx." : ""}
                </small>
                {o.boardAt && (
                  <small>
                    {o.boardAt} → {o.alightAt}
                  </small>
                )}
              </button>
            ))}
        </div>
        {leg.missing.length > 0 && <p>{leg.missing.join(", ")} · none in our data</p>}
        <details>
          <summary>Fare sources · per person</summary>
          {leg.options.map((o) => (
            <p key={o.id}>
              {o.label} · {notes[o.id] || "fare unknown"}
            </p>
          ))}
        </details>
      </section>
    );
  },
});

/* ---------- StopMatrix ---------- */
const FIT: Record<string, [string, string]> = {
  yes: ["✓", "yes"],
  maybe: ["?", "maybe"],
  no: ["✕", "no"],
  unknown: ["·", "unknown"],
};
const StopMatrix = defineComponent({
  name: "StopMatrix",
  description: "Traveller x stop matrix for the active road leg; tap to add a halt",
  props: z.object({ rows: any, halts: reactive(z.record(z.string(), z.string())), legId: z.string() }),
  component: ({ props }) => {
    const f = useStateField("halts", props.halts);
    const nav = useContext(NavCtx);
    const cur = (f.value ?? {}) as Record<string, string>;
    if (nav) {
      nav.haltsRef.current = cur;
      nav.haltRef.current = (legId: string, stopId: string) => {
        if (legId !== props.legId || !list.some((r) => r.id === stopId && !r.veto)) return;
        const prev = (f.value ?? {}) as Record<string, string>;
        f.setValue({ ...prev, [legId]: prev[legId] === stopId ? "" : stopId });
      };
    }
    const list = (props.rows as any[]) ?? [];
    const ds = useDataSources();
    const planLeg = (
      (Object.values(ds?.queries ?? {}).find((x) => x.toolName === "plan_trip")?.data as any)?.legs ?? []
    ).find((l: any) => l.id === props.legId);

    return (
      <section className="ws-card ws-sec-matrix">
        <h2 className="ws-h2">Who can eat where</h2>
        {!list.length ? (
          <p className="ws-muted ws-small">
            {planLeg?.stopsNote ??
              "No food stops to show. Food stops apply to car and cab legs, within your max detour."}
          </p>
        ) : (
          <>
            {list.map((r) => (
              <button
                key={r.id}
                className="stop"
                data-testid={"s-" + r.id}
                disabled={r.veto}
                aria-pressed={cur[props.legId] === r.id}
                onClick={() => nav?.haltRef.current?.(props.legId, r.id)}
              >
                <b>
                  {r.name} · +{r.detourMin} min
                </b>{" "}
                {r.toilets ? " · Restroom" : ""}
                {r.veto ? " · Vetoed" : ""}
                <span>
                  {r.cells.map((c: any, i: number) => (
                    <small key={i}>
                      {c.name}
                      <br />
                      {FIT[c.fit]?.join(" ")}
                    </small>
                  ))}
                </span>
              </button>
            ))}
            <p className="ws-muted ws-small">
              Tap a stop to add a meal halt to this leg. Diet is from OpenStreetMap tags; “unknown” means untagged,
              not non-veg.
            </p>
          </>
        )}
      </section>
    );
  },
});

/* ---------- TripSummary ---------- */
const TripSummary = defineComponent({
  name: "TripSummary",
  description: "Finish time, problems and cost per head",
  props: z.object({ totals: any }),
  component: ({ props }) => {
    const t = props.totals as any;
    const loading = useIsQueryLoading();
    const live = useLive();
    const nav = useContext(NavCtx);
    const plan = usePlanData();
    const [copied, setCopied] = useState(false);

    if (!t) return loading ? <Skeleton lines={2} /> : null;
    const liveText = t.liveLegs
      ? `${t.liveLegs} ${t.liveLegs === 1 ? "leg" : "legs"} ${t.liveMode === "recorded" ? `recorded ${live.asOf}` : `live ${live.asOf}`}`
      : live.loading
        ? "checking live data…"
        : "No live data · typical road times";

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
          const stop = haltId
            ? plan?.legs?.find((pl: any) => pl.id === l.id)?.stops?.find((s: any) => s.id === haltId)
            : null;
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

    const [day, time] = String(t.endsText).split(", ");
    return (
      <section className="ws-card ws-summary ws-sec-summary" data-testid="summary">
        <div className="metrics">
          <div>
            Arrival · {day}
            <strong>{time ? <Tick value={time} /> : "—"}</strong>
          </div>
          <div>
            Est. per person
            <strong>
              {t.legs === t.unknownFares ? (
                "Unknown"
              ) : (
                <>
                  <Tick value={rupees(t.perHead)} />
                  {t.unknownFares ? " + ?" : ""}
                </>
              )}
            </strong>
          </div>
          <div>
            Trip check
            <strong className={t.problems ? "late" : "clear"}>
              {t.problems ? (
                <>
                  <TriangleAlert />
                  {t.problems} flagged
                </>
              ) : (
                <>
                  <Check />
                  On track
                </>
              )}
            </strong>
          </div>
          <button
            className="icon"
            aria-label={copied ? "Copied" : "Copy trip brief"}
            title="Copy trip brief"
            onClick={copyBrief}
          >
            {copied ? <Check /> : <Copy />}
          </button>
        </div>
        <div className="statusline">
          {t.liveLegs && t.liveMode === "live" ? <Radio /> : <Clock3 />}
          {liveText}
          {!!t.unknownFares && " · " + t.unknownFares + " unknown fares"}
        </div>
      </section>
    );
  },
});

/* ---------- Levers ---------- */
const Lever = defineComponent({
  name: "Lever",
  description: "Numeric slider bound to a $variable",
  props: z.object({
    label: z.string(),
    value: reactive(z.number()),
    min: z.number(),
    max: z.number(),
    step: z.number(),
    unit: z.string().optional(),
  }),
  component: ({ props }) => {
    const f = useStateField(props.label, props.value);
    const v = Number(f.value ?? 0);
    const set = (n: number) => f.setValue(Math.min(props.max, Math.max(props.min, n)));
    const shown = props.min < 0 && v > 0 ? `+${v}` : String(v);
    return (
      <div className="ws-lever">
        <div className="ws-lever-top">
          <span>{props.label}</span>
          <b className="ws-mono">
            {shown}
            {props.unit}
          </b>
        </div>
        <div className="ws-lever-row">
          <button
            className="ws-step"
            aria-label={`${props.label} minus`}
            disabled={v <= props.min}
            onClick={() => set(v - props.step)}
          >
            −
          </button>
          <input
            type="range"
            aria-label={props.label}
            min={props.min}
            max={props.max}
            step={props.step}
            value={v}
            onChange={(e) => f.setValue(Number(e.target.value))}
          />
          <button
            className="ws-step"
            aria-label={`${props.label} plus`}
            disabled={v >= props.max}
            onClick={() => set(v + props.step)}
          >
            +
          </button>
        </div>
      </div>
    );
  },
});

const Toggle = defineComponent({
  name: "Toggle",
  description: "On/off veto bound to a $variable",
  props: z.object({ label: z.string(), value: reactive(z.boolean()) }),
  component: ({ props }) => {
    const f = useStateField(props.label, props.value);
    return (
      <button
        className="ws-toggle"
        role="switch"
        aria-checked={!!f.value}
        data-testid={`t-${props.label}`}
        onClick={() => f.setValue(!f.value)}
      >
        <span>{props.label}</span>
        <span className="ws-pill" aria-hidden>
          <span />
        </span>
      </button>
    );
  },
});

const LeverPanel = defineComponent({
  name: "LeverPanel",
  description: "Group of levers and vetoes",
  props: z.object({ levers: z.array(z.union([Lever.ref, Toggle.ref])) }),
  component: ({ props, renderNode }) => (
    <section className="ws-card ws-sec-levers">
      <h2 className="ws-h2">What-if levers</h2>
      <div className="ws-levers">{renderNode(props.levers)}</div>
    </section>
  ),
});

const Notice = defineComponent({
  name: "Notice",
  description: "Short caveat or tip. Never put computed numbers here",
  props: z.object({ tone: z.enum(["info", "warn"]), text: z.string() }),
  component: ({ props }) => (
    <p className={`ws-notice ws-notice-${props.tone} ws-sec-notice`}>
      {props.tone === "warn" ? "⚠ " : "ℹ "}
      {props.text}
    </p>
  ),
});

const TapButton = defineComponent({
  name: "TapButton",
  description: "Button",
  props: z.object({ label: z.string(), action: action(), variant: z.enum(["primary", "secondary"]).optional() }),
  component: ({ props }) => {
    const t = useTriggerAction();
    return (
      <button
        className={`ws-btn ws-btn-${props.variant ?? "secondary"}`}
        data-testid={`b-${props.label}`}
        onClick={() => t(props.label, undefined, props.action)}
        aria-label={props.label}
      >
        {/maps/i.test(props.label) ? (
          <>
            <MapPin />
            Maps
          </>
        ) : /refresh/i.test(props.label) ? (
          <>
            <RefreshCw />
            Refresh live
          </>
        ) : /constraint/i.test(props.label) ? (
          <>
            <Plus />
            Add a constraint
          </>
        ) : (
          props.label
        )}
      </button>
    );
  },
});

const ActionBar = defineComponent({
  name: "ActionBar",
  description: "Sticky bottom buttons",
  props: z.object({ buttons: z.array(TapButton.ref) }),
  component: ({ props, renderNode }) => <div className="ws-actionbar ws-sec-bar">{renderNode(props.buttons)}</div>,
});

/* ---------- Tour itinerary: the model writes the story, @Timeline supplies the facts ---------- */
const DayCard = defineComponent({
  name: "DayCard",
  description:
    "One tour day: place, a short title and 2-4 highlights in words. Never put times, prices or distances in the text",
  props: z.object({
    day: z.number(),
    place: z.string(),
    title: z.string(),
    highlights: z.array(z.string()),
    legs: any,
    emoji: z.string().optional(),
  }),
  component: ({ props }) => {
    const list = rows(props.legs);
    // The leg that brings the group to this day's place.
    const leg =
      list.find((l) => l.day === props.day && l.to.toLowerCase() === props.place.toLowerCase()) ??
      list.find((l) => l.day === props.day);
    const bad = !!leg && (leg.gap || leg.slipped || leg.lateBy > 0 || leg.visitShort);
    return (
      <article className={`ws-daycard${bad ? " ws-daycard-bad" : ""}`}>
        <div className="ws-daycard-head">
          <span className="ws-daycard-num">Day {props.day}</span>
          <span className="ws-daycard-emoji" aria-hidden>
            {props.emoji ?? "📍"}
          </span>
        </div>
        <h3>{props.place}</h3>
        <p className="ws-daycard-title">{props.title}</p>
        <ul>
          {(props.highlights ?? []).slice(0, 4).map((h) => (
            <li key={h}>{h}</li>
          ))}
        </ul>
        {leg && (
          <div className="ws-daycard-facts">
            {leg.gap ? (
              <span className="ws-flag ws-flag-bad">⚠ No way to get here</span>
            ) : (
              <span className="ws-chip">
                <ModeIcon mode={leg.mode} /> {leg.from} → arrive {leg.arriveText}
                {leg.arriveDay !== leg.day ? ` (day ${leg.arriveDay})` : ""}
              </span>
            )}
            <Flags l={leg} />
          </div>
        )}
      </article>
    );
  },
});

const Itinerary = defineComponent({
  name: "Itinerary",
  description: "Tour plan: one DayCard per day, swipeable",
  props: z.object({ days: z.array(DayCard.ref) }),
  component: ({ props, renderNode }) => (
    <section className="ws-itinerary ws-sec-itinerary" aria-label="Day by day">
      <div className="ws-itin-track">{renderNode(props.days)}</div>
    </section>
  ),
});

const Section = z.union([
  Itinerary.ref,
  TripMap.ref,
  LegChain.ref,
  LegOptions.ref,
  StopMatrix.ref,
  TripSummary.ref,
  LeverPanel.ref,
  Notice.ref,
  ActionBar.ref,
]);
const Cockpit = defineComponent({
  name: "Cockpit",
  description: "The one screen. Sections render top to bottom",
  props: z.object({ title: z.string(), summary: z.string(), sections: z.array(Section) }),
  component: ({ props, renderNode }) => {
    const strategyRef = useRef<((s: Strategy) => void) | null>(null);
    const haltRef = useRef<((legId: string, stopId: string) => void) | null>(null);
    const legsRef = useRef<calc.Row[]>([]);
    const haltsRef = useRef<Record<string, string>>({});
    const rootRef = useRef<HTMLElement>(null);
    const streaming = useContext(StreamContext);
    const sections = (props.sections ?? []) as Array<(typeof props.sections)[number] & { typeName?: string }>;
    const find = (name: string) => sections.find((s) => s?.typeName === name);
    const chain = find("LegChain"),
      options = chain && find("LegOptions");
    const [size, setSize] = useState(27);
    const start = useRef(0);
    const [tab, setTab] = useState("Route");
    useEffect(() => {
      const scroller = rootRef.current?.querySelector(".scroll");
      if (!scroller) return;
      const sync = () => {
        const top = scroller.getBoundingClientRect().top + 100;
        const shown = Array.from(
          scroller.querySelectorAll(".ws-sec-chain,.ws-sec-matrix,.ws-sec-levers"),
        ).findLast((el) => el.getBoundingClientRect().top < top);
        setTab(shown?.matches(".ws-sec-levers") ? "Adjust" : shown?.matches(".ws-sec-matrix") ? "Food" : "Route");
      };
      scroller.addEventListener("scroll", sync, { passive: true });
      return () => scroller.removeEventListener("scroll", sync);
    }, []);
    const jumpTo = (selector: string, label: string) => {
      setTab(label);
      rootRef.current?.querySelector(selector)?.scrollIntoView({ block: "start" });
    };
    const loading = useIsQueryLoading();
    return (
      <NavCtx.Provider
        value={{ strategyRef, haltRef, legsRef, haltsRef, options: options ? renderNode(options) : null }}
      >
        <main ref={rootRef} className="ws-cockpit" style={{ "--size": size + "dvh" } as React.CSSProperties}>
          {renderNode(find("TripMap"))}
          <div className="sheet" inert={streaming}>
            <button
              className="handle"
              aria-label="Resize trip sheet"
              onPointerDown={(e) => {
                start.current = e.clientY;
                e.currentTarget.setPointerCapture(e.pointerId);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId))
                  setSize(Math.max(0, Math.min(58, (e.clientY / innerHeight) * 100 - 7)));
              }}
              onClick={(e) => {
                if (!e.detail || Math.abs(e.clientY - start.current) < 5) setSize(size > 12 ? 0 : 27);
              }}
            >
              <i />
            </button>
            <div className="scroll">
              <header className="ws-head">
                <h1>{props.title}</h1>
                <p>{props.summary}</p>
              </header>
              {streaming ? (
                <div className="skeleton" aria-label="Sections being composed">
                  {(
                    [
                      ["Trip summary", "TripSummary"],
                      ["Route map", "TripMap"],
                      ["Travel options", "LegOptions"],
                    ] as const
                  ).map(([label, name]) => (
                    <i key={name} className={find(name) ? "built" : ""}>
                      {find(name) ? "✓" : "○"} {label}
                    </i>
                  ))}
                  {renderNode(find("LeverPanel"))}
                </div>
              ) : (
                <>
                  {renderNode(find("TripSummary"))}
                  <nav className="jumps" aria-label="Trip sections">
                    <button
                      aria-pressed={tab === "Route"}
                      onClick={() => jumpTo(chain ? ".ws-sec-chain" : ".ws-sec-options", "Route")}
                    >
                      <Route />
                      Route
                    </button>
                    {find("LeverPanel") && (
                      <button aria-pressed={tab === "Adjust"} onClick={() => jumpTo(".ws-sec-levers", "Adjust")}>
                        <SlidersHorizontal />
                        Adjust
                      </button>
                    )}
                    {find("StopMatrix") && (
                      <button aria-pressed={tab === "Food"} onClick={() => jumpTo(".ws-sec-matrix", "Food")}>
                        <Utensils />
                        Food
                      </button>
                    )}
                  </nav>
                  {renderNode(
                    sections.filter(
                      (s) =>
                        s && s !== options && !["TripMap", "TripSummary", "ActionBar"].includes(s.typeName ?? ""),
                    ),
                  )}
                  {!sections.length && loading && <Skeleton />}
                  <footer>
                    Unofficial India_GTFS schedules · no seat availability or live running. Approx. times are
                    interpolated. Road times are typical estimates unless marked live or recorded. Cab availability
                    unknown. Roads by OSRM · places and food tags © OpenStreetMap contributors.
                  </footer>
                </>
              )}
            </div>
            {renderNode(find("ActionBar"))}
          </div>
        </main>
      </NavCtx.Provider>
    );
  },
});

export const library = createLibrary({
  root: "Cockpit",
  components: [
    Cockpit,
    Itinerary,
    DayCard,
    TripMap,
    LegChain,
    LegOptions,
    StopMatrix,
    TripSummary,
    LeverPanel,
    Lever,
    Toggle,
    Notice,
    ActionBar,
    TapButton,
  ],
  functions: fns,
});
