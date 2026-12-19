import { buildPlan, PlanError, validTrip } from "../../../server/data";

export async function POST(req: Request) {
  try {
    const trip = validTrip(await req.json().catch(() => null));
    return Response.json(await buildPlan(trip));
  } catch (e) {
    if (e instanceof PlanError) return new Response(e.message, { status: e.status });
    return new Response("Could not build the plan.", { status: 500 });
  }
}
