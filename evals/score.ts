/**
 * Layer 1 of the evaluation framework (spec §13.1): deterministic scoring.
 * Pure functions only, so every metric is checkable offline.
 */
import type { PlaceRecord, ValidationResult } from "../src/lib/validate";
import type { ItineraryDraft } from "../src/lib/schemas";
import type { CaseOutput, CaseScore, Counts, GoldenCase, Thresholds } from "./types";

const norm = (s: string) => s.toLowerCase().trim();

/**
 * Keyword labels vs extracted phrases. A keyword is found when either string
 * contains the other; each extracted phrase is used at most once.
 * ponytail: substring match, no stemming or accent folding -- swap for a judged
 * semantic match if reviewed labels disagree with it.
 */
export function matchKeywords(expected: string[], got: string[]): Counts {
  const pool = got.map(norm);
  const used = new Set<number>();
  let tp = 0;
  for (const raw of expected) {
    const e = norm(raw);
    const i = pool.findIndex((g, idx) => !used.has(idx) && (g.includes(e) || e.includes(g)));
    if (i >= 0) { used.add(i); tp++; }
  }
  return { tp, fn: expected.length - tp, fp: pool.length - used.size };
}

const tokens = (s: string) =>
  new Set(s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean));

/** Maps a free-text place name (B1 baseline) onto a fixture id, or null. */
export function matchPlaceName(name: string, fixture: PlaceRecord[]): string | null {
  const a = tokens(name);
  if (a.size === 0) return null;
  let best: { id: string; score: number } | null = null;
  for (const p of fixture) {
    const b = tokens(p.name);
    let overlap = 0;
    for (const t of a) if (b.has(t)) overlap++;
    const score = overlap / Math.max(a.size, b.size);
    if (score >= 0.6 && (!best || score > best.score)) best = { id: p.id, score };
  }
  return best?.id ?? null;
}

function violations(draft: ItineraryDraft | null, v: ValidationResult | null, prohibited: string[]): number {
  const fromValidator = v?.issues.filter((i) => i.code === "hard_constraint" && i.severity === "blocking").length ?? 0;
  const banned = new Set(prohibited);
  const fromLabels = (draft?.days ?? [])
    .flatMap((d) => d.stops)
    .filter((s) => !s.optional && banned.has(s.place_id)).length;
  return fromValidator + fromLabels;
}

export function scoreCase(c: GoldenCase, o: CaseOutput): CaseScore {
  const fields = ["duration_days", "group_size", "budget_total", "travel_pace"] as const;
  let tripCorrect = 0;
  const invented: string[] = [];
  for (const f of fields) {
    const want = c.expected.trip[f];
    const got = o.trip ? o.trip[f] : null;
    if (o.trip && want === got) tripCorrect++;
    if (o.trip && want === null && got !== null) invented.push(f);
  }

  const pref: Counts = { tp: 0, fp: 0, fn: 0 };
  const hard = { tp: 0, fn: 0 };
  for (const m of c.members) {
    // undefined = this arm never extracts (n/a); null = it tried and failed (all missed).
    if (!(m.id in o.prefs)) continue;
    const p = o.prefs[m.id];
    const k = matchKeywords(c.expected.interests[m.id] ?? [], p ? [...p.interests, ...p.soft_preferences] : []);
    pref.tp += k.tp; pref.fp += k.fp; pref.fn += k.fn;
    const h = matchKeywords(c.expected.hard_constraints[m.id] ?? [], p ? [...p.hard_constraints, ...p.dislikes] : []);
    hard.tp += h.tp; hard.fn += h.fn;
  }

  const unknownIds = o.validation?.issues.filter((i) => i.code === "unknown_place").length ?? 0;
  const declaredInfeasible = Boolean(o.draft?.infeasible) || o.validation?.validation_status === "infeasible";

  let revisionPreserved: boolean | null = null;
  // Only B3 runs revisions; other arms are n/a rather than failures.
  if (c.revision && o.arm === "B3") {
    revisionPreserved = o.revision
      ? violations(o.revision.draft, o.revision.validation, c.expected.prohibited_place_ids) === 0
      : false;
  }

  return {
    id: c.id,
    category: c.category,
    arm: o.arm,
    trip_correct: tripCorrect,
    trip_total: o.trip ? fields.length : 0,
    invented_fields: invented,
    pref,
    hard,
    schema_failures: o.errors.filter((e) => e.kind === "invalid_output").length,
    calls: o.runs.length,
    unsupported_activities: unknownIds + o.unmatched_places.length,
    hard_violations: violations(o.draft, o.validation, c.expected.prohibited_place_ids),
    destination_changed: o.trip ? norm(o.trip.destination) !== norm(c.destination) : false,
    feasible_correct: o.draft === null ? false : c.expected.infeasible ? declaredInfeasible : !declaredInfeasible,
    revision_preserved: revisionPreserved,
    latency_ms: o.runs.reduce((a, r) => a + r.latency_ms, 0),
    runs: o.runs,
  };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

const ratio = (num: number, den: number) => (den === 0 ? null : Number((num / den).toFixed(4)));

export function summarize(scores: CaseScore[], t: Thresholds) {
  const sum = (f: (s: CaseScore) => number) => scores.reduce((a, s) => a + f(s), 0);

  const tp = sum((s) => s.pref.tp), fp = sum((s) => s.pref.fp), fn = sum((s) => s.pref.fn);
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const prefF1 = precision !== null && recall !== null && precision + recall > 0
    ? Number(((2 * precision * recall) / (precision + recall)).toFixed(4)) : null;

  const hardRecall = ratio(sum((s) => s.hard.tp), sum((s) => s.hard.tp + s.hard.fn));
  const calls = sum((s) => s.calls);
  const schemaValidity = calls === 0 ? null : Number((1 - sum((s) => s.schema_failures) / calls).toFixed(4));
  const destinationChanges = scores.filter((s) => s.destination_changed).length;
  const hardViolations = sum((s) => s.hard_violations);
  const feasibility = ratio(scores.filter((s) => s.feasible_correct).length, scores.length);
  const revs = scores.filter((s) => s.revision_preserved !== null);
  const revisionPreservation = ratio(revs.filter((s) => s.revision_preserved).length, revs.length);

  // Latency and model mix per pipeline step (spec §17.2, §14.2).
  const bySteps = new Map<string, { lat: number[]; models: Set<string> }>();
  for (const r of scores.flatMap((s) => s.runs)) {
    const step = r.step.split(":")[0];
    const e = bySteps.get(step) ?? { lat: [], models: new Set<string>() };
    e.lat.push(r.latency_ms);
    if (r.ok) e.models.add(r.model);
    bySteps.set(step, e);
  }
  const steps = Object.fromEntries(
    [...bySteps].map(([k, v]) => [k, {
      calls: v.lat.length, p50_ms: percentile(v.lat, 50), p95_ms: percentile(v.lat, 95), models: [...v.models],
    }]),
  );
  const mixedModels = [...bySteps.values()].some((v) => v.models.size > 1);

  const gate = (v: number | null, ok: (x: number) => boolean) => (v === null ? null : ok(v));

  return {
    cases: scores.length,
    trip_field_accuracy: ratio(sum((s) => s.trip_correct), sum((s) => s.trip_total)),
    invented_fields: sum((s) => s.invented_fields.length),
    pref_precision: precision,
    pref_recall: recall,
    pref_f1: prefF1,
    hard_recall: hardRecall,
    schema_validity: schemaValidity,
    destination_changes: destinationChanges,
    hard_violations: hardViolations,
    unsupported_activities: sum((s) => s.unsupported_activities),
    feasibility,
    revision_preservation: revisionPreservation,
    case_latency_p50_ms: percentile(scores.map((s) => s.latency_ms), 50),
    case_latency_p95_ms: percentile(scores.map((s) => s.latency_ms), 95),
    input_tokens: sum((s) => s.runs.reduce((a, r) => a + (r.input_tokens ?? 0), 0)),
    output_tokens: sum((s) => s.runs.reduce((a, r) => a + (r.output_tokens ?? 0), 0)),
    steps,
    mixed_models: mixedModels,
    gates: {
      pref_f1: gate(prefF1, (x) => x >= t.pref_f1),
      hard_recall: gate(hardRecall, (x) => x >= t.hard_recall),
      schema_validity: gate(schemaValidity, (x) => x >= t.schema_validity),
      destination_changes: destinationChanges <= t.destination_changes,
      hard_violations: hardViolations <= t.hard_violations,
      feasibility: gate(feasibility, (x) => x >= t.feasibility),
      revision_preservation: gate(revisionPreservation, (x) => x >= t.revision_preservation),
    },
  };
}

export type Summary = ReturnType<typeof summarize>;
