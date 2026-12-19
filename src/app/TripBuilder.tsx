"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { ModeSwitch } from "./viewport";

/** Tap-only trip builder. Produces an exact request; the model only composes the screen (and, for tours, picks the stops). */
type Diet = "any" | "veg" | "strict-veg";
type Group = "friends" | "colleagues" | "family";
type Mode = "p2p" | "tour";
type LegIn = { to: string; dayIdx: number; earliest: number; arriveBy: number | null };
type Tour = { days: number; dayIdx: number; earliest: number; interests: string[]; pace: "relaxed" | "balanced" | "packed"; back: boolean; endAt: string };
export type Draft = { mode: Mode; group: Group; people: Diet[]; ownCar: boolean; start: string; legs: LegIn[]; avoid: string[]; restrooms: boolean; tour: Tour };

// Quick picks across South India. Any other place can be searched.
const POPULAR = ["Chennai", "Bengaluru", "Hyderabad", "Kochi", "Mysuru", "Ooty", "Munnar", "Madurai", "Puducherry", "Mamallapuram",
  "Coimbatore", "Kodaikanal", "Alappuzha", "Madikeri", "Hampi", "Tirupati", "Thanjavur", "Rameswaram", "Kanyakumari", "Vellore",
  "Mangaluru", "Gokarna", "Visakhapatnam", "Vijayawada", "Thiruvananthapuram", "Wayanad"];
const CITY_COORDS: Record<string, [number, number]> = {
  Chennai: [13.0827, 80.2707], Bengaluru: [12.9716, 77.5946], Hyderabad: [17.385, 78.4867], Kochi: [9.9312, 76.2673],
  Mysuru: [12.2958, 76.6394], Ooty: [11.4102, 76.695], Munnar: [10.0889, 77.0595], Madurai: [9.9252, 78.1198],
  Puducherry: [11.9416, 79.8083], Mamallapuram: [12.6269, 80.1927], Coimbatore: [11.0168, 76.9558], Kodaikanal: [10.2381, 77.4892],
  Alappuzha: [9.4981, 76.3388], Madikeri: [12.4244, 75.7382], Hampi: [15.335, 76.46], Tirupati: [13.6288, 79.4192],
  Thanjavur: [10.787, 79.1378], Rameswaram: [9.2876, 79.3129], Kanyakumari: [8.0883, 77.5385], Vellore: [12.9165, 79.1325],
  Mangaluru: [12.9141, 74.856], Gokarna: [14.5479, 74.3188], Visakhapatnam: [17.6868, 83.2185], Vijayawada: [16.5062, 80.648],
  Thiruvananthapuram: [8.5241, 76.9366], Wayanad: [11.6854, 76.132],
};
const rad = (d: number) => (d * Math.PI) / 180;
function minRoadRailMin(from: string, to: string, extra: Record<string, [number, number]>): number | null {
  const a = CITY_COORDS[from] ?? extra[from], b = CITY_COORDS[to] ?? extra[to];
  if (!a || !b || from === to) return null;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  const straightKm = 12742 * Math.asin(Math.sqrt(h));
  const roadMin = Math.round((straightKm * 1.22 / 58) * 60);
  const railMin = Math.round((straightKm * 1.18 / 62) * 60);
  return Math.max(20, Math.min(roadMin, railMin));
}
const fmtDur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${m} min`);
// Known congestion hotspots by city, plus users can add any area to dodge.
const HOTSPOTS: Record<string, string[]> = {
  Chennai: ["porur", "tambaram"],
  Bengaluru: ["silk board", "hebbal"],
  Hyderabad: ["gachibowli"],
  Kochi: ["edappally"],
};
const INTERESTS = [["temples", "🛕 Temples"], ["beaches", "🏖️ Beaches"], ["hills", "⛰️ Hills"], ["heritage", "🏰 Heritage"],
  ["wildlife", "🐘 Wildlife"], ["backwaters", "🛶 Backwaters"], ["food", "🍛 Food"], ["waterfalls", "💧 Waterfalls"]] as const;
const DIET: Record<Diet, { icon: string; label: string; next: Diet }> = {
  any: { icon: "🍗", label: "Eats anything", next: "veg" },
  veg: { icon: "🥗", label: "Vegetarian", next: "strict-veg" },
  "strict-veg": { icon: "🌿", label: "Strict veg", next: "any" },
};
const GROUP: Record<Group, { one: string; many: string; icon: string }> = {
  friends: { one: "Friend", many: "friends", icon: "🧑‍🤝‍🧑" },
  colleagues: { one: "Colleague", many: "colleagues", icon: "💼" },
  family: { one: "Family", many: "family", icon: "👨‍👩‍👧" },
};
const HUES = ["#0f766e", "#7c3aed", "#d97706", "#0b6bcb", "#be185d", "#4d7c0f", "#b45309", "#0e7490"];

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const ampm = (m: number) => { const h = Math.floor(m / 60), mm = m % 60; return `${((h + 11) % 12) + 1}${mm ? `:${String(mm).padStart(2, "0")}` : ""} ${h < 12 ? "AM" : "PM"}`; };
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

function week() {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + i);
    return { iso: d.toISOString().slice(0, 10), dow: d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      dom: d.getUTCDate(), label: i === 0 ? "Today" : i === 1 ? "Tmrw" : d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }) };
  });
}
const TOUR0: Tour = { days: 4, dayIdx: 0, earliest: 480, interests: [], pace: "balanced", back: false, endAt: "" };

export function presets(): { name: string; blurb: string; icon: string; draft: Draft }[] {
  const days = week();
  const sat = Math.max(0, days.findIndex((d) => d.dow === "Sat"));
  const coast: LegIn[] = [{ to: "Chennai", dayIdx: sat, earliest: 480, arriveBy: null }, { to: "Mamallapuram", dayIdx: Math.min(6, sat + 1), earliest: 540, arriveBy: null },
    { to: "Puducherry", dayIdx: Math.min(6, sat + 2), earliest: 540, arriveBy: 840 }];
  const base = { avoid: [] as string[], restrooms: false, tour: { ...TOUR0, dayIdx: sat } };
  return [
    { name: "Coast weekend", icon: "🏖️", blurb: "4 friends · 1 strict veg · own car · 3 days",
      draft: { ...base, mode: "p2p", group: "friends", people: ["strict-veg", "any", "any", "any"], ownCar: true, start: "Vellore", avoid: ["porur"], legs: coast } },
    { name: "Kerala hills tour", icon: "🌴", blurb: "AI plans 4 days from Kochi · hills, backwaters",
      draft: { ...base, mode: "tour", group: "family", people: ["veg", "any", "any", "any"], ownCar: true, start: "Kochi", legs: [],
        tour: { ...TOUR0, dayIdx: sat, interests: ["hills", "backwaters"], pace: "relaxed", back: true } } },
    { name: "Karnataka heritage", icon: "🏰", blurb: "AI plans 5 days from Bengaluru · no car",
      draft: { ...base, mode: "tour", group: "friends", people: ["any", "strict-veg", "any"], ownCar: false, start: "Bengaluru", legs: [],
        tour: { ...TOUR0, days: 5, dayIdx: sat, interests: ["heritage", "temples"], pace: "balanced", back: false } } },
    { name: "Same coast, no car", icon: "🚌", blurb: "Buses, trains and cabs only",
      draft: { ...base, mode: "p2p", group: "friends", people: ["strict-veg", "any", "any", "any"], ownCar: false, start: "Vellore", avoid: ["porur"], legs: coast } },
    { name: "Office run", icon: "💼", blurb: "3 colleagues · today · in by 11 AM",
      draft: { ...base, mode: "p2p", group: "colleagues", people: ["any", "any", "any"], ownCar: true, start: "Vellore",
        legs: [{ to: "Chennai", dayIdx: 0, earliest: 420, arriveBy: 660 }] } },
  ];
}

const routeOf = (d: Draft) => [d.start, ...d.legs.map((l) => l.to)];
const avoidFor = (d: Draft) => d.mode === "tour" ? [] : d.avoid;

/** The exact request the model receives. */
export function toRequest(d: Draft) {
  const days = week();
  const g = GROUP[d.group];
  const people = d.people.map((diet, i) => ({ name: `${g.one} ${i + 1}`, diet }));
  const needs = d.restrooms ? ["restrooms"] : [];
  if (d.mode === "tour") {
    const t = d.tour;
    const req = { mode: "tour", group: d.group, people, ownCar: d.ownCar, start: d.start,
      ...(!t.back && t.endAt ? { endAt: t.endAt } : {}),
      startDate: days[t.dayIdx].iso, days: t.days,
      dailyStart: hhmm(t.earliest), interests: t.interests, pace: t.pace, finishAtStart: t.back, needs };
    return `Tap-built tour request. Plan the stops; copy people, dates and times exactly. ${JSON.stringify(req)}`;
  }
  const first = d.legs[0]?.dayIdx ?? 0;
  let from = d.start;
  const legs = d.legs.map((l) => {
    const leg = { from, to: l.to, day: l.dayIdx - first + 1, earliest: hhmm(l.earliest), ...(l.arriveBy != null ? { arriveBy: hhmm(l.arriveBy) } : {}) };
    from = l.to;
    return leg;
  });
  const req = { mode: "point-to-point", group: d.group, people, trip: { startDate: days[first].iso, ownCar: d.ownCar, avoid: avoidFor(d), legs }, needs };
  return `Tap-built trip request. Copy people and trip exactly as given; do not change places, dates, times, names or diets. ${JSON.stringify(req)}`;
}

function summary(d: Draft) {
  const n = d.people.length, strict = d.people.filter((p) => p === "strict-veg").length, veg = d.people.filter((p) => p === "veg").length;
  const span = d.mode === "tour" ? d.tour.days : d.legs.length ? d.legs[d.legs.length - 1].dayIdx - d.legs[0].dayIdx + 1 : 0;
  const av = avoidFor(d);
  return [`${n} ${n === 1 ? GROUP[d.group].one.toLowerCase() : GROUP[d.group].many}`, strict ? `${strict} strict veg` : "", veg ? `${veg} veg` : "",
    d.ownCar ? "own car" : "no car", `${span} ${span === 1 ? "day" : "days"}`, d.mode === "tour" ? `AI-planned from ${d.start}` : "",
    av.length ? `dodge ${av.map(cap).join(", ")}` : "", d.restrooms ? "restrooms" : ""].filter(Boolean).join(" · ");
}

function Stepper({ value, onChange, min, max, step, fmt, label }: { value: number; onChange: (v: number) => void; min: number; max: number; step: number; fmt: (v: number) => string; label: string }) {
  return <span className="tb-stepper" role="group" aria-label={label}>
    <button aria-label={`${label} less`} disabled={value <= min} onClick={() => onChange(Math.max(min, value - step))}>−</button>
    <b>{fmt(value)}</b>
    <button aria-label={`${label} more`} disabled={value >= max} onClick={() => onChange(Math.min(max, value + step))}>+</button>
  </span>;
}

/** Any town in India: quick picks, or search the map. */
function PlacePicker({ value, onPick, exclude, label, placeholder = "Where to?" }: { value: string; onPick: (p: string, coords?: [number, number]) => void; exclude?: string; label: string; placeholder?: string }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<{ name: string; display: string; lat?: number; lon?: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    clearTimeout(t.current);
    if (q.trim().length < 3) return;
    t.current = setTimeout(async () => {
      setBusy(true);
      const r = await fetch(`/api/places?q=${encodeURIComponent(q.trim())}`).then((x) => x.json()).catch(() => []);
      setHits(Array.isArray(r) ? r : []); setBusy(false);
    }, 450);
  }, [q]);
  const pick = (p: string, coords?: [number, number]) => { onPick(p, coords); setOpen(false); setQ(""); setHits([]); };
  const searching = q.trim().length >= 3;
  return <div className="tb-picker">
    <button className={`tb-place-btn${value ? "" : " tb-place-empty"}`} aria-expanded={open} aria-label={`${label}: ${value || "not set"}. Change`} onClick={() => setOpen(!open)}>
      <span>{value || placeholder}</span><span aria-hidden>{open ? "▴" : "▾"}</span>
    </button>
    {open && <div className="tb-sheet">
      <input className="tb-search" autoFocus placeholder="Search any town in India" value={q} onChange={(e) => setQ(e.target.value)} aria-label={`Search ${label}`} />
      {searching
        ? <div className="tb-results">{busy && !hits.length ? <span className="tb-hint">Searching the map…</span> : null}
            {!busy && !hits.length ? <span className="tb-hint">No towns found</span> : null}
            {hits.map((h) => <button key={h.display} onClick={() => pick(h.name, h.lat != null && h.lon != null ? [h.lat, h.lon] : undefined)}><b>{h.name}</b><small>{h.display.split(",").slice(1, 3).join(",")}</small></button>)}</div>
        : <div className="tb-places">{POPULAR.filter((p) => p !== exclude).map((p) => <button key={p} aria-pressed={value === p} onClick={() => pick(p)}>{p}</button>)}</div>}
    </div>}
  </div>;
}

export default function TripBuilder({ busy, onBuild }: { busy: boolean; onBuild: (intent: string) => void }) {
  const days = useMemo(week, []);
  const all = useMemo(presets, []);
  const [d, setD] = useState<Draft>(all[0].draft);
  const [preset, setPreset] = useState(0);
  const [extraCoords, setExtraCoords] = useState<Record<string, [number, number]>>({});
  const [dodgeInput, setDodgeInput] = useState("");
  const saveCoords = (name: string, coords?: [number, number]) => {
    if (coords) setExtraCoords((prev) => ({ ...prev, [name]: coords }));
  };
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setPreset(-1); };
  const setTour = (p: Partial<Tour>) => set({ tour: { ...d.tour, ...p } });
  const setLeg = (i: number, p: Partial<LegIn>) => set({ legs: d.legs.map((l, j) => {
    if (j === i) return { ...l, ...p };
    if (j > i && p.dayIdx != null) return { ...l, dayIdx: Math.max(l.dayIdx, p.dayIdx) }; // later legs never on an earlier day
    return l;
  }) });
  const route = routeOf(d);
  const g = GROUP[d.group];
  const suggestedHotspots = d.mode === "p2p"
    ? [...new Set(route.flatMap((c) => HOTSPOTS[c] ?? []))]
    : [];
  const dodgeList = [...new Set([...suggestedHotspots, ...d.avoid])];
  const toggleAvoid = (a: string) => set({ avoid: d.avoid.includes(a) ? d.avoid.filter((x) => x !== a) : [...d.avoid, a] });
  const addCustomDodge = () => {
    const v = dodgeInput.trim().toLowerCase();
    if (!v) return;
    if (!d.avoid.includes(v)) set({ avoid: [...d.avoid, v] });
    setDodgeInput("");
  };
  const startCustom = () => {
    setD({ ...d, mode: "p2p", avoid: [], legs: [{ to: "", dayIdx: d.legs[0]?.dayIdx ?? 0, earliest: 480, arriveBy: null }] });
    setPreset(-1);
  };
  const ready = d.mode === "tour" ? !!d.start : d.legs.length > 0 && d.legs.every((l) => l.to);

  return <div className="tb">
    <header className="tb-hero">
      <div className="tb-hero-top">
        <div className="ws-brand"><span className="ws-logo" aria-hidden>⑂</span> WaySplit <span className="tb-tag">Navigator Cockpit</span></div>
        <ModeSwitch className="ws-mode-hero" />
      </div>
      <div className="tb-hero-body">
        <h1 className="ws-hero">Change one leg. See the whole trip move.</h1>
        <p>Built for South India navigators. One model call builds your live cockpit; every tap, detour, and mode swap after that computes locally on real bus &amp; train timetables.</p>
        <div className="tb-pillars" aria-label="Capabilities">
          <span>⚡ 0-call ripple math</span>
          <span>🚆 Real GTFS timetables</span>
          <span>🍽️ Per-person diet matrix</span>
          <span>🗺️ Live route &amp; halt pins</span>
        </div>
      </div>
    </header>

    <div className="tb-grid">
      <div className="tb-col-left">
        <section aria-label="Templates">
          <div className="tb-label">Quick-start templates</div>
          <div className="tb-presets">{all.map((p, i) => (
            <button key={p.name} className="tb-preset" aria-pressed={preset === i} onClick={() => { setD(p.draft); setPreset(i); }}>
              <span className="tb-preset-icon" aria-hidden>{p.icon}</span><b>{p.name}</b><span>{p.blurb}</span>
            </button>))}
          </div>
        </section>

        <div className="tb-modes" role="tablist" aria-label="Planning mode">
          <button role="tab" aria-selected={d.mode === "p2p"} onClick={() => set({ mode: "p2p", legs: d.legs.length ? d.legs : [{ to: "", dayIdx: d.tour.dayIdx, earliest: 480, arriveBy: null }] })}>
            <span aria-hidden>📍</span><b>Point to point</b><small>You pick every stop</small></button>
          <button role="tab" aria-selected={d.mode === "tour"} onClick={() => set({ mode: "tour" })}>
            <span aria-hidden>✨</span><b>Plan a tour</b><small>AI picks stops &amp; sights</small></button>
        </div>

        <section className="tb-card" aria-label="Who is going">
          <div className="tb-card-head"><span className="tb-label">Crew</span>
            <span className="tb-seg">{(Object.keys(GROUP) as Group[]).map((k) => (
              <button key={k} aria-pressed={d.group === k} onClick={() => set({ group: k })}>{GROUP[k].icon} {GROUP[k].many}</button>))}</span>
          </div>
          <div className="tb-crew">
            {d.people.map((p, i) => (
              <button key={i} className={`tb-avatar tb-diet-${p}`} style={{ ["--hue" as string]: HUES[i % HUES.length] }}
                aria-label={`${g.one} ${i + 1}: ${DIET[p].label}. Tap to change`} onClick={() => set({ people: d.people.map((x, j) => (j === i ? DIET[x].next : x)) })}>
                <span className="tb-face">{i + 1}</span><span className="tb-diet-dot" aria-hidden>{DIET[p].icon}</span>
              </button>))}
            <span className="tb-crew-ctl">
              <button aria-label="Remove a person" disabled={d.people.length <= 1} onClick={() => set({ people: d.people.slice(0, -1) })}>−</button>
              <button aria-label="Add a person" disabled={d.people.length >= 8} onClick={() => set({ people: [...d.people, "any"] })}>+</button>
            </span>
          </div>
          <div className="tb-legend">{(Object.keys(DIET) as Diet[]).map((k) => <span key={k}>{DIET[k].icon} {DIET[k].label} <b>{d.people.filter((p) => p === k).length}</b></span>)}</div>
          <p className="tb-hint">Tap a face to change their diet.</p>
        </section>

        <section className="tb-card" aria-label="Wheels">
          <div className="tb-label">Wheels</div>
          <div className="tb-wheels">
            <button aria-pressed={d.ownCar} onClick={() => set({ ownCar: true })}><span aria-hidden>🚗</span><b>We have a car</b><small>Car, cab, bus and train</small></button>
            <button aria-pressed={!d.ownCar} onClick={() => set({ ownCar: false })}><span aria-hidden>🚌</span><b>No car</b><small>Cab, bus and train</small></button>
          </div>
        </section>

        <section className="tb-card" aria-label="Preferences">
          <div className="tb-card-head">
            <span className="tb-label">Traffic &amp; Stops</span>
            <span className="tb-hint">Live traffic checked on build</span>
          </div>
          {dodgeList.map((a) => (
            <button key={a} className="ws-toggle" role="switch" aria-checked={d.avoid.includes(a)}
              onClick={() => toggleAvoid(a)}>
              <span>🚧 Dodge {cap(a)} traffic</span><span className="ws-pill" aria-hidden><span /></span></button>))}
          {d.mode === "p2p" && <div className="tb-dodge-add">
            <input className="tb-search" placeholder="Dodge any area or junction (e.g. Silk Board)" value={dodgeInput}
              onChange={(e) => setDodgeInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomDodge(); } }}
              aria-label="Add area to dodge" />
            <button type="button" className="ws-btn ws-btn-secondary" onClick={addCustomDodge} disabled={!dodgeInput.trim()}>Dodge</button>
          </div>}
          <button className="ws-toggle" role="switch" aria-checked={d.restrooms} onClick={() => set({ restrooms: !d.restrooms })}>
            <span>🚻 Need restroom stops</span><span className="ws-pill" aria-hidden><span /></span></button>
        </section>
      </div>

      <div className="tb-col-right">
        {d.mode === "tour" ? <section className="tb-card" aria-label="Tour">
          <div className="tb-label">Your tour</div>
          <div className="tb-times"><span>Start from</span><PlacePicker label="Tour start" value={d.start} onPick={(p, c) => { saveCoords(p, c); set({ start: p }); }} /></div>
          {!d.tour.back && <div className="tb-times"><span>Going to (optional)</span><PlacePicker label="Tour destination" placeholder="Any / AI chooses" value={d.tour.endAt} exclude={d.start} onPick={(p, c) => { saveCoords(p, c); setTour({ endAt: p }); }} /></div>}
          <div className="tb-days" role="group" aria-label="Tour start day">{days.map((day, k) => (
            <button key={day.iso} aria-pressed={d.tour.dayIdx === k} onClick={() => setTour({ dayIdx: k })}><small>{day.label}</small><b>{day.dom}</b></button>))}</div>
          <div className="tb-times"><span>How many days</span>
            <Stepper label="Tour days" value={d.tour.days} min={2} max={6} step={1} fmt={(v) => `${v} days`} onChange={(v) => setTour({ days: v })} /></div>
          <div className="tb-times"><span>Leave each day</span>
            <Stepper label="Daily start" value={d.tour.earliest} min={300} max={720} step={30} fmt={ampm} onChange={(v) => setTour({ earliest: v })} /></div>
          <div className="tb-tour-strip" aria-hidden>{Array.from({ length: d.tour.days }, (_, i) => (
            <span key={i} className="tb-tour-day"><i>Day {i + 1}</i>{i === 0 ? d.start : i === d.tour.days - 1 && d.tour.back ? d.start : i === d.tour.days - 1 && d.tour.endAt ? d.tour.endAt : "✨"}</span>))}</div>
          <div className="tb-label">Into</div>
          <div className="tb-places tb-interests">{INTERESTS.map(([k, label]) => (
            <button key={k} aria-pressed={d.tour.interests.includes(k)}
              onClick={() => setTour({ interests: d.tour.interests.includes(k) ? d.tour.interests.filter((x) => x !== k) : [...d.tour.interests, k] })}>{label}</button>))}</div>
          <div className="tb-times"><span>Pace</span>
            <span className="tb-seg">{(["relaxed", "balanced", "packed"] as const).map((p) => <button key={p} aria-pressed={d.tour.pace === p} onClick={() => setTour({ pace: p })}>{cap(p)}</button>)}</span></div>
          <button className="ws-toggle" role="switch" aria-checked={d.tour.back} onClick={() => setTour({ back: !d.tour.back })}>
            <span>🏠 Finish back at {d.start}</span><span className="ws-pill" aria-hidden><span /></span></button>
        </section>
        : <section className="tb-card" aria-label="Route">
          <div className="tb-card-head">
            <span className="tb-label">Where are you going?</span>
            <button type="button" className="ws-link tb-clear-btn" onClick={startCustom}>Custom trip (clear)</button>
          </div>
          <ol className="tb-route">
            <li className="tb-stop tb-stop-start">
              <span className="tb-node" aria-hidden>●</span>
              <div className="tb-stop-body">
                <span className="tb-stop-tag">From</span>
                <PlacePicker label="Start" value={d.start} onPick={(p, c) => { saveCoords(p, c); set({ start: p }); }} />
              </div>
            </li>
            {d.legs.map((l, i) => {
              const fromCity = route[i];
              const minMin = minRoadRailMin(fromCity, l.to, extraCoords);
              const realisticArr = minMin != null ? l.earliest + minMin : null;
              const unrealistic = l.arriveBy != null && realisticArr != null && l.arriveBy < realisticArr;
              return <li key={i} className="tb-stop">
                <span className="tb-road" aria-hidden><span>{d.ownCar ? "🚗" : "🚌"}</span></span>
                <div className="tb-leg">
                  <div className="tb-stop-body tb-stop-dest">
                    <span className="tb-stop-tag">{i === d.legs.length - 1 ? "Going to" : `Stop ${i + 1}`}</span>
                    <PlacePicker label={`Stop ${i + 1}`} placeholder="Pick destination town…" value={l.to} exclude={fromCity} onPick={(p, c) => { saveCoords(p, c); setLeg(i, { to: p }); }} />
                    {d.legs.length > 1 && <button className="ws-link tb-remove" onClick={() => set({ legs: d.legs.filter((_, j) => j !== i) })}>Remove</button>}
                  </div>
                  {minMin != null && <div className="tb-min-est">🚆🚗 Min. road/rail time: <b>~{fmtDur(minMin)}</b> (earliest ~{ampm(realisticArr!)}{realisticArr! >= 1440 ? " next day" : ""})</div>}
                  <div className="tb-days" role="group" aria-label={`Leg ${i + 1} day`}>{days.map((day, k) => (
                    <button key={day.iso} disabled={i > 0 && k < d.legs[i - 1].dayIdx} aria-pressed={l.dayIdx === k} onClick={() => setLeg(i, { dayIdx: k })}>
                      <small>{day.label}</small><b>{day.dom}</b></button>))}</div>
                  <div className="tb-times"><span>Leave from</span>
                    <Stepper label={`Leg ${i + 1} leave`} value={l.earliest} min={240} max={1320} step={30} fmt={ampm} onChange={(v) => setLeg(i, { earliest: v })} /></div>
                  <div className="tb-times">
                    <button className="tb-check" role="switch" aria-checked={l.arriveBy != null}
                      onClick={() => setLeg(i, { arriveBy: l.arriveBy == null ? Math.min(1380, realisticArr != null ? Math.ceil(realisticArr / 30) * 30 : l.earliest + 240) : null })}>
                      <span className="ws-pill" aria-hidden><span /></span> Arrive by
                    </button>
                    {l.arriveBy != null && <Stepper label={`Leg ${i + 1} arrive by`} value={l.arriveBy} min={300} max={1410} step={30} fmt={ampm} onChange={(v) => setLeg(i, { arriveBy: v })} />}
                  </div>
                  {unrealistic && <div className="ws-flag ws-flag-bad tb-unreal">
                    <span>⚠ Unrealistic: {fromCity} → {l.to} needs at least ~{fmtDur(minMin!)} by road/rail.</span>
                    {realisticArr! <= 1410 && <button type="button" className="tb-fix-btn" onClick={() => setLeg(i, { arriveBy: Math.ceil(realisticArr! / 30) * 30 })}>
                      Set {ampm(Math.ceil(realisticArr! / 30) * 30)}
                    </button>}
                  </div>}
                </div>
                <span className="tb-node tb-node-stop" aria-hidden>●</span>
              </li>;
            })}
          </ol>
          {d.legs.length < 6 && <div className="tb-places tb-add"><button onClick={() => {
            const prev = d.legs[d.legs.length - 1];
            set({ legs: [...d.legs, { to: "", dayIdx: Math.min(6, (prev?.dayIdx ?? 0) + 1), earliest: 540, arriveBy: null }] });
          }}>+ Add a stop</button></div>}
        </section>}

        <section className="tb-blueprint" aria-label="Trip blueprint">
          <div className="tb-label">Live blueprint</div>
          <div className="tb-bp-chain">
            {d.mode === "tour"
              ? <span>{d.start || "?"} <i aria-hidden>→</i> {d.tour.days}-day AI tour {d.tour.back ? `→ ${d.start || "?"}` : ""}</span>
              : route.map((stop, idx) => (
                <span key={idx} className="tb-bp-node">
                  {idx > 0 && <i aria-hidden>→</i>}
                  <b>{stop || "?"}</b>
                </span>
              ))}
          </div>
          <div className="tb-go">
            <div className="tb-go-sum">{summary(d)}</div>
            <button className="ws-btn ws-btn-primary" disabled={busy || !ready} onClick={() => onBuild(toRequest(d))}>
              {busy ? (d.mode === "tour" ? "Planning your tour…" : "Composing your screen…") : d.mode === "tour" ? "✨ Plan my tour" : "Build my trip screen"}</button>
          </div>
        </section>
      </div>
    </div>
  </div>;
}
