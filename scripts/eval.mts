/**
 * Runs one baseline arm over the golden set (spec §12-14, UX §36).
 * Each case is written as soon as it finishes; rerunning the same --run
 * resumes, so a quota wall loses nothing.
 *
 * Pin one model per tier for a clean run, e.g.
 *   GEMINI_LIGHT=gemini-3.5-flash GEMINI_STANDARD=gemini-3.5-flash GEMINI_REASONING=gemini-3.5-flash \
 *   npx tsx scripts/eval.mts --arm B3 --run it1-b3 [--cases id,id] [--limit n]
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadEnv, gitSha, runsFor } from "../evals/env";

loadEnv();
const { runArm, FixtureSchema } = await import("../evals/arms");
const { scoreCase, summarize } = await import("../evals/score");
const io = await import("../evals/io");
const { PROMPT_VERSION } = await import("../src/lib/prompts");
const { store } = await import("../src/lib/store");
const thresholds = JSON.parse(fs.readFileSync("evals/thresholds.json", "utf8"));

const { values } = parseArgs({
  options: {
    arm: { type: "string" },
    run: { type: "string" },
    cases: { type: "string" },
    limit: { type: "string" },
    dataset: { type: "string", default: "evals/golden/golden-v1.json" },
  },
});
const arm = values.arm as "B0" | "B1" | "B2" | "B3";
if (!["B0", "B1", "B2", "B3"].includes(arm) || !values.run) {
  console.error("usage: eval.mts --arm B0|B1|B2|B3 --run <name> [--cases a,b] [--limit n]");
  process.exit(1);
}

const golden: import("../evals/types").GoldenCase[] = JSON.parse(fs.readFileSync(values.dataset!, "utf8"));
const runDir = path.join("evals/runs", values.run);
fs.mkdirSync(path.join(runDir, "cases"), { recursive: true });

// --cases a,b  or  --cases @evals/golden/screen-v1.txt (spec §14.3 screening subset)
const caseArg = values.cases?.startsWith("@") ? fs.readFileSync(values.cases.slice(1), "utf8").trim() : values.cases;
const wanted = caseArg?.split(",").map((s) => s.trim()).filter(Boolean);
const unknown = wanted?.filter((id) => !golden.some((c) => c.id === id)) ?? [];
if (unknown.length) { console.error(`unknown case ids: ${unknown.join(", ")}`); process.exit(1); }
let selected = wanted ? golden.filter((c) => wanted.includes(c.id)) : golden;
const todo = new Set(io.resumeList(runDir, selected.map((c) => c.id)));
selected = selected.filter((c) => todo.has(c.id));
if (values.limit) selected = selected.slice(0, Number(values.limit));

const fixtures = new Map<string, import("../evals/arms").Fixture>();
const fixture = (name: string) => {
  if (!fixtures.has(name)) {
    fixtures.set(name, FixtureSchema.parse(JSON.parse(fs.readFileSync(`evals/fixtures/${name}.json`, "utf8"))) as never);
  }
  return fixtures.get(name)!;
};

const manifestPath = path.join(runDir, "manifest.json");
const manifest = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, "utf8")) : {
  run: values.run,
  arm,
  dataset: values.dataset,
  dataset_version: path.basename(values.dataset!, ".json"),
  prompt_version: PROMPT_VERSION,
  git_sha: gitSha(),
  started_at: new Date().toISOString(),
  model_env: {
    LLM_PROVIDER: process.env.LLM_PROVIDER ?? "gemini",
    GEMINI_LIGHT: process.env.GEMINI_LIGHT ?? null,
    GEMINI_STANDARD: process.env.GEMINI_STANDARD ?? null,
    GEMINI_REASONING: process.env.GEMINI_REASONING ?? null,
  },
};
if (manifest.arm !== arm) { console.error(`run ${values.run} is arm ${manifest.arm}, not ${arm}`); process.exit(1); }
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

console.log(`${values.run}: ${selected.length} case(s) to run (${todo.size} pending in total)`);
for (const c of selected) {
  const fx = fixture(c.fixture);
  const tripId = `eval_${values.run}_${c.id}`;
  const t0 = Date.now();
  // A resumed case reuses its trip id; drop the aborted attempt's telemetry.
  await store().query("DELETE FROM ai_runs WHERE trip_id = ?", [tripId]);
  const output = await runArm(arm, c, fx, tripId);
  output.runs = await runsFor(tripId);
  const infra = io.infraFailure(output);
  if (infra) {
    // Quota walls hit every later case too: stop, keep the case pending, resume later.
    console.log(`  ${c.id}  stopped: ${infra} at ${output.errors.map((e) => e.stage).join(", ")} -- not saved; rerun to resume`);
    break;
  }
  const score = scoreCase(c, output);
  const file = { case: c, output, score };
  fs.writeFileSync(path.join(runDir, "cases", `${c.id}.json`), JSON.stringify(file, null, 2) + "\n");
  fs.writeFileSync(path.join(runDir, "cases", `${c.id}.md`),
    io.caseMarkdown(file, new Map(fx.places.map((p) => [p.id, p.name]))));
  console.log(`  ${c.id}  ${((Date.now() - t0) / 1000).toFixed(0)}s  violations=${score.hard_violations} ` +
    `feasible_ok=${score.feasible_correct} errors=${output.errors.map((e) => `${e.stage}:${e.kind}`).join(" ") || "none"}`);
}

const all = io.readCaseFiles(runDir);
const summary = summarize(all.map((f) => f.score), thresholds);
manifest.models = [...new Set(all.flatMap((f) => f.output.runs.filter((r) => r.ok).map((r) => r.model)))];
manifest.finished_at = new Date().toISOString();
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
fs.writeFileSync(path.join(runDir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
fs.writeFileSync(path.join(runDir, "summary.md"), io.summaryMarkdown(manifest, summary));
// Raters copy the template to human-ratings.csv; the template is safe to regenerate.
fs.writeFileSync(path.join(runDir, "human-ratings.template.csv"), io.ratingsCsv(all.map((f) => f.case.id)));
console.log(`\n${all.length}/${golden.length} cases done -> ${path.join(runDir, "summary.md")}`);
