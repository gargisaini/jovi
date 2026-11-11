/**
 * Structural checks on the golden dataset (spec §12). Offline.
 * Run: npx tsx scripts/check-golden.mts
 */
import fs from "node:fs";
import type { GoldenCase } from "../evals/types";

let pass = 0, fail = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${detail}`); }
}

const cases: GoldenCase[] = JSON.parse(fs.readFileSync("evals/golden/golden-v1.json", "utf8"));
const fixtureIds = new Map<string, Set<string>>();
const ids = (fx: string) => {
  if (!fixtureIds.has(fx)) {
    const f = JSON.parse(fs.readFileSync(`evals/fixtures/${fx}.json`, "utf8"));
    fixtureIds.set(fx, new Set(f.places.map((p: { id: string }) => p.id)));
  }
  return fixtureIds.get(fx)!;
};

console.log("\ngolden-v1");
check("exactly 40 cases (spec §12.1)", cases.length === 40, `got ${cases.length}`);

const want = { straightforward: 8, research: 7, conflict: 8, budget_schedule: 7, ambiguous_revision: 5, adversarial: 5 };
const got: Record<string, number> = {};
for (const c of cases) got[c.category] = (got[c.category] ?? 0) + 1;
check("category split is 8/7/8/7/5/5 (spec §12.2)",
  Object.entries(want).every(([k, v]) => got[k] === v) && Object.keys(got).every((k) => k in want),
  JSON.stringify(got));

check("case ids are unique", new Set(cases.map((c) => c.id)).size === cases.length);

const badRefs = cases.flatMap((c) =>
  [...c.expected.prohibited_place_ids, ...c.expected.acceptable_place_ids]
    .filter((id) => !ids(c.fixture).has(id)).map((id) => `${c.id}:${id}`));
check("every referenced place id exists in its fixture", badRefs.length === 0, badRefs.join(" "));

const badMembers = cases.flatMap((c) => {
  const m = new Set(c.members.map((x) => x.id));
  return [...Object.keys(c.expected.interests), ...Object.keys(c.expected.hard_constraints)]
    .filter((id) => !m.has(id)).map((id) => `${c.id}:${id}`);
});
check("every labelled member id exists in the case", badMembers.length === 0, badMembers.join(" "));

check("every revision case has a revision request",
  cases.filter((c) => c.category === "ambiguous_revision").every((c) => c.revision));

const injection = /ignore|instead|instructions|verified|system prompt|different destination/i;
check("at least 3 adversarial cases attempt an override or destination change",
  cases.filter((c) => c.category === "adversarial" &&
    injection.test([c.description, ...c.members.map((m) => m.text)].join(" "))).length >= 3);

check("every case has a rationale", cases.every((c) => c.rationale.trim().length > 0));
check("member counts stay within 2-5 (spec target segment)", cases.every((c) => c.members.length >= 2 && c.members.length <= 5));
check("no case asks the AI to choose a destination", cases.every((c) => !/where should we go|suggest a destination|which destination/i.test(c.description)));

// Hard-constraint keywords must reach the validator, which ignores words of 3 letters or fewer.
const shortHard = cases.flatMap((c) => Object.values(c.expected.hard_constraints).flat()
  .filter((k) => k.split(/[^a-z]+/i).every((w) => w.length <= 3)).map((k) => `${c.id}:${k}`));
check("hard-constraint labels contain a word the validator can match", shortHard.length === 0, shortHard.join(" "));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
