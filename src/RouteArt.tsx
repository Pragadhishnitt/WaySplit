import { memo, useEffect, useState, useRef } from "react";
import { CarFront, BusFront, TrainFront, CarTaxiFront, Navigation2 } from "lucide-react";
import type { Mode, Plan } from "./types";
import type { Row } from "./calc";
import coast from "./generated/coast.json";

export const savedPlan = coast.plan as unknown as Plan;
export const savedDate = coast.saved;
export const icons = { car: CarFront, cab: CarTaxiFront, bus: BusFront, train: TrainFront };
export function ModeIcon({ mode }: { mode: string }) {
  const Icon = icons[mode as Mode] || Navigation2;
  return <Icon size={20} aria-hidden />;
}
// Web Mercator pixels relative to the local OpenFreeMap crop at zoom 9.
function project([lon, lat]: number[]) {
  return [
    (((lon + 180) / 360) * 512 - 366) * 512,
    ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) * 256 - 235) * 512,
  ];
}
export function onCoast(plan: Plan) {
  return (
    plan?.legs?.length &&
    plan.legs.every(
      (l) =>
        l.options.some((o) => o.line?.length) &&
        l.options.every((o) => o.line?.every(([x, y]) => x > 78.5 && x < 80.8 && y > 11.5 && y < 13.5)),
    )
  );
}
export const RouteArt = memo(function RouteArt({
  plan = savedPlan,
  legs,
  active,
  pick,
  zoom = 1,
}: {
  plan?: Plan;
  legs?: Row[];
  active?: string;
  pick?: (id: string) => void;
  zoom?: number;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [[w, h], resize] = useState([760, 800]);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => {
      const { width, height } = e.contentRect;
      if (width && height) resize([width, height]);
    });
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const paths = plan.legs.flatMap((l) => {
    const row = legs?.find((r) => r.id === l.id);
    const o = l.options.find((o) => o.id === (row?.picked ?? "car-maduravoyal")) ?? l.options[0];
    return o?.line?.length ? [{ ...l, mode: o.mode, pts: o.line.map(project), gap: row?.gap }] : [];
  });
  if (!paths.length) return null;
  const pts = paths.flatMap((l) => l.pts),
    xs = pts.map((p) => p[0]),
    ys = pts.map((p) => p[1]);
  const left = Math.min(...xs),
    top = Math.min(...ys),
    dx = Math.max(...xs) - left,
    dy = Math.max(...ys) - top;
  const small = h < 370 || w < 460;
  const scale =
    Math.max(
      0.06,
      Math.min((w - (small ? 130 : 220)) / Math.max(1, dx), (h - (small ? 80 : 265)) / Math.max(1, dy)),
    ) * zoom;
  const ox = (w - dx * scale) / 2 - left * scale - (small ? 10 : 24),
    oy = (h - dy * scale) / 2 - top * scale - (pick && !small ? 28 : 0);
  const xy = ([x, y]: number[]) => [+(ox + x * scale).toFixed(1), +(oy + y * scale).toFixed(1)];
  const pins = [
    { name: paths[0].from, p: paths[0].pts[0], id: paths[0].id },
    ...paths.map((l) => ({ name: l.to, p: l.pts.at(-1)!, id: l.id })),
  ];
  return (
    <div
      ref={box}
      className="atlas"
      role="group"
      aria-label={pick ? "Select a place on your route" : "Coast route preview"}
    >
      <div
        className="terrain"
        style={{
          backgroundSize: 3584 * scale + "px " + 3072 * scale + "px",
          backgroundPosition: ox + "px " + oy + "px",
        }}
      />
      <svg width="100%" height="100%" aria-hidden>
        {paths.map(
          (l) =>
            !l.gap && (
              <polyline
                key={l.id}
                data-mode={l.mode}
                className={active && active !== l.id ? "dim" : ""}
                points={l.pts.map((p) => xy(p).join(",")).join(" ")}
                strokeDasharray={["train", "bus"].includes(l.mode) ? "8 8" : undefined}
              />
            ),
        )}
      </svg>
      {pins.map(({ name, p, id }, i) => {
        const [x, y] = xy(p);
        const Tag = pick ? "button" : "span";
        return (
          <Tag
            className={"pin pin" + i + (active === id ? " lit" : "")}
            key={i}
            style={{ left: x, top: y }}
            onClick={pick ? () => pick(id) : undefined}
          >
            <i />
            <b>{name}</b>
          </Tag>
        );
      })}
      {paths.map((l) => {
        if (
          l.gap ||
          (small && active && l.id !== active) ||
          (active && l.id !== active) ||
          (!active && l !== paths[0])
        )
          return null;
        const [x, y] = xy(
          l.pts.length === 2
            ? l.pts[0].map((a, i) => (a + l.pts[1][i]) / 2)
            : l.pts[Math.floor(l.pts.length * 0.5)],
        );
        return (
          <span key={l.id} data-mode={l.mode} className="vehicle" style={{ left: x, top: y }}>
            <ModeIcon mode={l.mode} />
          </span>
        );
      })}
      <small className="credit">© OpenStreetMap contributors · OpenFreeMap</small>
    </div>
  );
});
