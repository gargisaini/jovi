/**
 * LLM-as-judge pass over a finished run (spec §13.3). Separate process so the
 * judge model can be pinned differently from the generator, e.g.
 *   GEMINI_REASONING=gemini-3.6-flash npx tsx scripts/eval-judge.mts --run it1-b3
 * Skips cases already judged; writes judge-summary.md.
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { loadEnv, runsFor } from "../evals/env";

loadEnv();
const { callStructured } = await import("../src/lib/llm");
const { JUDGE_SYSTEM, JUDGE_PROMPT_VERSION } = await import("../src/lib/prompts");
const { JudgeSchema, judgeInput } = await import("../evals/judge");
const { FixtureSchema } = await import("../evals/arms");
const io = await import("../evals/io");

const { values } = parseArgs({ options: { run: { type: "string" } } });
if (!values.run) { console.error("usage: eval-judge.mts --run <name>"); process.exit(1); }
const runDir = path.join("evals/runs", values.run);

const files = io.readCaseFiles(runDir);
let done = 0;
for (const f of files) {
  if (f.judge) continue;
  const fx = FixtureSchema.parse(JSON.parse(fs.readFileSync(`evals/fixtures/${f.case.fixture}.json`, "utf8"))) as never;
  const tripId = `judge_${values.run}_${f.case.id}`;
  try {
    const scores = await callStructured({
      task: "judge", tripId, schema: JudgeSchema, system: JUDGE_SYSTEM, user: judgeInput(f, fx),
    });
    const model = (await runsFor(tripId)).find((r) => r.ok)?.model ?? "unknown";
    f.judge = { ...scores, model, prompt_version: JUDGE_PROMPT_VERSION };
    fs.writeFileSync(path.join(runDir, "cases", `${f.case.id}.json`), JSON.stringify(f, null, 2) + "\n");
    done++;
    console.log(`  ${f.case.id}  ${io.RUBRIC.map((d) => scores[d]).join("/")}  ${scores.notes.slice(0, 80)}`);
  } catch (e) {
    console.log(`  ${f.case.id}  judge failed: ${e instanceof Error ? e.message : e}`);
  }
}

// Mean judge score per dimension, overall and per category.
const judged = io.readCaseFiles(runDir).filter((f) => f.judge) as (io.CaseFile & { judge: Record<string, number | string> })[];
const mean = (xs: number[]) => (xs.length ? (xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : "n/a");
const groups = new Map<string, typeof judged>([["all", judged]]);
for (const f of judged) groups.set(f.case.category, [...(groups.get(f.case.category) ?? []), f]);
const lines = [
  `# Judge scores — ${values.run}`,
  "",
  `Judge prompt ${JUDGE_PROMPT_VERSION} · model(s) ${[...new Set(judged.map((f) => f.judge.model))].join(", ")} · ${judged.length}/${files.length} cases judged`,
  "",
  "> Uncalibrated until compared with human ratings (eval-calibrate.mts).",
  "",
  `| Group | n | ${io.RUBRIC.join(" | ")} |`,
  `|---|---|${io.RUBRIC.map(() => "---").join("|")}|`,
  ...[...groups].map(([g, fs_]) => `| ${g} | ${fs_.length} | ${io.RUBRIC.map((d) => mean(fs_.map((f) => Number(f.judge[d])))).join(" | ")} |`),
  "",
];
fs.writeFileSync(path.join(runDir, "judge-summary.md"), lines.join("\n"));
console.log(`\njudged ${done} new case(s) -> ${path.join(runDir, "judge-summary.md")}`);
