import extras from "../../../../data/extras.json";
import { SOURCED } from "../../../server/data";
import { tomtomUsage } from "../../../server/live";

/** Every cost and hour the app uses, with where it came from. Read by the Sources drawer. */
export async function GET() {
  const e = extras as any, s = SOURCED;
  const rows: { item: string; value: string; basis: string; source?: string }[] = [];
  const pair = (p: string) => p.split(">").map((x) => x[0].toUpperCase() + x.slice(1)).join(" → ");
  rows.push({ item: "Petrol, Chennai", value: s.fuel?.petrolPerLitre != null ? `₹${s.fuel.petrolPerLitre}/l` : "unknown", basis: `as of ${s.fuel?.asOf ?? "?"}`, source: s.fuel?.source });
  rows.push({ item: "Car mileage", value: `${e.car.kmPerLitre} km/l`, basis: "assumption" });
  rows.push({ item: "Cab rate", value: `₹${e.cab.perKm}/km`, basis: "estimate; availability unknown" });
  for (const [p, t] of Object.entries<any>(s.tolls ?? {}))
    rows.push({ item: `Tolls ${pair(p)}`, value: t?.car != null ? `₹${t.car} car, one way` : "unknown",
      basis: (t?.plazas ?? []).map((x: any) => `${x.name}${x.fee != null ? ` ₹${x.fee}` : ""}`).join(", ") || "no sourced plaza fees", source: t?.plazas?.find((x: any) => x.source)?.source });
  for (const [p, f] of Object.entries<any>(s.fares ?? {}))
    for (const m of ["bus", "train"]) if (f?.[m]) rows.push({ item: `${m === "bus" ? "Bus" : "Train"} fare ${pair(p)}`,
      value: f[m].amount != null ? `₹${f[m].amount}` : "unknown", basis: f[m].basis ?? "", source: f[m].source });
  const sight = s.sights?.mamallapuram;
  rows.push({ item: "Shore Temple hours", value: sight?.closeMin != null ? "sourced" : "06:00–18:00 (unverified)", basis: sight?.closeMin != null ? "" : "no source had hours; check before going", source: sight?.source });
  rows.push({ item: "Timetables", value: "TNSTC, MTC, Indian Railways", basis: "unofficial GTFS, no seats or live running", source: "https://github.com/reclaimchennai/India_GTFS" });
  const u = tomtomUsage();
  rows.push({ item: "Live traffic", value: process.env.TOMTOM_KEY || process.env.TOMTOM_API_KEY ? `TomTom, ${u.calls}/${u.cap} calls today` : "off (no key)", basis: "short legs on the travel day only", source: "https://developer.tomtom.com" });
  return Response.json({ fetchedAt: s.fetchedAt, rows });
}
