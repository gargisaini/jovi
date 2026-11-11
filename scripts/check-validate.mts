import { validateItinerary, type PlaceRecord } from "../src/lib/validate";
let pass = 0, fail = 0;
const ck = (n: string, c: boolean, d = "") =>
  c ? (pass++, console.log(`  ok   ${n}`)) : (fail++, console.log(`  FAIL ${n} ${d}`));

const place = (id: string, cost: number): PlaceRecord => ({
  id, name: id, latitude: null, longitude: null, cost_min: cost, cost_max: cost,
  estimated_duration_minutes: 60, verification_status: "unverified",
});
const places = [place("raft", 1500), place("paramotor", 4500)];
const stop = (id: string, start: string, end: string, optional = false, serves: string[] = []) =>
  ({ place_id: id, place_name: id, start_time: start, end_time: end, why: "x", optional, serves_members: serves });
const run = (budget: number, optional: boolean) =>
  validateItinerary(
    { days: [{ day: 1, theme: "t", stops: [stop("raft", "09:00", "11:00"), stop("paramotor", "12:00", "13:00", optional, ["kabir"])] }], tradeoffs: [] } as never,
    places,
    { budget_total: budget, group_size: 4, preferences: [] },
  ).validation;

console.log("\nbudget: optional stops cost only the members they serve (ris-06 regression)");
const msg = (v: ReturnType<typeof run>) => v.issues.find((i) => i.code === "over_budget")?.message ?? "";
ck("required for all 4: 6000 x 4 = 24000 is over 8000", /24000/.test(msg(run(8000, false))), msg(run(8000, false)));
ck("optional for Kabir: 1500 x 4 + 4500 = 10500, still over 8000", /10500/.test(msg(run(8000, true))), msg(run(8000, true)));
ck("and that plan fits a budget of 11000", !run(11000, true).issues.some((i) => i.code === "over_budget"));
ck("the same plan with paramotoring required does not", run(11000, false).issues.some((i) => i.code === "over_budget"));

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
