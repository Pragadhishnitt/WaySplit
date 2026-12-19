"use client";
import { createParser, mergeStatements, Renderer, type ActionEvent, type OpenUIError } from "@openuidev/react-lang";
import { useRef, useState } from "react";
import { GOLDEN } from "../golden";
import { library } from "../library";

const toolProvider = {
  live_legs: async (args: Record<string, unknown>) => {
    const res = await fetch("/api/live", { method: "POST", body: JSON.stringify(args) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  plan_trip: async (args: Record<string, unknown>) => {
    const res = await fetch("/api/plan", { method: "POST", body: JSON.stringify(args) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
};
const parser = createParser(library.toJSONSchema(), library.root);
/** Judge a generation once, after the stream ends (the Autofix docs' own test). */
const isValid = (text: string) => {
  const r = parser.parse(text);
  return !r.meta.incomplete && r.meta.errors.length === 0 && r.meta.unresolved.length === 0
    && r.meta.orphaned.length === 0 && r.root !== null;
};
const CHIPS = ["Toddler on board, need restrooms", "We are not taking our car", "Start a day later"];
const PRESETS = [
  { label: "4 friends, 3 days, car", text: "4 friends, 1 strict veg, we have a car. Vellore to Chennai Saturday, Mamallapuram Sunday, Puducherry Monday by 2 PM, dodge Porur." },
  { label: "Same trip, no car", text: "4 friends, 1 strict veg, no car. Vellore to Chennai Saturday, Mamallapuram Sunday, Puducherry Monday by 2 PM, dodge Porur." },
  { label: "Office run today", text: "3 colleagues, Vellore to Chennai today by 11 AM, driving." },
];

export default function Cockpit() {
  const [intent, setIntent] = useState("");
  const [program, setProgram] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [calls, setCalls] = useState(0); // shown on screen: proof that taps cost no model calls
  const [saved, setSaved] = useState(false);
  const state = useRef<unknown>(null);

  const [error, setError] = useState("");
  const [showCode, setShowCode] = useState(false);

  async function compose(change?: string, asked = intent) {
    setBusy(true);
    setSaved(false);
    setError("");
    setCalls((n) => n + 1);
    setAdding(false);
    const base = change ? program : "";
    if (!change) setProgram("");
    let text = "";
    try {
      const res = await fetch("/api/compose", { method: "POST",
        body: JSON.stringify({ intent: asked, program: base || undefined, change }) });
      if (!res.ok || !res.body) throw new Error("compose failed");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
        if (!base) setProgram(text); // a patch stays hidden until it is complete
      }
      if (!text.trim()) throw new Error("empty");
      let final = base ? mergeStatements(base, text) : text;
      if (!isValid(final)) { // repair through Autofix. It is a model call, so the counter includes it
        setCalls((n) => n + 1);
        const fix = await fetch("/api/fix", { method: "POST", body: JSON.stringify({ intent: asked, generation: final }) })
          .then((r) => r.json()).catch(() => null);
        if (fix?.content) final = fix.content;
        else if (base) final = base; // a failed patch leaves the screen as it was
        else throw new Error("unfixable");
      }
      setProgram(final);
    } catch {
      if (!base) { setProgram(GOLDEN); setSaved(true); } // demo safety net
    }
    setBusy(false);
  }

  function onAction(e: ActionEvent) {
    if (e.type === "open_url") window.open(String(e.params.url), "_blank", "noopener");
    if (e.type === "continue_conversation") { state.current = e.params.context; setAdding(true); }
  }
  function onError(errs: OpenUIError[]) {
    // Data-source failures only. A failed live_legs call is fine: the screen says "no live data".
    const plan = errs.find((e) => (e.source === "query" || e.code === "tool-error") && (e.statementId === "plan" || JSON.stringify(e).includes("plan_trip")));
    setError(plan ? String(plan.message ?? "Could not load trip data.").replace(/^Error:\s*/, "") : "");
  }
  function reset() { setProgram(""); setCalls(0); setSaved(false); setAdding(false); setError(""); }

  return (
    <div className="ws-app">
      {!program && (<div className="ws-landing">
        <div className="ws-brand"><span className="ws-logo" aria-hidden>⑂</span> WaySplit</div>
        <h1 className="ws-hero">Change one leg. See what it does to the whole trip.</h1>
        <p className="ws-muted">Group road trips around Vellore, Chennai, Mamallapuram and Puducherry, on real bus and train timetables. One model call builds your screen; every tap after that is computed on your phone.</p>
        <textarea className="ws-input" rows={4} placeholder="Who is going, where, when, and what matters…" value={intent}
          onChange={(e) => setIntent(e.target.value)} aria-label="Describe your trip" />
        <div className="ws-presets">{PRESETS.map((p) => (
          <button key={p.label} className="ws-preset" disabled={busy} onClick={() => { setIntent(p.text); compose(undefined, p.text); }}>{p.label}</button>
        ))}</div>
        <button className="ws-btn ws-btn-primary ws-go" disabled={busy || !intent.trim()} onClick={() => compose()}>{busy ? "Composing…" : "Plan it"}</button>
      </div>)}
      {program && <div className="ws-topbar">
        <button className="ws-link" onClick={reset} disabled={busy}>← New trip</button>
        <small className="ws-calls" data-testid="calls">Model calls: {calls}</small>
      </div>}
      {saved && <p className="ws-notice ws-notice-warn">Model unavailable. Showing the saved example trip.</p>}
      {error && <p className="ws-notice ws-notice-warn" role="alert">{error}</p>}
      <Renderer library={library} response={program} isStreaming={busy}
        toolProvider={toolProvider} onAction={onAction} onError={onError} />
      {adding && <div className="ws-card ws-addc"><h2 className="ws-h2">Add a constraint</h2><div className="ws-presets">{CHIPS.map((c) => (
        <button key={c} className="ws-preset" disabled={busy} onClick={() => compose(`New constraint: ${c}. Current lever values: ${JSON.stringify(state.current)}`)}>{c}</button>
      ))}</div><button className="ws-link" onClick={() => setAdding(false)}>Cancel</button></div>}
      {program && <>
        <button className="ws-link ws-viewcode" onClick={() => setShowCode((v) => !v)} aria-expanded={showCode}>{showCode ? "Hide program" : "View program"}</button>
        {showCode && <div className="ws-drawer" role="dialog" aria-label="Generated program"><pre>{program}</pre></div>}
      </>}
      <footer className="ws-footer">
        Timetables are unofficial GTFS from reclaimchennai/India_GTFS (TNSTC, Chennai MTC, Indian Railways): no seats, no live running, “approx.” times are interpolated.
        Road times are typical, a time-of-day heuristic, unless marked live. Cab prices and car fuel are estimates; tolls not included. Food stops and diet tags © OpenStreetMap contributors. Map © OpenFreeMap.
      </footer>
    </div>
  );
}
