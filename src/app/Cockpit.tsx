"use client";
import { dataSources } from "@openuidev/lang-core";
import { createParser, mergeStatements, readSourceTarget, Renderer, type ActionEvent, type OpenUIError } from "@openuidev/react-lang";
import { useEffect, useRef, useState } from "react";
import { GOLDEN } from "../golden";
import { library } from "../library";
import ModelCompare from "./ModelCompare";
import TripBuilder from "./TripBuilder";
import { ModeSwitch, useViewport } from "./viewport";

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

/* ---------- share: the program itself travels in the link ---------- */
type Shared = { v: 1; p: string; i: string; s: Record<string, unknown> };
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function pack(x: Shared) {
  const z = new Blob([JSON.stringify(x)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return b64u(new Uint8Array(await new Response(z).arrayBuffer()));
}
async function unpack(s: string): Promise<Shared | null> {
  try {
    const z = new Blob([unb64u(s)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const x = JSON.parse(await new Response(z).text());
    return x?.v === 1 && typeof x.p === "string" ? x : null;
  } catch { return null; }
}

/* ---------- patch preview ---------- */
const stmtName = (line: string) => /^\s*(\$?[A-Za-z_][\w]*)\s*=/.exec(line)?.[1] ?? null;
function statements(text: string) {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) { const n = stmtName(line); if (n) m.set(n, line.trim()); }
  return m;
}
type Patch = { change: string; rows: { name: string; old: string | null; now: string }[]; final: string; fixed: boolean; base: string };

/* ---------- X-ray ---------- */
type Inspect = { id: string; prop?: string; line: string; lineNo: number; props: [string, string][]; via: [string, string][]; queries: [string, string][]; state: string[] };

export default function Cockpit() {
  const { mode } = useViewport();
  const [intent, setIntent] = useState("");
  const [program, setProgram] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [calls, setCalls] = useState(0); // shown on screen: proof that taps cost no model calls
  const [saved, setSaved] = useState(false);
  const state = useRef<unknown>(null);

  const [error, setError] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [sources, setSources] = useState<{ item: string; value: string; basis: string; source?: string }[] | null>(null);
  const [toast, setToast] = useState("");
  const [shared, setShared] = useState(false);
  const [initial, setInitial] = useState<Record<string, unknown> | undefined>(undefined);
  const live = useRef<Record<string, unknown>>({});
  const [xray, setXray] = useState(false);
  const [inspect, setInspect] = useState<Inspect | null>(null);
  const hit = useRef<Element | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [patch, setPatch] = useState<Patch | null>(null);
  const [lab, setLab] = useState(false);
  const [compare, setCompare] = useState(false);
  const [fixing, setFixing] = useState("");

  const say = (t: string) => { setToast(t); setTimeout(() => setToast((x) => (x === t ? "" : x)), 3500); };

  // Open a shared trip: the program and lever state come from the link. No model call.
  useEffect(() => {
    const m = /[#&]t=([\w-]+)/.exec(window.location.hash);
    if (!m) return;
    unpack(m[1]).then((x) => {
      if (!x) return say("That share link is damaged.");
      setInitial(x.s); setIntent(x.i); setProgram(x.p); setShared(true); setCalls(0);
    });
  }, []);

  async function toggleSources() {
    if (sources) return setSources(null);
    const j = await fetch("/api/sources").then((r) => r.json()).catch(() => ({ rows: [] }));
    setSources(j.rows);
  }

  async function compose(change?: string, asked = intent) {
    setBusy(true);
    setSaved(false);
    setError("");
    setCalls((n) => n + 1);
    setAdding(false);
    const base = change ? program : "";
    if (!change) { setProgram(""); setShared(false); setInitial(undefined); }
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
      let fixed = false;
      if (!isValid(final)) { // repair through Autofix. It is a model call, so the counter includes it
        setCalls((n) => n + 1);
        const fix = await fetch("/api/fix", { method: "POST", body: JSON.stringify({ intent: asked, generation: final }) })
          .then((r) => r.json()).catch(() => null);
        if (fix?.content) { final = fix.content; fixed = true; }
        else if (base) final = base; // a failed patch leaves the screen as it was
        else throw new Error("unfixable");
      }
      if (base) {
        // Show what the model sent back before it touches the screen.
        const was = statements(base), sent = statements(text);
        setPatch({ change: change!, final, fixed, base, rows: [...sent.entries()].map(([name, now]) => ({ name, old: was.get(name) ?? null, now })) });
      } else setProgram(final);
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
  function reset() {
    setProgram(""); setCalls(0); setSaved(false); setAdding(false); setError(""); setShared(false); setInitial(undefined);
    setXray(false); setInspect(null); setPatch(null); setLab(false);
    if (window.location.hash) history.replaceState(null, "", window.location.pathname);
  }

  async function share() {
    const t = await pack({ v: 1, p: program, i: intent, s: live.current });
    const url = `${window.location.origin}${window.location.pathname}#t=${t}`;
    history.replaceState(null, "", `#t=${t}`);
    const kb = (url.length / 1024).toFixed(1);
    try {
      if (navigator.share) { await navigator.share({ title: "Our trip on WaySplit", url }); return; }
      await navigator.clipboard.writeText(url);
      say(`Link copied (${kb} KB). It carries the whole screen as a program: friends open it with 0 model calls.`);
    } catch { say(`Share link is in the address bar (${kb} KB).`); }
  }

  /* X-ray: a tap shows the statement that drew the card and where its numbers come from. */
  function onXrayClick(e: React.MouseEvent) {
    if (!xray) return;
    e.preventDefault(); e.stopPropagation();
    const t = readSourceTarget(e.target, box.current);
    if (!t) return;
    hit.current?.classList.remove("ws-xray-hit");
    t.element.classList.add("ws-xray-hit"); hit.current = t.element;
    const lines = program.split("\n");
    const top = t.id.split(".")[0];
    const lineNo = lines.findIndex((l) => stmtName(l) === top);
    const ds = dataSources(parser.parse(program));
    const c = ds?.components[t.id] ?? ds?.components[top];
    const find = (n: string) => lines.find((l) => stmtName(l) === n)?.trim() ?? "";
    setInspect({ id: t.id, prop: t.prop, line: lines[lineNo]?.trim() ?? "", lineNo: lineNo + 1,
      props: Object.entries(c?.props ?? {}).map(([k, v]) => [k, v.expr] as [string, string]).filter(([, v]) => v),
      via: (c?.via ?? []).map((n) => [n, ds?.formulas[n] ?? find(n)] as [string, string]),
      queries: (c?.queries ?? []).map((n) => [n, find(n)] as [string, string]), state: c?.state ?? [] });
  }
  useEffect(() => { if (!xray) { hit.current?.classList.remove("ws-xray-hit"); setInspect(null); } }, [xray]);

  /* Break it: delete one bracket, let Autofix repair it. Autofix is a model call, so the counter shows it. */
  async function breakIt() {
    setLab(false);
    const lines = program.split("\n");
    // A bracket from the middle of the program: the parser can't auto-close it, so later statements break too.
    const cands = lines.map((l, k) => [l, k] as const).filter(([l]) => /^\w+ = \w+\(\[.*\]\)$/.test(l.trim()) && !/^root\b/.test(l.trim()));
    const i = cands[0]?.[1];
    if (i == null) return say("Nothing to break.");
    lines[i] = lines[i].replace(/\]\)\s*$/, ")");
    const broken = lines.join("\n");
    const errs = parser.parse(broken).meta.errors.length + parser.parse(broken).meta.unresolved.length;
    setProgram(broken);
    setFixing(`Deleted one “]” from ${stmtName(lines[i])}. The parser now sees ${errs} problems. Sending to Autofix…`);
    const t0 = performance.now();
    setCalls((n) => n + 1);
    const fix = await fetch("/api/fix", { method: "POST", body: JSON.stringify({ intent, generation: broken }) }).then((r) => r.json()).catch(() => null);
    if (fix?.content && isValid(fix.content)) {
      setProgram(fix.content);
      setFixing(`Autofix repaired it in ${((performance.now() - t0) / 1000).toFixed(1)} s. Your levers and choices stayed.`);
    } else { setProgram(program); setFixing("Autofix could not repair it, so the screen went back as it was."); }
    setTimeout(() => setFixing(""), 6000);
  }

  return (
    <div className={`ws-app${xray ? " ws-xray" : ""}`} data-mode={mode}>
      {!program && <TripBuilder busy={busy} onBuild={(req) => { setIntent(req); compose(undefined, req); }} />}
      {program && <div className="ws-topbar">
        <button className="ws-link" onClick={reset} disabled={busy}>← New</button>
        <span className="ws-tools">
          <ModeSwitch />
          <button className="ws-tool" onClick={share} disabled={busy} aria-label="Share this trip">🔗<span>Share</span></button>
          <button className="ws-tool" aria-pressed={xray} onClick={() => setXray(!xray)} aria-label="X-ray mode">🔬<span>X-ray</span></button>
          <button className="ws-tool" aria-pressed={lab} onClick={() => setLab(!lab)} aria-label="OpenUI lab">🧪<span>Lab</span></button>
        </span>
        <small className="ws-calls" data-testid="calls">Model calls: {calls}</small>
      </div>}
      {shared && <p className="ws-notice">🔗 Opened from a shared link. This screen was rebuilt from its program: 0 model calls.</p>}
      {xray && <p className="ws-notice ws-notice-xray">🔬 X-ray on. Tap any card to see the line of OpenUI Lang that drew it.</p>}
      {fixing && <p className="ws-notice ws-notice-fix" role="status">🛠️ {fixing}</p>}
      {lab && <div className="ws-card ws-lab">
        <h2 className="ws-h2">OpenUI lab</h2>
        <button className="ws-lab-item" onClick={breakIt} disabled={busy}><b>💥 Break it</b><span>Delete a bracket from the program and watch Autofix repair it.</span></button>
        <button className="ws-lab-item" onClick={() => { setLab(false); setCompare(true); }} disabled={busy || !intent}><b>⚖️ Same request, two models</b><span>Compose this trip on two free Gateway models side by side.</span></button>
        <button className="ws-lab-item" onClick={() => { setLab(false); setShowCode(true); }}><b>📜 View program</b><span>{program.split("\n").filter(Boolean).length} lines of OpenUI Lang draw this whole screen.</span></button>
      </div>}
      {saved && <p className="ws-notice ws-notice-warn">Model unavailable. Showing the saved example trip.</p>}
      {error && <p className="ws-notice ws-notice-warn" role="alert">{error}</p>}
      <div ref={box} onClickCapture={onXrayClick}>
        <Renderer library={library} response={program} isStreaming={busy} initialState={initial}
          toolProvider={toolProvider} onAction={onAction} onError={onError} onStateUpdate={(s) => { live.current = s; }} />
      </div>
      {inspect && <div className="ws-xray-sheet" role="dialog" aria-label="Where this came from">
        <div className="ws-xray-top"><b>{inspect.id}{inspect.prop ? ` · ${inspect.prop}` : ""}</b>
          <span className="ws-muted ws-small">line {inspect.lineNo} of {program.split("\n").filter(Boolean).length}</span>
          <button className="ws-link" onClick={() => setXray(false)}>Close</button></div>
        <p className="ws-small ws-muted">The model wrote this line once:</p>
        <pre className="ws-code">{inspect.line}</pre>
        {inspect.via.some(([, f]) => f.includes("@")) && <><p className="ws-small ws-muted">Its numbers are computed in your browser by:</p>
          <pre className="ws-code">{inspect.via.filter(([, f]) => f.includes("@")).map(([n, f]) => `${n} = ${f.replace(/^\s*\w+\s*=\s*/, "")}`).join("\n")}</pre></>}
        {inspect.via.some(([, f]) => !f.includes("@")) && <><p className="ws-small ws-muted">From inputs the model copied from your taps:</p>
          <pre className="ws-code">{inspect.via.filter(([, f]) => !f.includes("@")).map(([n, f]) => { const t = `${n} = ${f.replace(/^\s*\w+\s*=\s*/, "")}`; return t.length > 90 ? `${t.slice(0, 87)}…` : t; }).join("\n")}</pre></>}
        {inspect.queries.length > 0 && <><p className="ws-small ws-muted">From data fetched once:</p>
          <pre className="ws-code">{inspect.queries.map(([, l]) => l.length > 120 ? `${l.slice(0, 117)}…` : l).join("\n")}</pre></>}
        {inspect.state.length > 0 && <p className="ws-small">Reacts to your taps on <b>{inspect.state.join(", ")}</b>, with no model call.</p>}
      </div>}
      {patch && <div className="ws-card ws-patch" role="dialog" aria-label="Patch from the model">
        <h2 className="ws-h2">The model sent a patch</h2>
        <p className="ws-small ws-muted">“{patch.change.split(".")[0]}” changed {patch.rows.length} of {statements(patch.base).size} statements. The rest of your screen, and your choices, stay as they are.{patch.fixed ? " Autofix repaired it first." : ""}</p>
        <div className="ws-diff">{patch.rows.map((r) => <div key={r.name}>
          {r.old && r.old !== r.now && <pre className="ws-del">− {r.old}</pre>}
          <pre className={r.old === r.now ? "ws-same" : "ws-add"}>{r.old === r.now ? "  " : "+ "}{r.now}</pre>
        </div>)}</div>
        <div className="ws-patch-bar">
          <button className="ws-btn ws-btn-primary" onClick={() => { setProgram(patch.final); setPatch(null); say("Patch merged with mergeStatements. Nothing else was regenerated."); }}>Apply patch</button>
          <button className="ws-btn ws-btn-secondary" onClick={() => setPatch(null)}>Discard</button>
        </div>
      </div>}
      {adding && <div className="ws-card ws-addc"><h2 className="ws-h2">Add a constraint</h2><div className="ws-presets">{CHIPS.map((c) => (
        <button key={c} className="ws-preset" disabled={busy} onClick={() => compose(`New constraint: ${c}. Current lever values: ${JSON.stringify(state.current)}`)}>{c}</button>
      ))}</div><button className="ws-link" onClick={() => setAdding(false)}>Cancel</button></div>}
      {program && <>
        <button className="ws-link ws-viewcode" onClick={() => setShowCode((v) => !v)} aria-expanded={showCode}>{showCode ? "Hide program" : "View program"}</button>
        {showCode && <div className="ws-drawer" role="dialog" aria-label="Generated program"><pre>{program}</pre></div>}
        <button className="ws-link" onClick={toggleSources} aria-expanded={!!sources}>{sources ? "Hide sources" : "Where the numbers come from"}</button>
        {sources && <div className="ws-card ws-sources"><table><tbody>{sources.map((r) => (
          <tr key={r.item}><th scope="row">{r.item}</th><td><b>{r.value}</b><div className="ws-muted ws-small">{r.basis}{r.source && <> · <a href={r.source} target="_blank" rel="noopener noreferrer">source</a></>}</div></td></tr>
        ))}</tbody></table></div>}
      </>}
      {compare && <ModelCompare intent={intent} toolProvider={toolProvider} onClose={() => setCompare(false)} />}
      {toast && <div className="ws-toast" role="status">{toast}</div>}
      <footer className="ws-footer">
        Timetables are unofficial GTFS from reclaimchennai/India_GTFS (Indian Railways and state bus operators): no seats, no live running, “approx.” times are interpolated.
        Places from OpenStreetMap Nominatim, roads from OSRM. Road times are typical, a time-of-day heuristic, unless marked live. Fuel price, tolls and train fares are fetched with sources where we have them; bus fares and cab prices are estimates. See “Where the numbers come from”. Food stops and diet tags © OpenStreetMap contributors. Map © OpenFreeMap.
      </footer>
    </div>
  );
}
