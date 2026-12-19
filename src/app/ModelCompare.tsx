"use client";
import { createParser, Renderer } from "@openuidev/react-lang";
import { useEffect, useState } from "react";
import { library } from "../library";

/** Same request, two free Gateway models, side by side. Both must produce valid OpenUI Lang for the same components. */
const MODELS = [
  { id: "google/gemini-4-hydrogen-free", name: "Gemini 4 Hydrogen" },
  { id: "google/gemini-3.6-flash-free", name: "Gemini 3.6 Flash" },
];
const parser = createParser(library.toJSONSchema(), library.root);
type Run = { text: string; done: boolean; ms: number; error: string };

export default function ModelCompare({ intent, toolProvider, onClose }: {
  intent: string; toolProvider: Record<string, (a: Record<string, unknown>) => Promise<unknown>>; onClose: () => void;
}) {
  const [runs, setRuns] = useState<Run[]>(MODELS.map(() => ({ text: "", done: false, ms: 0, error: "" })));
  const [tab, setTab] = useState(0);
  useEffect(() => {
    const ctl = new AbortController();
    MODELS.forEach(async (m, i) => {
      const t0 = performance.now();
      const put = (r: Partial<Run>) => setRuns((all) => all.map((x, j) => (j === i ? { ...x, ...r } : x)));
      try {
        const res = await fetch("/api/compose", { method: "POST", signal: ctl.signal, body: JSON.stringify({ intent, model: m.id }) });
        if (!res.ok || !res.body) throw new Error(await res.text().catch(() => "compose failed"));
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
        let text = "";
        for (;;) { const { value, done } = await reader.read(); if (done) break; text += value; put({ text }); }
        put({ done: true, ms: performance.now() - t0 });
      } catch (e) { if (!ctl.signal.aborted) put({ done: true, error: (e as Error).message.slice(0, 160), ms: performance.now() - t0 }); }
    });
    return () => ctl.abort();
  }, [intent]);

  return <div className="ws-compare" role="dialog" aria-label="Same request, two models">
    <div className="ws-compare-head">
      <div><b>Same request, two models</b><div className="ws-muted ws-small">2 model calls · same component library · same data</div></div>
      <button className="ws-btn ws-btn-secondary" onClick={onClose}>Close</button>
    </div>
    <div className="ws-compare-tabs" role="tablist">{MODELS.map((m, i) => {
      const r = runs[i], p = r.done && !r.error ? parser.parse(r.text) : null;
      const ok = p && !p.meta.incomplete && !p.meta.errors.length && !p.meta.unresolved.length && p.root;
      return <button key={m.id} role="tab" aria-selected={tab === i} onClick={() => setTab(i)}>
        <b>{m.name}</b>
        <small>{!r.done ? "composing…" : r.error ? "failed" : `${ok ? "✓ valid" : `⚠ ${p?.meta.errors.length ?? 0} errors`} · ${(r.ms / 1000).toFixed(1)} s · ${r.text.split("\n").filter(Boolean).length} lines`}</small>
      </button>;
    })}</div>
    <div className="ws-compare-grid">{MODELS.map((m, i) => (
      <div key={m.id} className={`ws-compare-col${tab === i ? " ws-compare-on" : ""}`}>
        {runs[i].error ? <p className="ws-notice ws-notice-warn">{m.name}: {runs[i].error}</p>
          : <Renderer library={library} response={runs[i].text} isStreaming={!runs[i].done} toolProvider={toolProvider} />}
      </div>))}
    </div>
  </div>;
}
