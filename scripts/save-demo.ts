import { writeFileSync } from "node:fs";
import { buildPlan } from "../src/server/data";
import { GOLDEN } from "../src/golden";

// Freeze the same plan the plan_trip tool would return for the golden program.
const input = JSON.parse(GOLDEN.match(/^trip = (.*)$/m)![1].replace(/(\w+): /g, '"$1": '));
buildPlan(input).then((plan) =>
  writeFileSync(
    "src/generated/coast.json",
    JSON.stringify({ saved: new Date().toISOString().slice(0, 10), plan }),
  ),
);
