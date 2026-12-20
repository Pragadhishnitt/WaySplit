import {
  ArrowUpRight,
  ArrowRight,
  Route,
  SlidersHorizontal,
  Navigation,
  Sparkles,
  Sun,
  Moon,
  CarFront,
  BusFront,
  TrainFront,
  CarTaxiFront,
} from "lucide-react";
import { RouteArt } from "../RouteArt";

const coast =
  "4 friends, 1 strict veg. Vellore to Chennai Saturday at 8 AM, Mamallapuram Sunday at 9 AM, Puducherry Monday by 2 PM, dodge Porur.";
export const examples = [
  {
    title: "Coast weekend",
    detail: "3 days · 4 friends · Own car",
    intent: coast + " We have a car.",
    icons: [CarFront, BusFront, TrainFront],
  },
  {
    title: "Car-free coast",
    detail: "3 days · 4 friends · No car",
    intent: coast + " We have no car.",
    icons: [BusFront, TrainFront, CarTaxiFront],
  },
  {
    title: "Chennai by 11",
    detail: "1 leg · 3 colleagues · Drive",
    intent: "3 colleagues, Vellore to Chennai today at 8 AM by 11 AM, driving our car.",
    icons: [CarFront],
  },
];
export function Brand() {
  return (
    <span className="brand">
      <Navigation fill="currentColor" size={28} />
      WaySplit
    </span>
  );
}
export function Theme({ light, toggle }: { light: boolean; toggle: () => void }) {
  return (
    <button className="icon" onClick={toggle} aria-label={light ? "Use dark theme" : "Use light theme"}>
      {light ? <Moon /> : <Sun />}
    </button>
  );
}
export default function Landing({
  intent,
  edit,
  go,
  advanced,
  theme,
  error,
}: {
  intent: string;
  edit: (s: string) => void;
  go: (s: string) => void;
  advanced: () => void;
  theme: React.ReactNode;
  error: string;
}) {
  return (
    <main className="landing">
      <div className="scenery">
        <RouteArt />
      </div>
      <header>
        <Brand />
        <span className="powered">
          Built with <strong>OpenUI</strong>
        </span>
        {theme}
      </header>
      <div className="hero">
        <div className="eyebrow">
          <Route size={17} /> Group trip planner
        </div>
        <h1>
          Change one leg.
          <br />
          <em>See the ripple.</em>
        </h1>
        <p>Plan once. Tap a leg to update the whole trip.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (intent.trim()) go(intent);
          }}
        >
          <textarea
            aria-label="Describe your trip"
            maxLength={2400}
            value={intent}
            onChange={(e) => edit(e.target.value)}
            placeholder="Where are you going, who’s coming, and when do you need to arrive?"
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                e.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div>
            <button type="button" onClick={advanced}>
              <SlidersHorizontal size={17} />
              Trip builder
            </button>
            <button className="primary" disabled={!intent.trim()}>
              <Sparkles size={17} />
              Plan trip
              <ArrowRight size={17} />
            </button>
          </div>
        </form>
        {error && (
          <div role="alert" className="error">
            {error} <a href="?demo=1">Open saved trip</a>
          </div>
        )}
        <div className="try">
          Try a trip <span />
        </div>
        <div className="examples">
          {examples.map((e, i) => (
            <button key={i} onClick={() => go(e.intent)}>
              <span>
                {e.icons.map((Icon, j) => (
                  <Icon size={18} key={j} />
                ))}
                <ArrowUpRight size={16} />
              </span>
              <b>{e.title}</b>
              <small>{e.detail}</small>
            </button>
          ))}
        </div>
        <a className="replay" href="?demo=1">
          <span>▶</span> Play saved demo <small>· No model needed</small>
        </a>
      </div>
    </main>
  );
}
