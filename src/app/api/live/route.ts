import { buildPlan, PlanError, validTrip } from "../../../server/data";
import { liveFor, NONE, recordedFor } from "../../../server/live";

export async function POST(req: Request) {
  try {
    const trip = validTrip(await req.json().catch(() => null));
    const plan = await buildPlan(trip, { stops: false });
    const mode = process.env.DATA_MODE ?? "auto";
    if (mode === "stock") return Response.json(NONE);
    if (mode === "recorded") return Response.json(recordedFor(trip, plan));
    return Response.json(await liveFor(trip, plan));
  } catch (e) {
    if (e instanceof PlanError) return new Response(e.message, { status: e.status });
    return new Response("Live data unavailable.", { status: 502 });
  }
}
