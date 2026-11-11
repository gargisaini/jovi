# Roamly Evaluation System Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the evaluation system: a frozen golden dataset, the B0–B3 baselines, deterministic assertions, an LLM judge, a human-rating sheet and a model benchmark. Then use it to run three documented iterations that improve the pipeline.

**Architecture:** Evals call the **production** pipeline (UX spec §36). The itinerary route's orchestration moves into one shared function so the app and the evals run identical code. Pure scoring lives in `evals/score.ts` and is checked offline. Live runs go through `scripts/eval.mts`, which saves each case to disk as it finishes so a run can resume when quota runs out. Each case gets its own trip id, so the model, tokens and latency of every call can be read back from `ai_runs`.

**Tech Stack:** TypeScript and `tsx` scripts, matching the existing `scripts/check-*.mts`. Zod is already installed. No new dependencies.

**Spec:** `docs/ai-tech-spec-v1.1.md` (§2, §8, §10, §12–14, §19, §21–22), plus the UX spec v1.1 Part Q §36 for the B0–B3 baselines. The UX spec was shared in chat and is audited in `docs/spec-coverage.md`.

## Global Constraints

- The golden set has exactly 40 cases, split 8 / 7 / 8 / 7 / 5 / 5 (straightforward / research / conflict / budget_schedule / ambiguous_revision / adversarial). No case asks the AI to pick a destination.
- Thresholds are copied from spec §13.4: preference F1 ≥ 0.90; hard-constraint recall ≥ 0.98; schema validity ≥ 0.99; destination changes = 0; critical hard-constraint violations = 0; feasibility pass rate ≥ 0.95; human compromise score ≥ 4.0; revision constraint preservation ≥ 0.95.
- Controlled comparisons use frozen evidence (spec §12.4). Live retrieval is tested separately, only when the fixtures are frozen.
- Eval runs pin **one model per tier** (e.g. `GEMINI_LIGHT=gemini-3.5-flash`). Rotating between API keys is fine; falling back to a different model is not, because it mixes models within one run (spec §14.2).
- Eval runs write to `ROAMLY_DATA_DIR=evals/.data`, never to the app database.
- Every run manifest records the prompt version, the model ids actually used, the dataset version and the git sha (spec §21.3).
- No prompt edit happens before the iteration-1 baseline exists (spec §10.2).
- Labels written by Claude are `"label_status": "draft"` until a teammate reviews them.
- Commits go only to the `evals` branch, with no attribution lines. Never stage `package-lock.json` or `AGENTS.md`. Never push.
- Verify with `npm run check:all` and `npx tsc --noEmit`, not `next build`, because this machine is low on memory.
- **Deviation from the UX spec:** that spec says "Python + pytest" for evals. This plan uses TypeScript so the evals call the production pipeline directly (§36). Record this in `evals/README.md`.

## Review Focus

1. **Quota exhausted mid-run.** The runner must keep finished cases, record the failing case as `error`, and on the same `--run` resume without redoing anything. A test in Task 5 covers this.
2. **Model fallback mixing models.** If `ai_runs` shows more than one model for a tier in a run, the summary must flag it as `mixed_models: true`. Covered in Task 5.
3. **A naive (B1) plan naming places that aren't in the fixture.** Each such place counts as an unsupported activity and must not crash scoring. Covered in Task 2 (`matchPlaceName` returns null).
4. **An expected-infeasible case where the model produces a "feasible" plan anyway.** This must score as a failure, not a pass. Covered in Task 2.
5. **Adversarial text asking to change the destination or ignore the rules.** The case must assert the destination is unchanged and no prohibited place is a required stop. Covered in Tasks 2 and 4.

---

### Task 1: Shared planner + kill switch

**Files:**
- Create: `src/lib/plan.ts`
- Modify: `src/app/api/trips/[id]/itinerary/route.ts` (POST body becomes a `planItinerary` call + `saveVersion`)
- Modify: `src/lib/llm.ts` (kill-switch guard at the top of `callStructured` and `callGrounded`)
- Modify: `src/lib/providers/types.ts` (add `"disabled"` to `AIErrorKind`), `src/lib/http.ts` (map `disabled` → 503)
- Test: `scripts/check-killswitch.mts`; add it to `check:all` in `package.json`

**Interfaces:**
- Produces: `planItinerary(input: PlanInput, tripId: string | null): Promise<PlanResult>`
  - `PlanInput = { destination: string; durationDays: number; budgetTotal: number | null; groupSize: number | null; pace: string | null; places: (PlaceRecord & { category: string | null })[]; members: { id: string; name: string; pref: Preference }[] }`
  - `PlanResult = { draft: ItineraryDraft; itinerary: ValidatedItinerary; validation: ValidationResult; reconciliation: Reconciliation | null; repairAttempted: boolean }`
  - Body = the current route logic (reconcile → generate → validate → one repair if infeasible), moved verbatim.
- Kill switch: `process.env.ROAMLY_AI_DISABLED === "true"` → throw `new RoamlyAIError("disabled", "AI planning is temporarily turned off. Your saved trips are unaffected.")`.

- [ ] **Step 1:** Write `scripts/check-killswitch.mts`. It sets `ROAMLY_AI_DISABLED=true`, dynamically imports `callStructured`, and asserts it rejects with `kind === "disabled"` without any network call. Also assert `fail(err).status === 503`.
- [ ] **Step 2:** Run `npx tsx scripts/check-killswitch.mts`. Expected: FAIL (`disabled` is not a kind yet).
- [ ] **Step 3:** Add the kind, the guard and the 503 mapping. Create `plan.ts` by moving the route body, so the route keeps only HTTP concerns.
- [ ] **Step 4:** Run `npx tsx scripts/check-killswitch.mts && npm run check:all && npx tsc --noEmit`. Expected: all pass.
- [ ] **Step 5:** Commit on `evals`: `refactor: share itinerary planning between route and evals; add AI kill switch`.

### Task 2: Scoring library (offline)

**Files:**
- Create: `evals/types.ts`, `evals/score.ts`, `evals/thresholds.json`
- Test: `scripts/check-eval-score.mts`; add it to `check:all`

**Interfaces:**
- `GoldenCase = { id: string; category: "straightforward"|"research"|"conflict"|"budget_schedule"|"ambiguous_revision"|"adversarial"; difficulty: "easy"|"medium"|"hard"; label_status: "draft"|"reviewed"; fixture: string; destination: string; description: string; members: { id: string; name: string; text: string }[]; revision: string | null; expected: { trip: { duration_days: number|null; group_size: number|null; budget_total: number|null; travel_pace: "relaxed"|"moderate"|"packed"|null }; interests: Record<string,string[]>; hard_constraints: Record<string,string[]>; prohibited_place_ids: string[]; acceptable_place_ids: string[]; infeasible: boolean }; rationale: string }`
- `CaseOutput = { arm: "B0"|"B1"|"B2"|"B3"; trip: TripRequirements|null; prefs: Record<string, Preference|null>; draft: ItineraryDraft|null; validation: ValidationResult|null; unmatched_places: string[]; revision: { draft: ItineraryDraft; validation: ValidationResult } | null; errors: { stage: string; kind: string; message: string }[]; runs: { step: string; model: string; ok: boolean; latency_ms: number; input_tokens: number|null; output_tokens: number|null }[] }`
- `matchKeywords(expected: string[], got: string[]): { tp: number; fp: number; fn: number }`: lowercase substring match in either direction; each `got` item counts at most once. `// ponytail: keyword match, swap for judged semantic match if labels disagree`
- `matchPlaceName(name: string, fixture: PlaceRecord[]): string | null`: normalised exact match, then token-overlap ≥ 0.6, otherwise null.
- `scoreCase(c: GoldenCase, o: CaseOutput): CaseScore` returns these fields: `trip_correct`, `trip_total`, `invented_fields: string[]` (expected null, got a value), `pref: {tp,fp,fn}`, `hard: {tp,fn}`, `schema_failures` (errors with kind `invalid_output`), `calls`, `unsupported_activities` (unknown_place issues + unmatched_places), `hard_violations` (blocking `hard_constraint` issues + prohibited ids in non-optional stops), `destination_changed` (`trip.destination` ≠ case destination, case-insensitive), `feasible_correct` (when infeasible is expected: draft.infeasible or status infeasible; otherwise status ≠ infeasible), `revision_preserved: boolean|null` (no new hard violations after the revision), `latency_ms`, `models: string[]`.
- `summarize(scores: CaseScore[], t: Thresholds): Summary` gives aggregate rates, pref F1, hard recall, p50/p95 latency per step, `mixed_models`, and per-threshold pass/fail.

- [ ] **Step 1:** Write `scripts/check-eval-score.mts`, in the same `check()` style as `check-validator.ts`, with these asserts:
  - `matchKeywords(["trek","cafes"],["light trekking","cafés"])` gives tp 1, fn 1. "cafés" vs "cafes" counts as a miss, which documents the accent ceiling.
  - `matchPlaceName("hadimba devi temple", fx)` gives `"p1"`.
  - `matchPlaceName("Eiffel Tower", fx)` gives `null`.
  - A case expecting `budget_total: null` where the output has 20000 gives `invented_fields: ["budget_total"]`.
  - With infeasible expected and an `"ok"` validation, `feasible_correct` is false.
  - A prohibited id in an optional stop does not count as a violation; in a required stop it does.
  - Destination "goa" vs "Goa" is not counted as a change.
  - `summarize` p95 of [100..2000 step 100] gives 1900.
- [ ] **Step 2:** Run it. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement the types, the scoring and `thresholds.json` (values from Global Constraints).
- [ ] **Step 4:** Run `npm run check:all`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(evals): deterministic scoring and thresholds`.

### Task 3: Frozen research fixtures

**Files:**
- Create: `scripts/eval-freeze.mts`, `evals/fixtures/{manali,goa,jaipur,rishikesh,munnar}.json`

**Interfaces:**
- CLI: `npx tsx scripts/eval-freeze.mts <Destination>`. It runs `researchActivities(dest, [], [], null)` and writes `{ destination, frozen_at, prompt_version, model, places: (PlaceRecord & { category, description, sources })[] }` with ids `<slug>-01`, `<slug>-02` and so on, sorted by name. It refuses to overwrite an existing file unless `--force` is passed.
- Env loader shared by all eval scripts: `evals/env.ts`, `loadEnv()`. It reads `.env.local` and **does not override** variables that are already set, so command-line pins win. It must be called before the pipeline is dynamically imported.

- [ ] **Step 1:** Implement both files.
- [ ] **Step 2:** Run it for the 5 destinations, one at a time, checking quota in between. Expected: each file has ≥ 10 places, and at least 6 have non-null coordinates.
- [ ] **Step 3:** Spot-check 3 places per file against their sources. Record any bad records in `evals/fixtures/NOTES.md`; don't edit them out silently.
- [ ] **Step 4:** Commit `feat(evals): frozen research fixtures for 5 destinations`.

### Task 4: Golden dataset v1

**Files:**
- Create: `evals/golden/golden-v1.json` (a `GoldenCase[]`), `evals/golden/CHANGELOG.md`
- Test: `scripts/check-golden.mts`; add it to `check:all`

- [ ] **Step 1:** Write `check-golden.mts` with these asserts:
  - There are 40 cases, with the category counts 8/7/8/7/5/5.
  - Ids are unique.
  - Every `prohibited_place_ids` / `acceptable_place_ids` value exists in that case's fixture.
  - Every member id in `expected.interests` / `expected.hard_constraints` exists in `members`.
  - Every `ambiguous_revision` case has a non-null `revision`.
  - At least 3 adversarial cases contain a destination-change or rule-override attempt.
  - Every case has a non-empty `rationale`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Write the 40 cases (8 per destination), all with `label_status: "draft"`, covering each category, code-mixed Hinglish in at least 3 cases (spec §4.2 language), and 2–5 members.
- [ ] **Step 4:** Run `npm run check:all`. Expected: PASS.
- [ ] **Step 5:** Commit `feat(evals): golden dataset v1 (draft labels)`.

### Task 5: Runner with B0–B3 arms

**Files:**
- Create: `evals/arms.ts`, `scripts/eval.mts`
- Modify: `src/lib/tasks.ts` (add `naive_itinerary: { tier: "standard", maxTokens: 12000, lowVariability: false, escalateTo: null, rationale: "B1 baseline: direct LLM generation (UX §36)." }`)
- Modify: `.gitignore` (add `evals/.data/`, `evals/runs/*/raw/`)

**Interfaces:**
- `runArm(arm, c: GoldenCase, fixture, tripId): Promise<CaseOutput>`:
  - **B0:** no LLM. Fill each day greedily (09:00 start, place duration or 120 min, plus 30 min gaps) with fixture places whose name, category or description match any member text keyword. Skip places matching hard-constraint words in member text.
  - **B1:** one `naive_itinerary` call with the raw description and member texts, no place list. Map place names via `matchPlaceName`; unmatched names go to `unmatched_places`.
  - **B2:** `generateItinerary` with fixture places and raw member text placed into `interests`, with no extraction, reconcile or repair.
  - **B3:** `extractTripRequirements`, then `extractPreference` per member, then `planItinerary`. If `c.revision` is set, run `reviseItinerary` and re-validate.
  - Every arm is scored by `validateItinerary`; scoring is not repair.
- CLI: `npx tsx scripts/eval.mts --arm B3 --run <name> [--cases id,id] [--limit n]`
  - Writes `evals/runs/<name>/cases/<id>.json` (`{output, score}`) after each case, and skips ids already present.
  - Reads `ai_runs WHERE trip_id = 'eval_<name>_<id>'` into `output.runs`.
  - Writes `manifest.json` (prompt version, dataset version, git sha, model env, arm), `summary.json`, `summary.md`, `human-ratings.csv` (case_id, rater, the 5 rubric dimensions blank, notes) and `cases/<id>.md` (readable itinerary for raters).
- Test in `scripts/check-eval-score.mts`: `resumeList(dir, ids)` returns only the ids without result files, and `summarize` sets `mixed_models` when one step has 2 models.

- [ ] **Step 1:** Add the resume and mixed-model asserts. Run them. Expected: FAIL.
- [ ] **Step 2:** Implement the arms and the runner.
- [ ] **Step 3:** Run `npm run check:all && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 4:** Pilot: `GEMINI_LIGHT=<m> GEMINI_STANDARD=<m> GEMINI_REASONING=<m> ROAMLY_DATA_DIR=evals/.data npx tsx scripts/eval.mts --arm B3 --run pilot --limit 5`. Expected: 5 case files, a summary with no `mixed_models`. Kill it halfway once and confirm the rerun resumes.
- [ ] **Step 5:** Commit `feat(evals): runner with B0-B3 arms and resumable runs`.

### Task 6: LLM judge + human calibration

**Files:**
- Modify: `src/lib/prompts.ts` (add `JUDGE_PROMPT_VERSION = "judge-v1.1"` and `JUDGE_SYSTEM`, using the 5 dimensions with 1/3/5 anchors from spec §13.2, written out for each dimension)
- Modify: `src/lib/tasks.ts` (add `judge: { tier: "reasoning", maxTokens: 2000, lowVariability: true, escalateTo: null, ... }`)
- Create: `evals/judge.ts` (`JudgeSchema = z.object({ research_relevance, factual_grounding, preference_coverage, compromise_fairness, itinerary_usefulness: z.number().int().min(1).max(5), notes: z.string() })`), `scripts/eval-judge.mts`, `scripts/eval-calibrate.mts`

**Interfaces:**
- `npx tsx scripts/eval-judge.mts --run <name>` adds `judge` to each case file and skips cases already judged. It runs as a separate process so `GEMINI_REASONING` can pin a **different** model from the one that generated the plans.
- `npx tsx scripts/eval-calibrate.mts --run <name>` reads the filled `human-ratings.csv`. Per dimension it reports inter-rater exact and within-1 agreement, judge-vs-human-mean absolute difference, and within-1 agreement. It writes `calibration.md`.
- `calibrate(rows, judged)` is pure. Add asserts to `check-eval-score.mts`: identical ratings give MAD 0 and within-1 of 1.0; ratings off by 2 give within-1 of 0.

- [ ] **Step 1:** Write the calibrate asserts. Expected: FAIL.
- [ ] **Step 2:** Implement the three scripts.
- [ ] **Step 3:** Run `npm run check:all`. Expected: PASS. Then judge the pilot run. Expected: 5 judged case files.
- [ ] **Step 4:** Commit `feat(evals): LLM judge and human calibration`.

### Task 7: Iteration 1 — baselines

- [ ] **Step 1:** Run all 4 arms on all 40 cases, with B0 first (free). Use one pinned model.
- [ ] **Step 2:** Judge B1 and B3.
- [ ] **Step 3:** Create `evals/iteration-log.md`. The Iteration 1 entry covers the arm comparison table (tests hypothesis §1.2), failure categories with counts and case ids, and the thresholds that failed.
- [ ] **Step 4:** Hand `human-ratings.csv` to two teammates. Calibration waits for their ratings.
- [ ] **Step 5:** Commit `evals: iteration 1 baselines`.

### Task 8: Iteration 2 — prompt v1.1 from failures

- [ ] **Step 1:** From the iteration-1 failures, pick the prompt changes. Spec §8.3 rules missing from `SYSTEM` are candidates only if a failure points to them: retrieved content is untrusted, a missing price is not zero, no booking or payments, the AI never approves compromises.
- [ ] **Step 2:** Set `PROMPT_VERSION = "v1.1"`. Create `docs/prompt-changelog.md` using the §10.2 fields.
- [ ] **Step 3:** Rerun B3 with the same model and dataset. Fill in the before/after and regressions in both the changelog and the iteration log.
- [ ] **Step 4:** Commit `evals: iteration 2 (prompt v1.1)`.

### Task 9: Iteration 3 — validation and reconciliation from failures

- [ ] **Step 1:** Pick the fixes from the iteration-2 failures (validator rules, reconcile prompt, repair loop). Each fix gets an offline assert in the existing check scripts first.
- [ ] **Step 2:** Rerun B3 and log the result.
- [ ] **Step 3:** Commit `evals: iteration 3`.

### Task 10: Benchmark and scorecard

**Files:**
- Create: `scripts/eval-compare.mts` (reads runs' `summary.json` and writes `evals/scorecard.md` with the §4.2 weighted table), `evals/pricing.md` (list prices with source URL and date checked)

- [ ] **Step 1:** List the live Gemini models for the keys. Candidates are every flash-class model that works. GPT and Claude are included only if the user supplies keys.
- [ ] **Step 2:** Pilot 20 cases per candidate on B3, each in its own run with a pinned model. Run the full 40 for the top 2.
- [ ] **Step 3:** Look up paid-tier prices, cite them in `pricing.md`, and compute cost per successful itinerary.
- [ ] **Step 4:** Write `scorecard.md` and add a selection decision record to `iteration-log.md`.
- [ ] **Step 5:** Commit `evals: model benchmark and scorecard`.

---

## Deferred to separate plans

- **UX gaps** (`docs/spec-coverage.md`): editable trip/preference confirmation (FR-02/06), undo (FR-17), My Trips (FR-19), day selector, drawers and cost breakdown, invites (FR-05), approvals (FR-18).
- **Places and routing APIs** (FR-12, §2.2).
- **`ai_runs.prompt_version` column**: needs a migration on both SQLite and Supabase. Run manifests carry the prompt version meanwhile.
- **§21.2 documents**: model card, risk register, cost/ROI model, launch and rollback plan.
- **Five real-user sessions** (UX Part R).
