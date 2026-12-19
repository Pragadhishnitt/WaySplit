import fs from "node:fs";
import { timeline, totals } from "../src/calc";
const plan = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const people = [{ name: "Arun", diet: "any" }, { name: "Priya", diet: "strict-veg" }, { name: "Kiran", diet: "any" }, { name: "Sam", diet: "any" }] as const;
const show = (title: string, picks: Record<string, string>, shift = 0) => {
  const rows = timeline(plan, null, people as any, picks, {}, 30, shift, true);
  console.log(`\n== ${title}`);
  for (const r of rows) console.log(` ${r.id} day${r.day} ${r.from}>${r.to}: ${r.mode || "GAP"} ${r.departText}-${r.arriveText} (day ${r.arriveDay}) ${r.basis}`
    + `${r.slipped ? " SLIPPED" : ""}${r.lateBy ? ` LATE ${r.lateBy}m` : ""}${r.visitNote ? ` | ${r.visitNote}` : ""}`
    + ` | car: ${r.options.filter((o) => o.mode === "car").map((o) => `${o.id}${o.blocked ? `[${o.why}]` : ""}`).join(" ")}`);
  const t = totals(rows); console.log(" totals:", JSON.stringify(t));
};
show("default", {});
show("bus on leg 1", { l1: "bus" });
show("start 8 h later", {}, 480);
