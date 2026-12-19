import { suggest } from "../../../server/geo";

/** Town search for the place picker (Nominatim, cached, India only). */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
  if (q.length < 3 || q.length > 60) return Response.json([]);
  const r = await suggest(q).catch(() => []);
  return Response.json(r.map((p) => ({ name: p.name, display: p.display, lat: p.lat, lon: p.lon })));
}
