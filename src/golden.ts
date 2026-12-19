export const GOLDEN = `root = Cockpit("Vellore to Puducherry", "3 days · 4 friends · 1 strict veg · dodge Porur", [summary, map, chain, options, matrix, levers, bar])
$leg = ""
$picks = {}
$halts = {}
$shift = 0
$detour = 15
$halt = 30
$dodge = true
$strict = true
people = [{name: "Arun", diet: "any"}, {name: "Priya", diet: "strict-veg"}, {name: "Kiran", diet: "any"}, {name: "Sam", diet: "any"}]
trip = {startDate: "2027-01-09", ownCar: true, avoid: ["porur"], legs: [{from: "Vellore", to: "Chennai", day: 1, earliest: "08:00"}, {from: "Chennai", to: "Mamallapuram", day: 2, earliest: "09:00"}, {from: "Mamallapuram", to: "Puducherry", day: 3, earliest: "09:00", arriveBy: "14:00"}]}
plan = Query("plan_trip", trip, {startDate: "", ownCar: false, avoid: [], legs: []})
live = Query("live_legs", trip, {mode: "none", asOf: "", nowAbs: -99999, road: {}, delays: {}}, 60)
legs = @Timeline(plan, live, people, $picks, $halts, $halt, $shift, $dodge)
active = @ActiveLeg(legs, $leg)
summary = TripSummary(@Totals(legs, live))
map = TripMap(plan, legs, $leg, active)
chain = LegChain(legs, $leg, active)
options = LegOptions(legs, $picks, active)
matrix = StopMatrix(@StopFit(plan, legs, active, people, $detour, $strict), $halts, active)
levers = LeverPanel([shiftLever, detourLever, haltLever, dodgeToggle, strictToggle])
shiftLever = Lever("Start earlier / later", $shift, -120, 600, 30, " min")
detourLever = Lever("Max detour", $detour, 0, 30, 5, " min")
haltLever = Lever("Meal halt", $halt, 15, 60, 5, " min")
dodgeToggle = Toggle("Dodge Porur", $dodge)
strictToggle = Toggle("Strict veg veto", $strict)
bar = ActionBar([go, refresh, more])
go = TapButton("Open this leg in Maps", @OpenUrl(@MapsUrl(plan, legs, active, $halts)), "primary")
refresh = TapButton("Refresh live", @Run(live), "secondary")
more = TapButton("Add a constraint", @ToAssistant("Add a constraint", {picks: $picks, halts: $halts, shift: $shift, detour: $detour, halt: $halt, dodge: $dodge, strict: $strict}), "secondary")
`;

/** A tour: the model picked the stops, days and sights; @Timeline still computes every time and cost. */
export const TOUR_GOLDEN = `root = Cockpit("Palaces to the Nilgiris", "4 days · 3 friends · own car · heritage and hills", [summary, days, map, chain, options, matrix, levers, bar])
$leg = ""
$picks = {}
$halts = {}
$shift = 0
$detour = 15
$halt = 30
$dodge = false
$strict = false
people = [{name: "Friend 1", diet: "any"}, {name: "Friend 2", diet: "veg"}, {name: "Friend 3", diet: "any"}]
trip = {startDate: "2027-01-09", ownCar: true, avoid: [], legs: [{from: "Bengaluru", to: "Mysuru", day: 1, earliest: "07:00", visit: {name: "Mysore Palace", needMin: 120}}, {from: "Mysuru", to: "Ooty", day: 2, earliest: "08:00", visit: {name: "Government Botanical Garden", needMin: 90}}, {from: "Ooty", to: "Coimbatore", day: 4, earliest: "10:00", visit: {name: "Marudhamalai Temple", needMin: 60}}]}
plan = Query("plan_trip", trip, {startDate: "", ownCar: false, avoid: [], legs: []})
live = Query("live_legs", trip, {mode: "none", asOf: "", nowAbs: -99999, road: {}, delays: {}}, 60)
legs = @Timeline(plan, live, people, $picks, $halts, $halt, $shift, $dodge)
active = @ActiveLeg(legs, $leg)
summary = TripSummary(@Totals(legs, live))
days = Itinerary([day1, day2, day3, day4])
day1 = DayCard(1, "Mysuru", "City of palaces", ["Mysore Palace, best seen lit up in the evening", "Devaraja Market for flowers and sandalwood"], legs, "🏰")
day2 = DayCard(2, "Ooty", "Up the hairpin bends", ["Drive through Bandipur forest at gentle speed", "Botanical Garden and the lake by evening"], legs, "🌲")
day3 = DayCard(3, "Ooty", "A slow hill day", ["Nilgiri Mountain Railway toy train to Coonoor", "Tea estate walk and a tea factory visit"], legs, "🚂")
day4 = DayCard(4, "Coimbatore", "Down to the plains", ["Marudhamalai hill temple", "South Indian thali before heading home"], legs, "🛕")
map = TripMap(plan, legs, $leg, active)
chain = LegChain(legs, $leg, active)
options = LegOptions(legs, $picks, active)
matrix = StopMatrix(@StopFit(plan, legs, active, people, $detour, $strict), $halts, active)
levers = LeverPanel([shiftLever, detourLever, haltLever])
shiftLever = Lever("Start earlier / later", $shift, -120, 600, 30, " min")
detourLever = Lever("Max detour", $detour, 0, 30, 5, " min")
haltLever = Lever("Meal halt", $halt, 15, 60, 5, " min")
bar = ActionBar([go, refresh, more])
go = TapButton("Open this leg in Maps", @OpenUrl(@MapsUrl(plan, legs, active, $halts)), "primary")
refresh = TapButton("Refresh live", @Run(live), "secondary")
more = TapButton("Add a constraint", @ToAssistant("Add a constraint", {picks: $picks, halts: $halts, shift: $shift, detour: $detour, halt: $halt, dodge: $dodge, strict: $strict}), "secondary")
`;
