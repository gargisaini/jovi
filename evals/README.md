# Roamly evaluations

Implements spec §12–14 and §22 (`docs/ai-tech-spec-v1.1.md`) and UX spec Part Q §36.
Plan: `docs/superpowers/plans/2026-11-11-roamly-evals.md`.

## Layout

| Path | What it is |
|---|---|
| `fixtures/<dest>.json` | Frozen research evidence per destination (spec §12.4). Never edited by hand; see `fixtures/NOTES.md`. |
| `golden/golden-v1.json` | 40 labelled cases, 8/7/8/7/5/5 by category. `label_status: "draft"` until a teammate reviews it. |
| `thresholds.json` | Release gates from spec §13.4. |
| `runs/<name>/` | One run of one arm: `manifest.json`, `cases/*.json` + readable `cases/*.md`, `summary.md`, `judge-summary.md`, `human-ratings.template.csv`, `calibration.md`. |
| `iteration-log.md` | The three documented iterations (spec §22). |
| `.data/` | The eval-only SQLite database (git-ignored). Evals never touch the app database. |

## The four arms (UX spec §36)

| Arm | What runs | Tests |
|---|---|---|
| B0 | Keyword planner, no LLM | Is AI worth it at all? |
| B1 | One LLM call, no place list | The "standalone LLM" of hypothesis §1.2 |
| B2 | One LLM call with the frozen place list | Value of retrieval alone |
| B3 | Roamly: extraction → reconcile → plan → validate → repair (`src/lib/plan.ts`, the same code the app runs) | The hybrid |

Every arm is scored by the same validator against the **golden** constraints, never against the arm's own extraction, so missing a constraint can't make an arm look safer.

## Running

```sh
# Offline checks (no API key needed)
npm run check:all

# One arm. Pin ONE model per tier. Eval scripts set GEMINI_STRICT_TIERS=true, so a spent
# model stops the run (resume later) instead of falling back to another model.
GEMINI_LIGHT=gemini-3.5-flash GEMINI_STANDARD=gemini-3.5-flash GEMINI_REASONING=gemini-3.5-flash \
  npx tsx scripts/eval.mts --arm B3 --run it1-b3

# Same command again resumes after a quota stop. Use --cases a,b or --limit n for pilots.

# Judge, pinned to a DIFFERENT model than the generator
GEMINI_REASONING=gemini-3.6-flash npx tsx scripts/eval-judge.mts --run it1-b3

# After two raters fill human-ratings.csv (copied from the template)
npx tsx scripts/eval-calibrate.mts --run it1-b3
```

## Iteration configuration (fixed for all iterations, so results compare)

Quota is metered per key and per model, so each tier is pinned to its **own** model. That's still one model per tier (a fair comparison) with roughly 3× the daily quota of pinning everything to one model.

| Tier | Model | Tasks |
|---|---|---|
| light | `gemini-3.5-flash-lite` | trip + preference extraction, revision |
| standard | `gemini-3.5-flash` | itinerary generation, B1/B2 naive call, research extraction |
| reasoning | `gemini-3.6-flash` | reconciliation |
| judge (separate run) | `gemini-3.7-flash` | LLM-as-judge, a different model from every generator |

```sh
export GEMINI_LIGHT=gemini-3.5-flash-lite GEMINI_STANDARD=gemini-3.5-flash GEMINI_REASONING=gemini-3.6-flash
npx tsx scripts/eval.mts --arm B3 --run it1-b3                                   # all 40
npx tsx scripts/eval.mts --arm B2 --run it1-b2 --cases @evals/golden/screen-v1.txt  # 20-case screen
npx tsx scripts/eval.mts --arm B1 --run it1-b1 --cases @evals/golden/screen-v1.txt
GEMINI_REASONING=gemini-3.7-flash npx tsx scripts/eval-judge.mts --run it1-b3
```

`screen-v1.txt` is a fixed 20-case screening subset (spec §14.3) with 4 straightforward, 3 research, 5 conflict, 4 budget/schedule and 4 adversarial cases. It has no revision cases, because B1 and B2 don't revise. B0 and B3 always run all 40.

## Decisions and known limits

- **TypeScript, not Python/pytest.** The UX spec suggests pytest; we use `tsx` scripts so evals call the production pipeline directly (UX spec §36: "the production AI pipeline should be callable from automated evaluation scripts").
- **Fixtures are ungrounded.** Gemini's Google-Search grounding returned 429 on every free-tier key (11 Nov 2026), so the frozen evidence comes from the model's own knowledge and is all `unverified`, without sources or coordinates. That holds the evidence constant across arms (what §14.2 needs), but research grounding (§13.4 "supported factual claims") cannot be measured until grounding is available. Without coordinates, the validator can't check travel feasibility between stops.
- **Keyword labels.** Preference and constraint labels are substring keywords (`evals/score.ts`), with no stemming or accent folding. Where a reviewed label disagrees with a reasonable extraction, fix the label or switch that metric to the judge.
- **Gemini only.** The benchmark covers the Gemini models reachable on the free tier; GPT and Claude candidates from §4.4 are out of scope by decision.
