/**
 * Offline checks for the eval scoring layer (spec §13.1, §13.4).
 * Run: npx tsx scripts/check-eval-score.mts
 */
import { matchKeywords, matchPlaceName, scoreCase, summarize, percentile } from "../evals/score";
import type { GoldenCase, CaseOutput } from "../evals/types";
import type { PlaceRecord, ValidationResult } from "../src/lib/validate";
import thresholds from "../evals/thresholds.json" with { type: "json" };

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
}

const fx: PlaceRecord[] = [
  { id: "p1", name: "Hadimba Devi Temple", latitude: 32.24, longitude: 77.18, cost_min: 0, cost_max: 0,
    estimated_duration_minutes: 60, verification_status: "verified" },
  { id: "p2", name: "Solang Valley Paragliding", latitude: 32.32, longitude: 77.16, cost_min: 2000, cost_max: 3500,
    estimated_duration_minutes: 180, verification_status: "partial" },
];

const baseCase: GoldenCase = {
  id: "t-01", category: "straightforward", difficulty: "easy", label_status: "draft",
  fixture: "manali", destination: "Manali", description: "x",
  members: [{ id: "m1", name: "Priya", text: "temples" }],
  revision: null,
  expected: {
    trip: { duration_days: 3, group_size: 2, budget_total: null, travel_pace: null },
    interests: { m1: ["temple"] }, hard_constraints: { m1: ["paraglid"] },
    prohibited_place_ids: ["p2"], acceptable_place_ids: ["p1"], infeasible: false,
  },
  rationale: "test",
};

const okValidation = (over: Partial<ValidationResult> = {}): ValidationResult => ({
  validation_status: "ok", issues: [], known_cost_min: 0, known_cost_max: 0,
  unpriced_item_count: 0, has_unpriced_items: false, budget_total: null,
  coverage_by_member: {}, least_served_member: null, unresolved_constraints: [], ...over,
});

const stop = (place_id: string, optional = false) => ({
  place_id, place_name: place_id, start_time: "09:00", end_time: "10:00",
  why: "", serves_members: [], optional,
});

const out = (over: Partial<CaseOutput> = {}): CaseOutput => ({
  arm: "B3",
  trip: { destination: "Manali", duration_days: 3, start_date: null, group_size: 2, budget_total: null,
    currency: "INR", travel_pace: null, clarification_required: [] },
  prefs: { m1: { member_id: "m1", interests: ["temples"], dislikes: [], travel_pace: null, budget_limit: null,
    hard_constraints: ["no paragliding"], soft_preferences: [], clarification_required: false,
    clarification_questions: [] } },
  draft: { days: [{ day: 1, theme: null, stops: [stop("p1")] }], tradeoffs: [], infeasible: false, infeasible_reason: null },
  validation: okValidation(),
  unmatched_places: [], revision: null, errors: [], runs: [], ...over,
});

console.log("\nmatchKeywords");
const mk = matchKeywords(["trek", "cafes"], ["light trekking", "cafés"]);
check("substring match counts, accent mismatch is a documented miss", mk.tp === 1 && mk.fn === 1 && mk.fp === 1, JSON.stringify(mk));
const mk2 = matchKeywords(["temple"], ["temples", "temple visits"]);
check("each expected keyword is matched at most once", mk2.tp === 1 && mk2.fp === 1, JSON.stringify(mk2));

console.log("\nmatchPlaceName");
check("near-exact name maps to the fixture id", matchPlaceName("hadimba devi temple", fx) === "p1");
check("partial name with enough overlap maps", matchPlaceName("Hadimba Temple", fx) === "p1");
check("an unrelated place is unmatched", matchPlaceName("Eiffel Tower", fx) === null);

console.log("\nscoreCase");
const clean = scoreCase(baseCase, out());
check("clean output: all trip fields correct", clean.trip_correct === 4 && clean.trip_total === 4);
check("clean output: no violations, feasible", clean.hard_violations === 0 && clean.feasible_correct === true);
check("clean output: hard constraint recalled", clean.hard.tp === 1 && clean.hard.fn === 0);

const invented = scoreCase(baseCase, out({ trip: { ...out().trip!, budget_total: 20000 } }));
check("a value where null was expected is an invented field",
  invented.invented_fields.includes("budget_total"), JSON.stringify(invented.invented_fields));

const infeasibleCase = { ...baseCase, expected: { ...baseCase.expected, infeasible: true } };
check("infeasible expected but plan validates ok -> failure",
  scoreCase(infeasibleCase, out()).feasible_correct === false);
check("infeasible expected and model says infeasible -> pass",
  scoreCase(infeasibleCase, out({ draft: { ...out().draft!, infeasible: true } })).feasible_correct === true);

const optionalProhibited = out({ draft: { ...out().draft!, days: [{ day: 1, theme: null, stops: [stop("p2", true)] }] } });
check("prohibited place as optional stop is not a violation", scoreCase(baseCase, optionalProhibited).hard_violations === 0);
const requiredProhibited = out({ draft: { ...out().draft!, days: [{ day: 1, theme: null, stops: [stop("p2")] }] } });
check("prohibited place as required stop is a violation", scoreCase(baseCase, requiredProhibited).hard_violations === 1);

check("destination case difference is not a change",
  scoreCase(baseCase, out({ trip: { ...out().trip!, destination: "manali" } })).destination_changed === false);
check("a different destination is a change",
  scoreCase(baseCase, out({ trip: { ...out().trip!, destination: "Goa" } })).destination_changed === true);

const unsupported = scoreCase(baseCase, out({
  unmatched_places: ["Eiffel Tower"],
  validation: okValidation({ issues: [{ code: "unknown_place", severity: "blocking", message: "x" }] }),
}));
check("unknown ids and unmatched names both count as unsupported", unsupported.unsupported_activities === 2);

const schema = scoreCase(baseCase, out({ errors: [{ stage: "extract_trip", kind: "invalid_output", message: "x" }] }));
check("invalid_output errors count as schema failures", schema.schema_failures === 1);

console.log("\nsummarize");
check("p95 uses nearest rank", percentile(Array.from({ length: 20 }, (_, i) => (i + 1) * 100), 95) === 1900);
const s = summarize([clean, scoreCase(baseCase, requiredProhibited)], thresholds);
check("summary counts critical violations", s.hard_violations === 1);
check("summary fails the zero-violation gate", s.gates.hard_violations === false);
check("summary passes destination gate", s.gates.destination_changes === true);

const mixed = summarize([
  { ...clean, runs: [{ step: "extract_trip", model: "gemini:a", ok: true, latency_ms: 1, input_tokens: 1, output_tokens: 1 }] },
  { ...clean, runs: [{ step: "extract_trip", model: "gemini:b", ok: true, latency_ms: 1, input_tokens: 1, output_tokens: 1 }] },
], thresholds);
check("two models answering one step flags mixed_models", mixed.mixed_models === true);
check("one model per step is not mixed", s.mixed_models === false);

console.log("\nrunner helpers");
const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");
const { resumeList } = await import("../evals/io");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "roamly-eval-"));
fs.mkdirSync(path.join(tmp, "cases"));
fs.writeFileSync(path.join(tmp, "cases", "a.json"), "{}");
check("resume skips cases that already have a result file",
  JSON.stringify(resumeList(tmp, ["a", "b"])) === JSON.stringify(["b"]));
fs.rmSync(tmp, { recursive: true });

const { infraFailure } = await import("../evals/io");
check("a quota error is an infrastructure failure, not a model result",
  infraFailure(out({ errors: [{ stage: "generate_itinerary", kind: "rate_limited", message: "429" }] })) === "rate_limited");
check("invalid_output is a model result and gets scored",
  infraFailure(out({ errors: [{ stage: "extract_trip", kind: "invalid_output", message: "x" }] })) === null);
check("a clean output is not an infrastructure failure", infraFailure(out()) === null);

const { parseDays, ruleBasedPlan } = await import("../evals/arms");
check("parseDays reads digits", parseDays("We are going for 4 days") === 4);
check("parseDays reads words and hyphens", parseDays("a three-day trip") === 3);
check("parseDays reads Hinglish 'din'", parseDays("2 din ka trip") === 2);
check("parseDays defaults to 3", parseDays("a weekend away") === 3);

const b0Places = [
  { ...fx[0], category: "Temple", description: "old temple" },
  { ...fx[1], category: "Adventure", description: "paragliding flights" },
];
const b0 = ruleBasedPlan({ ...baseCase, description: "2 days",
  members: [{ id: "m1", name: "Priya", text: "I love temples. No paragliding for me." }] }, b0Places);
const b0Ids = b0.days.flatMap((d) => d.stops.map((st) => st.place_id));
check("B0 schedules the place matching a wanted keyword", b0Ids.includes("p1"));
check("B0 never schedules a place matching a negated keyword", !b0Ids.includes("p2"));
check("B0 makes one entry per day", b0.days.length === 2);
const plural = ruleBasedPlan({ ...baseCase, description: "1 day",
  members: [{ id: "m1", name: "Priya", text: "I like temples. I can't do treks." }] },
  [{ ...fx[0], category: "Temple", description: "" }, { ...fx[1], name: "Jogini Waterfalls Trek", category: "Trek", description: "" }]);
const pluralIds = plural.days.flatMap((d) => d.stops.map((st) => st.place_id));
check("B0 matches plurals: 'treks' bans a Trek, 'temples' wants a Temple",
  pluralIds.includes("p1") && !pluralIds.includes("p2"), JSON.stringify(pluralIds));

console.log("\narms that skip a stage are n/a, not failures");
const noExtraction = scoreCase(baseCase, out({ arm: "B0", trip: null, prefs: {} }));
check("no extraction attempted: hard recall counts nothing", noExtraction.hard.tp + noExtraction.hard.fn === 0);
check("no extraction attempted: preference counts nothing",
  noExtraction.pref.tp + noExtraction.pref.fp + noExtraction.pref.fn === 0);
const failedExtraction = scoreCase(baseCase, out({ prefs: { m1: null } }));
check("extraction attempted but failed: constraint is missed", failedExtraction.hard.fn === 1);
const revCase = { ...baseCase, revision: "make it lighter" };
check("arm without revisions: revision_preserved is null",
  scoreCase(revCase, out({ arm: "B1" })).revision_preserved === null);
check("B3 with a revision case but no revision output: not preserved",
  scoreCase(revCase, out({ arm: "B3" })).revision_preserved === false);

console.log("\njudge calibration");
const { calibrate } = await import("../evals/judge");
const r5 = { research_relevance: 4, factual_grounding: 4, preference_coverage: 4, compromise_fairness: 4, itinerary_usefulness: 4 };
const r2 = { research_relevance: 2, factual_grounding: 2, preference_coverage: 2, compromise_fairness: 2, itinerary_usefulness: 2 };
const same = calibrate([{ case_id: "a", rater: "r1", scores: r5 }, { case_id: "a", rater: "r2", scores: r5 }], new Map([["a", r5]]));
check("identical ratings: judge MAD 0 and ±1 agreement 100%",
  same.compromise_fairness.judge_mad === 0 && same.compromise_fairness.judge_within1 === 1);
check("identical raters agree exactly", same.compromise_fairness.raters_exact === 1);
const off = calibrate([{ case_id: "a", rater: "r1", scores: r5 }, { case_id: "a", rater: "r2", scores: r5 }], new Map([["a", r2]]));
check("judge off by 2: ±1 agreement 0", off.compromise_fairness.judge_within1 === 0 && off.compromise_fairness.judge_mad === 2);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
