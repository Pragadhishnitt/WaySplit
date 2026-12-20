"use client";
import { dataSources } from "@openuidev/lang-core";
import {
  createParser,
  mergeStatements,
  readSourceTarget,
  Renderer,
  type ActionEvent,
  type OpenUIError,
} from "@openuidev/react-lang";
import { useEffect, useRef, useState } from "react";
import { GOLDEN } from "../golden";
import { library, DemoContext, StreamContext } from "../library";
import dynamic from "next/dynamic";
import { ArrowLeft, Code2, Share2, Ellipsis, X, Activity, Archive } from "lucide-react";
import Landing, { Brand, Theme, examples } from "./Landing";
import { savedPlan } from "../RouteArt";
const ModelCompare = dynamic(() => import("./ModelCompare"));
const TripBuilder = dynamic(() => import("./TripBuilder"));
import { useViewport } from "./viewport";

// Keep the plan snapshot date separate from the travel date and live feed time.
const toolProvider = {
  live_legs: async (args: Record<string, unknown>) => {
    const res = await fetch("/api/live", { method: "POST", body: JSON.stringify(args) });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },
  plan_trip: async (args: Record<string, unknown>) => {
    const res = await fetch("/api/plan", { method: "POST", body: JSON.stringify(args) });
    if (!res.ok) throw new Error(await res.text());
    return {
      ...(await res.json()),
      snapshotDate: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }),
    };
  },
};
const offlineTools = {
  plan_trip: async () => savedPlan,
  live_legs: async () => ({ mode: "none", asOf: "", nowAbs: -99999, road: {}, delays: {} }),
};
const demoPatch = `$loo = true
matrix = StopMatrix(@StopFit(plan, legs, active, people, $detour, $strict, $loo), $halts, active)
levers = LeverPanel([looToggle, shiftLever, detourLever, haltLever, dodgeToggle, strictToggle])
looToggle = Toggle("Restrooms required", $loo)`;
const parser = createParser(library.toJSONSchema(), library.root);
/** Judge a generation once, after the stream ends (the Autofix docs' own test). */
const isValid = (text: string) => {
  const r = parser.parse(text);
  return (
    !r.meta.incomplete &&
    r.meta.errors.length === 0 &&
    r.meta.unresolved.length === 0 &&
    r.meta.orphaned.length === 0 &&
    r.root !== null
  );
};
const CHIPS = ["Toddler on board, need restrooms", "We are not taking our car", "Start a day later"];

/* ---------- share: the program itself travels in the link ---------- */
type Shared = { v: 1; p: string; i: string; s: Record<string, unknown> };
const b64u = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
const unb64u = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
async function pack(x: Shared) {
  const z = new Blob([JSON.stringify(x)]).stream().pipeThrough(new CompressionStream("deflate-raw"));
  return b64u(new Uint8Array(await new Response(z).arrayBuffer()));
}
async function unpack(s: string): Promise<Shared | null> {
  try {
    const z = new Blob([unb64u(s)]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const x = JSON.parse(await new Response(z).text());
    return x?.v === 1 && typeof x.p === "string" ? x : null;
  } catch {
    return null;
  }
}

/* ---------- patch preview ---------- */
const stmtName = (line: string) => /^\s*(\$?[A-Za-z_][\w]*)\s*=/.exec(line)?.[1] ?? null;
function statements(text: string) {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) {
    const n = stmtName(line);
    if (n) m.set(n, line.trim());
  }
  return m;
}
type Patch = {
  change: string;
  rows: { name: string; old: string | null; now: string }[];
  final: string;
  fixed: boolean;
  base: string;
};

/* ---------- X-ray ---------- */
type Inspect = {
  id: string;
  prop?: string;
  line: string;
  lineNo: number;
  props: [string, string][];
  via: [string, string][];
  queries: [string, string][];
  state: string[];
};

export default function Cockpit() {
  const { mode } = useViewport();
  const recent = useRef(new Map<string, string>());
  const [reused, reuse] = useState(false);
  const [builder, build] = useState(false);
  const [light, setLight] = useState(false);
  const [taps, tap] = useState(0);
  const [delta, setDelta] = useState("");
  const [editing, setEditing] = useState(false);
  const [recording, setRecording] = useState(false);
  const [failure, fail] = useState("");
  const code = useRef<HTMLPreElement>(null);
  const panel = useRef<HTMLDialogElement>(null);
  const [sourcesOpen, openSources] = useState(false);
  const theme = <Theme light={light} toggle={() => setLight(!light)} />;

  const [intent, setIntent] = useState("");
  const [program, setProgram] = useState("");
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const [calls, setCalls] = useState(0); // shown on screen: proof that taps cost no model calls

  const state = useRef<unknown>(null);

  const [error, setError] = useState("");
  const [showCode, setShowCode] = useState(false);
  const [sources, setSources] = useState<{ item: string; value: string; basis: string; source?: string }[] | null>(
    null,
  );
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

  const say = (t: string) => {
    setToast(t);
    setTimeout(() => setToast((x) => (x === t ? "" : x)), 3500);
  };

  const dialog = !!(adding || patch || sourcesOpen || lab || inspect);
  useEffect(() => {
    if (dialog) panel.current?.showModal();
    else panel.current?.close();
  }, [dialog]);
  function dismiss() {
    setAdding(false);
    setPatch(null);
    openSources(false);
    setLab(false);
    setInspect(null);
    if (inspect) setXray(false);
  }
  useEffect(() => {
    if (!window.location.hash && new URLSearchParams(location.search).get("demo") === "1") {
      // Warm the currency glyph in both local families before the offline replay.
      for (const family of ["JetBrains Mono Variable", "Manrope Variable"]) {
        void document.fonts.load(`600 14px "${family}"`, "₹").catch(() => {});
      }
      setRecording(true);
      setBusy(true);
      setIntent(examples[0].intent);
      const lines = GOLDEN.trimEnd().split("\n");
      let i = 0;
      const timer = setInterval(() => {
        i++;
        setProgram(lines.slice(0, i).join("\n"));
        if (i >= lines.length) {
          clearInterval(timer);
          setBusy(false);
        }
      }, 95);
      return () => clearInterval(timer);
    }
  }, []);
  useEffect(() => {
    if (busy && code.current) code.current.scrollTop = code.current.scrollHeight;
  }, [program, delta, busy, showCode]);
  // Open a shared trip: the program and lever state come from the link. No model call.
  useEffect(() => {
    const m = /[#&]t=([\w-]+)/.exec(window.location.hash);
    if (!m) return;
    unpack(m[1]).then((x) => {
      if (!x) return say("That share link is damaged.");
      setInitial(x.s);
      setIntent(x.i);
      setProgram(x.p);
      setShared(true);
      setCalls(0);
    });
  }, []);

  async function toggleSources() {
    openSources(true);
    setLab(false);
    if (sources) return;
    const j = await fetch("/api/sources")
      .then((r) => r.json())
      .catch(() => ({ rows: [] }));
    setSources(j.rows);
  }

  async function compose(change?: string, asked = intent) {
    setBusy(true);
    setEditing(!!change);
    setDelta("");
    fail("");
    build(false);
    if (!change) {
      setRecording(false);
      tap(0);
    }

    setError("");
    setAdding(false);
    if (recording && change) {
      const final = mergeStatements(program, demoPatch);
      if (isValid(final))
        setPatch({
          change,
          base: program,
          final,
          fixed: false,
          rows: Array.from(statements(demoPatch), ([name, now]) => ({
            name,
            now,
            old: statements(program).get(name) ?? null,
          })),
        });
      else say("Unable to apply this saved change.");
      setBusy(false);
      setEditing(false);
      return;
    }
    const cacheKey = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" }) + asked;
    if (!change) {
      const cached = recent.current.get(cacheKey);
      reuse(!!cached);
      if (cached) {
        setProgram(cached);
        setBusy(false);
        return;
      }
    }
    setCalls((n) => n + 1);
    const base = change ? program : "";
    if (!change) {
      setProgram("");
      setShared(false);
      setInitial(undefined);
    }
    let text = "";
    try {
      const res = await fetch("/api/compose", {
        method: "POST",
        body: JSON.stringify({ intent: asked, program: base || undefined, change }),
      });
      if (!res.ok || !res.body) throw new Error("compose failed");
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let last = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
        if (performance.now() - last > 50) {
          last = performance.now();
          if (base) setDelta(text);
          else setProgram(text);
        }
      }
      if (!text.trim()) throw new Error("empty");
      let final = base ? mergeStatements(base, text) : text;
      let fixed = false;
      if (!isValid(final)) {
        // repair through Autofix. It is a model call, so the counter includes it
        setCalls((n) => n + 1);
        const fix = await fetch("/api/fix", {
          method: "POST",
          body: JSON.stringify({ intent: asked, generation: final }),
        })
          .then((r) => r.json())
          .catch(() => null);
        if (fix?.content && isValid(fix.content)) {
          final = fix.content;
          fixed = true;
        } // a failed patch leaves the screen as it was
        else throw new Error("unfixable");
      }
      if (base) {
        // Show what the model sent back before it touches the screen.
        const was = statements(base),
          sent = statements(final);
        setPatch({
          change: change!,
          final,
          fixed,
          base,
          rows: [...sent.entries()]
            .filter(([n, v]) => was.get(n) !== v)
            .map(([name, now]) => ({ name, old: was.get(name) ?? null, now })),
        });
      } else {
        if (examples.some((e) => e.intent === asked)) recent.current.set(cacheKey, final);
        setProgram(final);
      }
    } catch {
      if (!base) {
        setProgram("");
        fail("Couldn’t compose this trip. Retry or explore the saved route.");
        setShowCode(false);
      } else say("Couldn’t apply that change. Your trip is unchanged.");
    }
    setBusy(false);
    setEditing(false);
    setDelta("");
  }

  function onAction(e: ActionEvent) {
    if (e.type === "open_url") window.open(String(e.params.url), "_blank", "noopener");
    if (e.type === "continue_conversation") {
      state.current = e.params.context;
      setAdding(true);
    }
  }
  function onError(errs: OpenUIError[]) {
    // Data-source failures only. A failed live_legs call is fine: the screen says "no live data".
    const plan = errs.find(
      (e) =>
        (e.source === "query" || e.code === "tool-error") &&
        (e.statementId === "plan" || JSON.stringify(e).includes("plan_trip")),
    );
    setError(plan ? String(plan.message ?? "Could not load trip data.").replace(/^Error:\s*/, "") : "");
  }
  function reset() {
    setProgram("");
    setCalls(0);
    setAdding(false);
    setError("");
    setShared(false);
    setInitial(undefined);
    setXray(false);
    setInspect(null);
    setPatch(null);
    setLab(false);
    reuse(false);
    setRecording(false);
    setShowCode(false);
    setToast("");
    setIntent("");
    fail("");
    tap(0);
    live.current = {};
    history.replaceState(null, "", window.location.pathname);
  }

  async function share() {
    const t = await pack({ v: 1, p: program, i: intent, s: live.current });
    const url = `${window.location.origin}${window.location.pathname}#t=${t}`;
    history.replaceState(null, "", `#t=${t}`);
    const kb = (url.length / 1024).toFixed(1);
    try {
      if (navigator.share) {
        await navigator.share({ title: "Our trip on WaySplit", url });
        return;
      }
      await navigator.clipboard.writeText(url);
      say(`Link copied (${kb} KB). It carries the whole screen as a program: friends open it with 0 model calls.`);
    } catch {
      say(`Share link is in the address bar (${kb} KB).`);
    }
  }

  /* X-ray: a tap shows the statement that drew the card and where its numbers come from. */
  function onXrayClick(e: React.MouseEvent) {
    if (!xray) return;
    e.preventDefault();
    e.stopPropagation();
    const t = readSourceTarget(e.target, box.current);
    if (!t) return;
    hit.current?.classList.remove("ws-xray-hit");
    t.element.classList.add("ws-xray-hit");
    hit.current = t.element;
    const lines = program.split("\n");
    const top = t.id.split(".")[0];
    const lineNo = lines.findIndex((l) => stmtName(l) === top);
    const ds = dataSources(parser.parse(program));
    const c = ds?.components[t.id] ?? ds?.components[top];
    const find = (n: string) => lines.find((l) => stmtName(l) === n)?.trim() ?? "";
    setInspect({
      id: t.id,
      prop: t.prop,
      line: lines[lineNo]?.trim() ?? "",
      lineNo: lineNo + 1,
      props: Object.entries(c?.props ?? {})
        .map(([k, v]) => [k, v.expr] as [string, string])
        .filter(([, v]) => v),
      via: (c?.via ?? []).map((n) => [n, ds?.formulas[n] ?? find(n)] as [string, string]),
      queries: (c?.queries ?? []).map((n) => [n, find(n)] as [string, string]),
      state: c?.state ?? [],
    });
  }
  useEffect(() => {
    if (!xray) {
      hit.current?.classList.remove("ws-xray-hit");
      setInspect(null);
    }
  }, [xray]);

  /* Break it: delete one bracket, let Autofix repair it. Autofix is a model call, so the counter shows it. */
  async function breakIt() {
    setLab(false);
    const lines = program.split("\n");
    // A bracket from the middle of the program: the parser can't auto-close it, so later statements break too.
    const cands = lines
      .map((l, k) => [l, k] as const)
      .filter(([l]) => /^\w+ = \w+\(\[.*\]\)$/.test(l.trim()) && !/^root\b/.test(l.trim()));
    const i = cands[0]?.[1];
    if (i == null) return say("Nothing to break.");
    lines[i] = lines[i].replace(/\]\)\s*$/, ")");
    const broken = lines.join("\n");
    const errs = parser.parse(broken).meta.errors.length + parser.parse(broken).meta.unresolved.length;
    setProgram(broken);
    setFixing(
      `Deleted one “]” from ${stmtName(lines[i])}. The parser now sees ${errs} problems. Sending to Autofix…`,
    );
    const t0 = performance.now();
    setCalls((n) => n + 1);
    const fix = await fetch("/api/fix", { method: "POST", body: JSON.stringify({ intent, generation: broken }) })
      .then((r) => r.json())
      .catch(() => null);
    if (fix?.content && isValid(fix.content)) {
      setProgram(fix.content);
      setFixing(
        `Autofix repaired it in ${((performance.now() - t0) / 1000).toFixed(1)} s. Your levers and choices stayed.`,
      );
    } else {
      setProgram(program);
      setFixing("Autofix could not repair it, so the screen went back as it was.");
    }
    setTimeout(() => setFixing(""), 6000);
  }

  function applyPatch() {
    if (!patch) return;
    const selectors: Record<string, string> = {
      LeverPanel: ".ws-sec-levers",
      Toggle: ".ws-sec-levers",
      Lever: ".ws-sec-levers",
      StopMatrix: ".ws-sec-matrix",
      TripMap: ".ws-sec-map",
      LegOptions: ".ws-sec-options",
      TripSummary: ".ws-summary",
      LegChain: ".ws-sec-chain",
      Notice: ".ws-notice",
      ActionBar: ".ws-actionbar",
      Cockpit: ".ws-head",
      Itinerary: ".ws-itinerary",
      DayCard: ".ws-itinerary",
      TapButton: ".ws-actionbar",
    };
    const changed = new Set(
      patch.rows.map((r) => selectors[/=\s*(\w+)\(/.exec(r.now)?.[1] ?? ""]).filter(Boolean),
    );
    if (!changed.size) changed.add(".ws-sec-chain, .ws-sec-options");
    setProgram(patch.final);
    setPatch(null);
    say("Patch applied · " + patch.rows.length + " statements changed");
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const first = changed.has(".ws-sec-levers") ? ".ws-sec-levers" : [...changed][0];
        box.current?.querySelector(first)?.scrollIntoView({ block: "start" });
        if (!matchMedia("(prefers-reduced-motion: reduce)").matches)
          for (const sel of changed)
            box.current
              ?.querySelector(sel)
              ?.animate(
                [{ boxShadow: "inset 0 0 0 3px var(--amber)", background: "var(--flash)" }, { boxShadow: "none" }],
                { duration: 1100 },
              );
      }),
    );
  }
  const running = !!program || busy;

  const lines = (delta || program).trimEnd().split("\n");
  return (
    <div className={"ws-app" + (light ? " light" : "") + (xray ? " ws-xray" : "")} data-mode={mode}>
      {!running &&
        (builder ? (
          <div className="builder">
            <button onClick={() => build(false)}>
              <ArrowLeft /> Back
            </button>
            <TripBuilder
              busy={busy}
              onBuild={(req) => {
                setIntent(req);
                compose(undefined, req);
              }}
            />
          </div>
        ) : (
          <Landing
            intent={intent}
            edit={setIntent}
            error={failure}
            go={(req) => {
              setIntent(req);
              compose(undefined, req);
            }}
            advanced={() => build(true)}
            theme={theme}
          />
        ))}
      {running && (
        <>
          <header className="toolbar">
            <button onClick={reset} disabled={busy} aria-label="New trip">
              <ArrowLeft />
              <span>New trip</span>
            </button>
            <Brand />
            <div className="meter" data-testid="calls" aria-live="polite">
              <b>
                <Activity />
                Model calls: {calls}
              </b>
              <span>
                {taps} {taps === 1 ? "tap" : "taps"} · 0 calls
              </span>
            </div>
            {reused && (
              <span className="saved">
                <Archive />
                Reopened
              </span>
            )}
            {recording && (
              <span className="saved">
                <Archive />
                Saved demo
              </span>
            )}
            <button
              className="view"
              title="View program"
              onClick={() => setShowCode(!showCode)}
              aria-expanded={showCode}
              aria-label="View program"
            >
              <Code2 />
              <span>View program</span>
            </button>
            <button className="share" onClick={share} disabled={busy} aria-label="Share trip">
              <Share2 />
            </button>
            {theme}
            <button aria-label="More tools" onClick={() => setLab(true)}>
              <Ellipsis />
            </button>
          </header>
          <div className={"stage" + (showCode ? " withcode" : "") + (busy && !editing ? " composing" : "")}>
            <div
              className="render"
              ref={box}
              onClickCapture={(e) => {
                onXrayClick(e);
                if (xray) return;
                const target = (e.target as Element).closest("button,input,summary");
                if (target && !target.closest(".ws-actionbar,.handle,.jumps")) tap((t) => t + 1);
                if (target?.closest('[data-testid*="Refresh"]'))
                  say(recording ? "Saved demo · no live data" : "Refreshing live data…");
              }}
            >
              {program && (
                <DemoContext.Provider value={recording}>
                  <StreamContext.Provider value={busy && !editing}>
                    <Renderer
                      library={library}
                      response={program}
                      isStreaming={busy && !editing}
                      initialState={initial}
                      toolProvider={recording ? offlineTools : toolProvider}
                      onAction={onAction}
                      onError={onError}
                      onStateUpdate={(s) => {
                        live.current = s;
                      }}
                    />
                  </StreamContext.Provider>
                </DemoContext.Provider>
              )}
              {busy && (
                <div role="status" className="progress">
                  <Activity />
                  {editing ? "Composing your patch…" : "Composing your screen…"} {recording && " · Saved"}
                </div>
              )}
            </div>
            {showCode && (
              <aside className="code">
                <header>
                  <Code2 /> OpenUI Lang{" "}
                  <button aria-label="Close program" onClick={() => setShowCode(false)}>
                    <X />
                  </button>
                </header>
                <pre ref={code}>
                  {lines.map((l, i) => (
                    <span className={busy && i === lines.length - 1 ? "current" : ""} key={i}>
                      <i>{i + 1}</i>
                      <code>
                        <b>{stmtName(l)}</b>
                        {l.replace(/^\s*\$?\w+(?=\s*=)/, "")}
                      </code>
                    </span>
                  ))}
                </pre>
              </aside>
            )}
          </div>
          {(shared || xray || fixing || error) && (
            <div className="notice" role={error ? "alert" : "status"}>
              {error ||
                fixing ||
                (xray ? "X-ray on · Tap a component to inspect it" : "Shared trip · rebuilt without a model call")}
              <button
                aria-label="Dismiss"
                onClick={() => {
                  setShared(false);
                  setFixing("");
                  setXray(false);
                  setError("");
                }}
              >
                <X />
              </button>
            </div>
          )}
        </>
      )}
      <dialog ref={panel} onCancel={dismiss} aria-label="Trip tools">
        <button className="close" onClick={dismiss} aria-label="Close">
          <X />
        </button>
        {lab && (
          <div className="menu">
            <h2>Trip tools</h2>
            <button
              onClick={() => {
                setLab(false);
                share();
              }}
              disabled={busy}
            >
              Share trip
            </button>
            <button
              onClick={() => {
                setLab(false);
                setXray(!xray);
              }}
            >
              {xray ? "Disable" : "Enable"} X-ray · inspect components
            </button>
            <button onClick={toggleSources}>Where the numbers come from</button>
            {!recording && (
              <>
                <button onClick={breakIt} disabled={busy}>
                  Test Autofix · 1 model call
                </button>
                <button
                  onClick={() => {
                    setLab(false);
                    setCompare(true);
                    setCalls((n) => n + 2);
                  }}
                  disabled={busy || !intent}
                >
                  Compare two models · 2 calls
                </button>
              </>
            )}
          </div>
        )}
        {sourcesOpen && (
          <>
            <h2>Sources</h2>
            {!sources
              ? "Loading…"
              : !sources.length
                ? "Source list unavailable."
                : sources.map((r) => (
                    <p key={r.item}>
                      <b>
                        {r.item} · {r.value}
                      </b>
                      <br />
                      {r.basis} {r.source && <a href={r.source}>Source</a>}
                    </p>
                  ))}
          </>
        )}
        {inspect && (
          <div className="ws-xray-sheet" aria-label="Where this came from">
            <div className="ws-xray-top">
              <b>
                {inspect.id}
                {inspect.prop ? ` · ${inspect.prop}` : ""}
              </b>
              <span className="ws-muted ws-small">
                line {inspect.lineNo} of {program.split("\n").filter(Boolean).length}
              </span>
              <button className="ws-link" onClick={() => setXray(false)}>
                Close
              </button>
            </div>
            <p className="ws-small ws-muted">OpenUI statement</p>
            <pre className="ws-code">{inspect.line}</pre>
            {inspect.via.some(([, f]) => f.includes("@")) && (
              <>
                <p className="ws-small ws-muted">Its numbers are computed in your browser by:</p>
                <pre className="ws-code">
                  {inspect.via
                    .filter(([, f]) => f.includes("@"))
                    .map(([n, f]) => `${n} = ${f.replace(/^\s*\w+\s*=\s*/, "")}`)
                    .join("\n")}
                </pre>
              </>
            )}
            {inspect.via.some(([, f]) => !f.includes("@")) && (
              <>
                <p className="ws-small ws-muted">From inputs the model copied from your taps:</p>
                <pre className="ws-code">
                  {inspect.via
                    .filter(([, f]) => !f.includes("@"))
                    .map(([n, f]) => {
                      const t = `${n} = ${f.replace(/^\s*\w+\s*=\s*/, "")}`;
                      return t.length > 90 ? `${t.slice(0, 87)}…` : t;
                    })
                    .join("\n")}
                </pre>
              </>
            )}
            {inspect.queries.length > 0 && (
              <>
                <p className="ws-small ws-muted">From data fetched once:</p>
                <pre className="ws-code">
                  {inspect.queries.map(([, l]) => (l.length > 120 ? `${l.slice(0, 117)}…` : l)).join("\n")}
                </pre>
              </>
            )}
            {inspect.state.length > 0 && (
              <p className="ws-small">
                Reacts to your taps on <b>{inspect.state.join(", ")}</b>, with no model call.
              </p>
            )}
          </div>
        )}
        {patch && (
          <div className="ws-card ws-patch">
            <h2 className="ws-h2">{recording ? "Saved patch" : "Review patch"}</h2>
            {recording && <p>Only stops with a restroom will be selectable. Turn the new switch off to undo.</p>}
            <p className="ws-small ws-muted">
              “{patch.change.split(".")[0]}” affects {patch.rows.length} statements. Review the changes before
              applying them.{patch.fixed ? " Autofix repaired it first." : ""}
            </p>
            <details className="ws-diff">
              <summary>View changed OpenUI statements</summary>
              {patch.rows.map((r) => (
                <div key={r.name}>
                  {r.old && r.old !== r.now && <pre className="ws-del">− {r.old}</pre>}
                  <pre className={r.old === r.now ? "ws-same" : "ws-add"}>
                    {r.old === r.now ? "  " : "+ "}
                    {r.now}
                  </pre>
                </div>
              ))}
            </details>
            <div className="ws-patch-bar">
              <button className="ws-btn ws-btn-primary" onClick={applyPatch}>
                Apply patch
              </button>
              <button className="ws-btn ws-btn-secondary" onClick={() => setPatch(null)}>
                Discard
              </button>
            </div>
          </div>
        )}
        {adding && (
          <div className="ws-card ws-addc">
            <h2 className="ws-h2">Add a constraint</h2>
            <div className="ws-presets">
              {(recording ? CHIPS.slice(0, 1) : CHIPS).map((c) => (
                <button
                  key={c}
                  className="ws-preset"
                  disabled={busy || (recording && program.includes("looToggle"))}
                  onClick={() =>
                    compose(`New constraint: ${c}. Current lever values: ${JSON.stringify(state.current)}`)
                  }
                >
                  {recording && program.includes("looToggle") ? "Restroom switch already added" : c}
                </button>
              ))}
            </div>
            <button className="ws-link" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        )}
      </dialog>
      {compare && <ModelCompare intent={intent} toolProvider={toolProvider} onClose={() => setCompare(false)} />}
      {toast && (
        <div className="ws-toast" role="status">
          {toast}
        </div>
      )}
    </div>
  );
}
