/** Records one real live capture into data/live-sample.json for DATA_MODE=recorded. */
import fs from "node:fs";
import { buildPlan } from "../src/server/data";
import { liveFor, nowAbsFor, type Sample } from "../src/server/live";

const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const pairs: [string, string][] = [["Chennai", "Mamallapuram"]];
const out: Sample = { capturedAt: new Date().toISOString(), minuteOfDay: ((nowAbsFor(today) % 1440) + 1440) % 1440, pairs: {} };
(async () => {
  for (const [from, to] of pairs) {
    const trip = { startDate: today, ownCar: true, legs: [{ from, to, day: 1, earliest: new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) }] };
    const o = await liveFor(trip, await buildPlan(trip));
    const strip = <T,>(r: Record<string, T>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.split("/")[1], v]));
    out.pairs[`${from.toLowerCase()}>${to.toLowerCase()}`] = { road: strip(o.road), delays: strip(o.delays) };
    console.log(from, to, o.mode, o.asOf, JSON.stringify(o.road), Object.values(o.delays).flat().length, "delays");
  }
  fs.writeFileSync("data/live-sample.json", JSON.stringify(out, null, 1));
  console.log("wrote data/live-sample.json at", out.capturedAt);
})();
