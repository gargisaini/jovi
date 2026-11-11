# Iteration log (spec §22)

## Pre-iteration findings (pilot + first it1-b3 attempt, 11 Nov 2026)

- **Model fallback contaminated the run.** The first it1-b3 attempt finished 40/40, but in 31 cases
  reconcile and/or generate_itinerary were answered by `gemini-3.5-flash-lite` (27 reconcile, 31 generate) or
  `gemini-3.5-flash` (2 reconcile) after the pinned models ran out of daily quota. The provider's
  last-resort fallback hid this: no call failed. Fix: `GEMINI_STRICT_TIERS=true` (default in eval scripts),
  so a spent model stops the run and it resumes the next day. The attempt was discarded.
- **Validator over-charged optional stops** (pilot ris-06): one member's optional paramotoring was
  multiplied by group size (24000 reported, 10500 real). Fixed in `validate.ts`, regression in
  `scripts/check-validate.mts`. It is fixed before Iteration 1, so all iterations use the same validator.

## Iteration 1: baseline (pending, rerun on commit fa93551 once quota resets)
