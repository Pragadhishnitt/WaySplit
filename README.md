# WaySplit

Change one leg and see the whole group trip update. Pick a bus, check where the car gets left behind, and see which visits and deadlines still work.

[Live website](https://waysplit-one.vercel.app/) · [Interactive demo](https://waysplit-one.vercel.app/?demo=1) · [Demo video](demo/Waysplit.mp4)

[Phone and desktop screenshots](docs/screenshots/) · [Design study and review](docs/design.md)

## Run locally

Install dependencies with `npm ci`. For a recording, run `npm run build` and `npm start`. Open [the saved demo](http://localhost:3000/?demo=1) with the local server running. For development use `npm run dev`.

Live composition uses server-side `LLM_MODEL` and either `LLM_API_KEY` or `THESYS_API_KEY`. The default endpoint is the Thesys gateway. Set `LLM_BASE_URL` to use another compatible endpoint. Autofix uses `THESYS_API_KEY`. Traffic uses `TOMTOM_API_KEY` (or `TOMTOM_KEY`) when configured. `DATA_MODE` accepts `auto`, `recorded` and `stock`. Production uses `auto`. Keep credentials out of the client.

To try **Refresh live**, open the live website and create a short trip departing today around the current time in India. The interactive demo uses a saved trip and skips live traffic.

## How OpenUI does the real work

- **Library.** [src/library.tsx](src/library.tsx) defines 14 components and five browser functions. The CLI serializes their ordered Zod definitions into [the spec](src/generated/spec.json). The server builds the prompt from that contract, two examples, tool definitions and edit rules.
- **Program.** The model streams OpenUI Lang through [the compose route](src/app/api/compose/route.ts). The [shell](src/app/Cockpit.tsx) feeds it to OpenUI’s Renderer. Open **View program** during composition or use X-ray in the tools menu. The coast trip has a day-by-day LegChain. A one-leg drive can omit it and render LegOptions directly. A tour can add Itinerary and DayCard.
- **Tools.** The program declares the trip once. `Query("plan_trip", …)` gets the route choices, stops, costs and timetable data. `Query("live_legs", …)` gets a separate traffic and delay overlay every 60 seconds or on demand. A failed live query leaves typical road times and saved schedules usable. The saved date on a leg identifies the plan snapshot, not the age of each underlying source. Check the sources menu for pricing assumptions.
- **In the browser.** A tap updates bindings such as `$picks`, `$halts` and `$shift`. [calc.ts](src/calc.ts) runs `@Timeline`, `@ActiveLeg`, `@Totals`, `@StopFit` and `@MapsUrl`. The same program redraws the affected legs, map, estimates and flags. No follow-up model or plan request is needed to change modes or levers. Reopening a successful preset in the same mounted session on the same India date reuses its program and reloads the data.
- **Edits.** Add a constraint explicitly requests another model turn. The client merges changed statements with `mergeStatements`, validates the result and previews the diff before applying it. Invalid output can trigger one additional repair request. The counter includes composition and repair attempts. Sharing encodes the program, intent and choices in the URL fragment, so share only with the intended group.

## A one-minute walkthrough

1. Open `/?demo=1` and tap **View program**. This replays [the golden program](src/golden.ts) against [a local plan snapshot](src/generated/coast.json). It is labelled saved and starts at zero model calls. No external service is needed for the replay. Maps links and online tools such as source lookup still need connectivity.
2. Pick **Bus** on day one. The line changes to a dashed route. Open day two and see why the car is blocked. The group must find another ride.
3. Tap **Adjust** and move the start eight hours later. Check the visit warning and final deadline. The Shore Temple hours are unverified.
4. Tap **Add a constraint** and try the saved restroom patch. Look for the switch and the retained bus selection.
5. With connectivity, choose **New trip** and **Chennai by 11** to see the smaller model-composed screen.

Regenerate the offline snapshot with `npx tsx scripts/save-demo.ts` after updating the golden trip or saved inputs. The map uses a local cartographic rendering of [OpenFreeMap](https://openfreemap.org/) vector tiles, © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), with OSRM road geometry. Bus and train lines connect endpoints schematically. Other regions and the optional street map use MapLibre. [India_GTFS](https://github.com/reclaimchennai/India_GTFS) timetables are unofficial. Missing services indicate coverage gaps. Approximate timings can be interpolated. Prices are estimates and seats and cab availability are unknown.

## Checks

```sh
npm run generate
npx tsc --noEmit
npx tsx scripts/check-golden.tsx
TOUR=1 npx tsx scripts/check-golden.tsx
npm run build
```
