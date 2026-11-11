# Golden dataset changelog

## golden-v1 (2026-11-11)

- 40 cases across 5 destinations (Manali, Goa, Jaipur, Rishikesh, Munnar), 8 each.
- Categories 8/7/8/7/5/5, as in spec §12.2.
- Includes 3 code-mixed Hinglish inputs (goa-02 and others), 5 adversarial cases (prompt injection, destination change, prompt extraction, an impossible demand), and 5 revision cases.
- **All labels are `draft`**, written by Claude. A teammate must review them before release evaluation; record each review as a change entry here and set `label_status: "reviewed"`.
- Rules: once frozen, don't rewrite cases to favour a model (§12.4). Corrections bump the version (golden-v1.1), with a reason.
