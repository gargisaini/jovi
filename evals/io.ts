import fs from "node:fs";
import path from "node:path";
import type { CaseOutput, CaseScore, GoldenCase } from "./types";
import type { Summary } from "./score";

export const RUBRIC = [
  "research_relevance",
  "factual_grounding",
  "preference_coverage",
  "compromise_fairness",
  "itinerary_usefulness",
] as const;

/** Case ids that still have no result file in this run -- what a resume must do. */
export function resumeList(runDir: string, ids: string[]): string[] {
  return ids.filter((id) => !fs.existsSync(path.join(runDir, "cases", `${id}.json`)));
}

/**
 * Errors that say nothing about the model (quota, outage, missing key, kill
 * switch). A case that hit one is not a result: it must not be saved, or the
 * resume would skip it and the score would blame the model for our quota.
 * invalid_output and model_refused ARE model behaviour and get scored.
 */
const INFRA = new Set(["rate_limited", "upstream", "timeout", "no_credentials", "disabled", "server"]);
export function infraFailure(o: CaseOutput): string | null {
  return o.errors.find((e) => INFRA.has(e.kind))?.kind ?? null;
}

export type CaseFile ={ case: GoldenCase; output: CaseOutput; score: CaseScore; judge?: unknown };

export function readCaseFiles(runDir: string): CaseFile[] {
  const dir = path.join(runDir, "cases");
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
}

/** Readable itinerary for human raters (spec §13.2). */
export function caseMarkdown(f: CaseFile, placeNames: Map<string, string>): string {
  const { case: c, output: o, score: s } = f;
  const lines = [
    `# ${c.id} — ${c.destination} (${c.category}, ${o.arm})`,
    "",
    `**Request:** ${c.description}`,
    "",
    "**Members:**",
    ...c.members.map((m) => `- **${m.name}:** ${m.text}`),
    "",
  ];
  if (c.revision) lines.push(`**Revision asked:** ${c.revision}`, "");
  const draft = o.revision?.draft ?? o.draft;
  if (!draft) {
    lines.push("_No itinerary produced._", ...o.errors.map((e) => `- ${e.stage}: ${e.kind}`));
  } else {
    if (draft.infeasible) lines.push(`**Declared infeasible:** ${draft.infeasible_reason ?? ""}`, "");
    for (const d of draft.days) {
      lines.push(`## Day ${d.day}${d.theme ? ` — ${d.theme}` : ""}`);
      for (const st of d.stops) {
        lines.push(`- ${st.start_time}–${st.end_time} **${placeNames.get(st.place_id) ?? st.place_name}**${st.optional ? " _(optional)_" : ""} — ${st.why}`);
      }
      lines.push("");
    }
    if (draft.tradeoffs.length) lines.push("**Trade-offs:**", ...draft.tradeoffs.map((t) => `- ${t}`), "");
  }
  const issues = (o.revision?.validation ?? o.validation)?.issues ?? [];
  if (issues.length) lines.push("**Validator:**", ...issues.map((i) => `- ${i.severity}: ${i.message}`), "");
  lines.push(`_Automated: ${s.hard_violations} hard violations, ${s.unsupported_activities} unsupported activities._`);
  return lines.join("\n") + "\n";
}

export function ratingsCsv(ids: string[]): string {
  const header = ["case_id", "rater", ...RUBRIC, "notes"].join(",");
  const rows = ids.flatMap((id) => ["rater_1", "rater_2"].map((r) => [id, r, ...RUBRIC.map(() => ""), ""].join(",")));
  return [header, ...rows].join("\n") + "\n";
}

const fmt = (v: number | null) => (v === null ? "n/a" : v <= 1 ? `${(v * 100).toFixed(1)}%` : String(v));
const mark = (g: boolean | null) => (g === null ? "—" : g ? "✅" : "❌");

export function summaryMarkdown(manifest: Record<string, unknown>, s: Summary): string {
  return [
    `# Eval run ${manifest.run} (${manifest.arm})`,
    "",
    `Prompt ${manifest.prompt_version} · dataset ${manifest.dataset_version} · git ${manifest.git_sha} · models ${JSON.stringify(manifest.models)}`,
    s.mixed_models ? "\n> ⚠️ **Mixed models**: a step was answered by more than one model. This run is not a clean comparison.\n" : "",
    "| Metric | Value | Gate |",
    "|---|---|---|",
    `| Cases | ${s.cases} | |`,
    `| Trip field accuracy | ${fmt(s.trip_field_accuracy)} | |`,
    `| Invented trip fields | ${s.invented_fields} | |`,
    `| Preference F1 | ${fmt(s.pref_f1)} | ${mark(s.gates.pref_f1)} |`,
    `| Hard-constraint recall | ${fmt(s.hard_recall)} | ${mark(s.gates.hard_recall)} |`,
    `| Schema validity | ${fmt(s.schema_validity)} | ${mark(s.gates.schema_validity)} |`,
    `| Destination changes | ${s.destination_changes} | ${mark(s.gates.destination_changes)} |`,
    `| Hard-constraint violations | ${s.hard_violations} | ${mark(s.gates.hard_violations)} |`,
    `| Unsupported activities | ${s.unsupported_activities} | |`,
    `| Feasibility correct | ${fmt(s.feasibility)} | ${mark(s.gates.feasibility)} |`,
    `| Revision preservation | ${fmt(s.revision_preservation)} | ${mark(s.gates.revision_preservation)} |`,
    `| Case latency p50 / p95 | ${s.case_latency_p50_ms} / ${s.case_latency_p95_ms} ms | |`,
    `| Tokens in / out | ${s.input_tokens} / ${s.output_tokens} | |`,
    "",
    "| Step | Calls | p50 ms | p95 ms | Models |",
    "|---|---|---|---|---|",
    ...Object.entries(s.steps).map(([k, v]) => `| ${k} | ${v.calls} | ${v.p50_ms} | ${v.p95_ms} | ${v.models.join(", ")} |`),
    "",
  ].join("\n");
}
