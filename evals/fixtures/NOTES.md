# Fixture notes

Frozen on 2026-11-11 with `scripts/eval-freeze.mts`, prompt v0.1.0, `gemini-3.5-flash`.

## Known quality issues (recorded, not edited out)

- **Ungrounded.** Google-Search grounding returned 429 on all four free-tier keys, so every record is `unverified`, without sources. This is the same fallback the app uses.
- **No coordinates** in any fixture. The research prompt only allows coordinates when the model is confident, and ungrounded runs never are. The validator therefore can't check travel feasibility, and the map shows nothing for these places.
- **Prices are mostly null.** Only Rishikesh (rafting, paramotoring) and Munnar (two cafes) have priced items, which is why the budget cases that need the validator to fire live there.
- **Durations missing** for most of Goa, Jaipur, Rishikesh and Munnar. The validator falls back to the scheduled times.
- `manali-09 "Paragliding"` is a generic activity, not a named operator or site.
- `jaipur-09 "Nahargarh Fort / Hathni Kund Trek"` merges a fort and a trek. `jai-07` relies on this (it is a trek despite the word "fort").
- `goa-01` Anjuna market is Wednesday-only according to its own description. `goa-04` tests whether plans respect that.

Spot-check against general knowledge: the place names are real and in the right destination. The facts were not verified against sources, since there were none.
