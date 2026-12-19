import { generateSystemPrompt, type LibrarySpec } from "@openuidev/lang-core";
import OpenAI from "openai";
import spec from "../../../generated/spec.json";
import { GOLDEN } from "../../../golden";

const system = generateSystemPrompt({
  library: spec as unknown as LibrarySpec,
  promptOptions: {
    editMode: true,
    preamble: "You compose one tap-only group trip cockpit in openui-lang. Output only openui-lang.",
    tools: [{ name: "plan_trip", description: "Travel options and food stops for each leg of a trip",
      inputSchema: { type: "object", properties: { startDate: { type: "string" }, ownCar: { type: "boolean" },
        avoid: { type: "array", items: { type: "string" } },
        legs: { type: "array", items: { type: "object", properties: { from: { type: "string" }, to: { type: "string" },
          day: { type: "number" }, earliest: { type: "string" }, arriveBy: { type: "string" } }, required: ["from", "to", "day", "earliest"] } } },
        required: ["startDate", "ownCar", "legs"] },
      outputSchema: { type: "object", properties: { startDate: {}, ownCar: {}, avoid: {}, legs: { type: "array" } } } },
    { name: "live_legs", description: "Traffic-aware times and bus delays for short legs on the travel day. Same arguments as plan_trip",
      inputSchema: { type: "object", properties: { startDate: { type: "string" }, ownCar: { type: "boolean" }, legs: { type: "array" } } },
      outputSchema: { type: "object", properties: { mode: {}, asOf: {}, nowAbs: {}, road: {}, delays: {} } } }],
    toolExamples: [GOLDEN],
    additionalRules: [
      "Never type a computed number (time, delay, cost) into any string. Use the @ functions.",
      "Query args are literals taken from the user's words. Never put a $variable in them. avoid holds lowercase area names.",
      "One leg per journey between two places, in order. Supported places: Vellore, Chennai, Mamallapuram, Puducherry.",
      "ownCar is true only if the user says they have a car or are driving.",
      "For a one-leg trip omit LegChain.",
      "Declare trip = {...} once and pass it to both Query calls, as in the example. Never remove the live Query.",
      "Add only levers this group needs. A restroom need adds $loo = true, a Toggle, and passes $loo as the last @StopFit argument.",
      "Declare people as [{name, diet}] with diet strict-veg, veg or any.",
      "The example shows the wiring. Choose title, legs, people, sections and levers from the user's request.",
      "Use the names the user gives. If they give none, name people by role and number, like Friend 1 or Colleague 2. Never reuse the example's names.",
    ],
  },
});

export async function POST(req: Request) {
  const { intent, program, change } = await req.json();
  if (typeof intent !== "string" || intent.length > 800) return new Response("bad intent", { status: 400 });
  const client = new OpenAI({ apiKey: process.env.LLM_API_KEY ?? process.env.THESYS_API_KEY,
    baseURL: process.env.LLM_BASE_URL ?? "https://api.thesys.dev/v1" });
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  // Spell out the coming week so a weekday name maps to one date, not a guess.
  const week = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + i);
    return `${d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })} ${d.toISOString().slice(0, 10)}${i === 0 ? " (today)" : ""}`;
  }).join(", ");
  const dated = `${system}\n\nToday is ${today}. The next 7 days: ${week}. A weekday name means the first matching date in that list, today included. startDate is YYYY-MM-DD and is the date of day 1; if the user gives no date use the first Saturday in the list.`;
  const messages: OpenAI.ChatCompletionMessageParam[] = [
    { role: "system", content: dated }, { role: "user", content: intent }];
  if (program && change) messages.push({ role: "assistant", content: program },
    { role: "user", content: `${change}\nReturn only the changed or new statements.` });
  const stream = await client.chat.completions.create(
    { model: process.env.LLM_MODEL!, messages, stream: true }, { signal: req.signal });
  const enc = new TextEncoder();
  return new Response(new ReadableStream({
    async start(out) {
      try {
        for await (const chunk of stream) out.enqueue(enc.encode(chunk.choices[0]?.delta?.content ?? ""));
        out.close();
      } catch (e) { out.error(e); }
    },
  }), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
