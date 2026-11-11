/**
 * Compares judge scores with the two human raters (spec §13.2-13.3).
 * Raters fill evals/runs/<run>/human-ratings.csv (copied from the template).
 * Run: npx tsx scripts/eval-calibrate.mts --run <name>
 */
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { calibrate } from "../evals/judge";
import { readCaseFiles, RUBRIC } from "../evals/io";

const { values } = parseArgs({ options: { run: { type: "string" } } });
if (!values.run) { console.error("usage: eval-calibrate.mts --run <name>"); process.exit(1); }
const runDir = path.join("evals/runs", values.run);
const csvPath = path.join(runDir, "human-ratings.csv");
if (!fs.existsSync(csvPath)) {
  console.error(`${csvPath} not found. Copy human-ratings.template.csv to human-ratings.csv and fill it in.`);
  process.exit(1);
}

// ponytail: naive CSV split; notes must not contain commas.
const [header, ...rows] = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/).map((l) => l.split(","));
const col = (name: string) => header.indexOf(name);
const humans = rows
  .filter((r) => RUBRIC.some((d) => r[col(d)]?.trim()))
  .map((r) => ({
    case_id: r[col("case_id")],
    rater: r[col("rater")],
    scores: Object.fromEntries(RUBRIC.map((d) => [d, Number(r[col(d)])])) as Record<(typeof RUBRIC)[number], number>,
  }));

const judged = new Map(
  readCaseFiles(runDir).filter((f) => f.judge)
    .map((f) => [f.case.id, f.judge as Record<(typeof RUBRIC)[number], number>]),
);
const result = calibrate(humans, judged);
const pct = (v: number | null) => (v === null ? "n/a" : `${(v * 100).toFixed(0)}%`);
const md = [
  `# Judge calibration — ${values.run}`,
  "",
  `${humans.length} human rating rows across ${new Set(humans.map((h) => h.case_id)).size} cases.`,
  "",
  "| Dimension | n | Raters exact | Raters ±1 | Judge MAD vs human mean | Judge ±1 |",
  "|---|---|---|---|---|---|",
  ...RUBRIC.map((d) => {
    const r = result[d];
    return `| ${d} | ${r.n} | ${pct(r.raters_exact)} | ${pct(r.raters_within1)} | ${r.judge_mad ?? "n/a"} | ${pct(r.judge_within1)} |`;
  }),
  "",
  "Trust a judge dimension only where its ±1 agreement is close to the raters' own ±1 agreement.",
  "",
].join("\n");
fs.writeFileSync(path.join(runDir, "calibration.md"), md);
console.log(md);
