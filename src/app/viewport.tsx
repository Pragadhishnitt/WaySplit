"use client";
import { createContext, useContext, useEffect, useState } from "react";

export type ViewportMode = "laptop" | "phone";
export type ViewportPref = "auto" | ViewportMode;

type Ctx = {
  mode: ViewportMode;
  pref: ViewportPref;
  setPref: (p: ViewportPref) => void;
  cycle: () => void;
};

const ViewportCtx = createContext<Ctx>({
  mode: "laptop",
  pref: "auto",
  setPref: () => {},
  cycle: () => {},
});

const STORAGE_KEY = "waysplit:viewport-pref";
const BREAKPOINT = "(min-width: 960px)";

export function ViewportProvider({ children }: { children: React.ReactNode }) {
  const [autoMode, setAutoMode] = useState<ViewportMode>("laptop");
  const [pref, setPrefState] = useState<ViewportPref>("auto");

  useEffect(() => {
    const mq = window.matchMedia(BREAKPOINT);
    const sync = () => setAutoMode(mq.matches ? "laptop" : "phone");
    mq.addEventListener("change", sync);
    const id = requestAnimationFrame(() => {
      sync();
      try {
        const saved = sessionStorage.getItem(STORAGE_KEY);
        if (saved === "laptop" || saved === "phone" || saved === "auto") {
          setPrefState(saved);
        }
      } catch {
        // ignore storage errors
      }
    });
    return () => {
      cancelAnimationFrame(id);
      mq.removeEventListener("change", sync);
    };
  }, []);

  const setPref = (p: ViewportPref) => {
    setPrefState(p);
    try {
      sessionStorage.setItem(STORAGE_KEY, p);
    } catch {
      // ignore storage errors
    }
  };

  const mode: ViewportMode = pref === "auto" ? autoMode : pref;
  const cycle = () => {
    // Toggle between laptop and phone; if already overridden to match auto, return to auto
    const next: ViewportMode = mode === "laptop" ? "phone" : "laptop";
    setPref(next === autoMode ? "auto" : next);
  };

  return (
    <ViewportCtx.Provider value={{ mode, pref, setPref, cycle }}>
      {children}
    </ViewportCtx.Provider>
  );
}

export function useViewport() {
  return useContext(ViewportCtx);
}

export function ModeSwitch({ className = "" }: { className?: string }) {
  const { mode, pref, cycle } = useViewport();
  return (
    <button
      type="button"
      className={`ws-mode-pill ${className}`}
      onClick={cycle}
      title={pref === "auto" ? `Auto-detected ${mode} layout. Click to switch.` : `Locked to ${mode} layout. Click to switch.`}
      aria-label={`Layout mode: ${mode}${pref === "auto" ? " (auto)" : ""}. Click to switch`}
    >
      <span className="ws-mode-ico" aria-hidden>{mode === "laptop" ? "💻" : "📱"}</span>
      <span className="ws-mode-txt">{mode === "laptop" ? "Laptop" : "Phone"}</span>
      {pref === "auto" && <span className="ws-mode-auto">Auto</span>}
    </button>
  );
}
