export type Mode = "car" | "cab" | "bus" | "train";
export type Service = { dep: number; dur: number; from: string; to: string; ref: string; feed: string; trip: string;
  dow: string /* Mon..Sun as 0/1 */; start: string; end: string /* YYYYMMDD */; approx: boolean };
export type Option = { id: string; mode: Mode; label: string; hits: string[]; line?: [number, number][];
  hwyMin?: number; cityMin?: number; km?: number; vehicleCost?: number; seats?: number; // car, cab
  fare?: number | null; services?: Service[];                                          // bus, train
  costNote?: string };                                                                 // where the cost comes from
export type Stop = { id: string; name: string; lat: number; lon: number; veg: "only" | "yes" | "no" | "unknown";
  toilets: boolean; source: "osm" | "curated"; on: Record<string, { atKm: number; detourMin: number }> };
export type Leg = { id: string; from: string; to: string; day: number; earliest: number; arriveBy: number | null;
  visit: { name: string; needMin: number; closeMin: number } | null; options: Option[]; stops: Stop[];
  stopsNote?: string /* why stops is empty, when it is */ };
export type Plan = { startDate: string /* YYYY-MM-DD */; ownCar: boolean; avoid: string[]; legs: Leg[] };
export type Person = { name: string; diet: "strict-veg" | "veg" | "any" };
/** Small, fast-changing data. Refreshed by its own Query; never part of the plan. */
export type Overlay = { mode: "live" | "recorded" | "none"; asOf: string; nowAbs: number; // minutes since startDate 00:00
  road: Record<string, number>;                                  // "legId/optionId" -> traffic-aware minutes
  trafficDelay?: Record<string, number>;                         // "legId/optionId" -> extra minutes due to traffic
  delays: Record<string, { trip: string; delayMin: number }[]> }; // "legId/optionId" -> delay of today's run
