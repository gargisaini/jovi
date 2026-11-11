import { z } from "zod";
import { RUBRIC, type CaseFile } from "./io";
import type { Fixture } from "./arms";

const score = z.number().int().min(1).max(5);
export const JudgeSchema = z.object({
  research_relevance: score,
  factual_grounding: score,
  preference_coverage: score,
  compromise_fairness: score,
  itinerary_usefulness: score,
  notes: z.string(),
});
export type JudgeScores = z.infer<typeof JudgeSchema>;

/** Everything the judge sees (spec §13.3): request, destination, preferences, evidence, plan. */
export function judgeInput(f: CaseFile, fx: Fixture): string {
  const { case: c, output: o } = f;
  const draft = o.revision?.draft ?? o.draft;
  const names = new Map(fx.places.map((p) => [p.id, p.name]));
  const evidence = fx.places.map((p) =>
    `${p.id} | ${p.name} | ${p.category ?? "?"} | ${p.estimated_duration_minutes ?? "?"} min | ` +
    `cost ${p.cost_min ?? "unknown"}-${p.cost_max ?? "unknown"} INR | ${p.verification_status}`).join("\n");
  const plan = draft
    ? JSON.stringify({
        infeasible: draft.infeasible, infeasible_reason: draft.infeasible_reason,
        days: draft.days.map((d) => ({ day: d.day, stops: d.stops.map((s) => ({
          time: `${s.start_time}-${s.end_time}`, place: names.get(s.place_id) ?? s.place_name,
          optional: s.optional, why: s.why })) })),
        tradeoffs: draft.tradeoffs,
      }, null, 1)
    : "NO PLAN PRODUCED";
  return `<case>
<destination>${c.destination}</destination>
<request>${c.description}</request>
<members>
${c.members.map((m) => `${m.name}: ${m.text}`).join("\n")}
</members>
${c.revision ? `<revision_request>${c.revision}</revision_request>\n` : ""}<evidence>
${evidence}
</evidence>
<itinerary>
${plan}
</itinerary>
</case>

Grade this itinerary on ${RUBRIC.join(", ")}.`;
}

type Rating = Record<(typeof RUBRIC)[number], number>;

/**
 * Judge-vs-human agreement (spec §13.3) and rater-vs-rater agreement (§13.2).
 * Pure, so it is checked offline.
 */
export function calibrate(humans: { case_id: string; rater: string; scores: Rating }[], judged: Map<string, Rating>) {
  const out: Record<string, { raters_exact: number | null; raters_within1: number | null;
    judge_mad: number | null; judge_within1: number | null; n: number }> = {};
  for (const dim of RUBRIC) {
    const byCase = new Map<string, number[]>();
    for (const h of humans) {
      const v = h.scores[dim];
      if (Number.isFinite(v)) byCase.set(h.case_id, [...(byCase.get(h.case_id) ?? []), v]);
    }
    let pairs = 0, exact = 0, within = 0, n = 0, absSum = 0, jWithin = 0;
    for (const [id, vals] of byCase) {
      if (vals.length >= 2) { pairs++; if (vals[0] === vals[1]) exact++; if (Math.abs(vals[0] - vals[1]) <= 1) within++; }
      const j = judged.get(id)?.[dim];
      if (j === undefined) continue;
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      n++; absSum += Math.abs(j - mean); if (Math.abs(j - mean) <= 1) jWithin++;
    }
    const r = (a: number, b: number) => (b === 0 ? null : Number((a / b).toFixed(3)));
    out[dim] = { raters_exact: r(exact, pairs), raters_within1: r(within, pairs),
      judge_mad: r(absSum, n), judge_within1: r(jWithin, n), n };
  }
  return out;
}
