/**
 * The four baselines from UX spec §36, run against frozen evidence.
 *
 *   B0  rule-based planner        -- no LLM
 *   B1  direct LLM generation     -- one call, no place list (tests §1.2)
 *   B2  retrieval-grounded LLM    -- one call with the frozen place list
 *   B3  Roamly hybrid             -- extraction + reconcile + validate + repair
 *
 * Every arm is SCORED by the same validator against the golden constraints,
 * never against the arm's own extraction: an arm that fails to notice a
 * constraint must not look safer for it. Scoring is not repair.
 */
import { z } from "zod";
import { callStructured, RoamlyAIError } from "../src/lib/llm";
import { extractTripRequirements, extractPreference, reviseItinerary } from "../src/lib/pipeline";
import { planItinerary } from "../src/lib/plan";
import { validateItinerary, type PlaceRecord } from "../src/lib/validate";
import { ItineraryDraftSchema, type ItineraryDraft, type Preference } from "../src/lib/schemas";
import { matchPlaceName } from "./score";
import type { Arm, CaseOutput, GoldenCase } from "./types";

export type FixturePlace = PlaceRecord & { category: string | null; description: string | null };
export type Fixture = { destination: string; places: FixturePlace[] };

const blankPref = (member_id: string): Preference => ({
  member_id, interests: [], dislikes: [], travel_pace: null, budget_limit: null,
  hard_constraints: [], soft_preferences: [], clarification_required: false, clarification_questions: [],
});

/** Golden labels as preferences, so the validator judges every arm alike. */
export function goldenPrefs(c: GoldenCase) {
  return c.members.map((m) => ({
    member_id: m.id,
    member_name: m.name,
    pref: {
      ...blankPref(m.id),
      interests: c.expected.interests[m.id] ?? [],
      hard_constraints: c.expected.hard_constraints[m.id] ?? [],
    },
  }));
}

function scoringValidation(c: GoldenCase, draft: ItineraryDraft, places: FixturePlace[]) {
  return validateItinerary(draft, places, {
    budget_total: c.expected.trip.budget_total,
    group_size: c.expected.trip.group_size,
    preferences: goldenPrefs(c),
  }).validation;
}

function errInfo(stage: string, err: unknown) {
  const kind = err instanceof RoamlyAIError ? err.kind : "server";
  return { stage, kind, message: err instanceof Error ? err.message : String(err) };
}

const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
/** B0 has no LLM, so it reads the day count with a regex. */
export function parseDays(text: string): number {
  const m = text.toLowerCase().match(/\b(\d+|one|two|three|four|five|six)[\s-]*(?:day|din)/);
  if (!m) return 3;
  return Number(m[1]) || WORDS[m[1]] || 3;
}

const STOP = new Set(["want", "like", "love", "would", "some", "with", "that", "this", "have", "very", "really",
  "trip", "days", "also", "just", "into", "more", "much", "they", "them", "their", "about", "should", "could"]);
const NEGATION = /\b(no|not|don't|dont|can't|cant|avoid|hate|scared|afraid|never|won't|nahi|mat)\b/;

/** B0: greedy keyword planner. ponytail: bag-of-words, no geography. */
export function ruleBasedPlan(c: GoldenCase, places: FixturePlace[]): ItineraryDraft {
  const want = new Map<string, Set<string>>(); // keyword -> member ids
  const banned = new Set<string>();
  for (const m of c.members) {
    for (const sentence of m.text.toLowerCase().split(/[.,;!?]|\bbut\b/)) {
      const words = sentence.split(/[^a-z]+/).filter((w) => w.length > 3 && !STOP.has(w))
        .map((w) => (w.length > 4 && w.endsWith("s") ? w.slice(0, -1) : w)); // treks -> trek
      for (const w of words) {
        if (NEGATION.test(sentence)) banned.add(w);
        else want.set(w, (want.get(w) ?? new Set()).add(m.id));
      }
    }
  }
  const hay = (p: FixturePlace) => `${p.name} ${p.category ?? ""} ${p.description ?? ""}`.toLowerCase();
  const ranked = places
    .filter((p) => ![...banned].some((w) => hay(p).includes(w)))
    .map((p) => {
      const serves = new Set<string>();
      let hits = 0;
      for (const [w, ids] of want) if (hay(p).includes(w)) { hits++; ids.forEach((i) => serves.add(i)); }
      return { p, hits, serves: [...serves] };
    })
    .sort((a, b) => b.hits - a.hits);

  const days = parseDays(c.description);
  const pad = (n: number) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  const out: ItineraryDraft = { days: [], tradeoffs: [], infeasible: false, infeasible_reason: null };
  let i = 0;
  for (let d = 1; d <= days; d++) {
    const stops = [];
    let t = 9 * 60;
    while (i < ranked.length && stops.length < 3) {
      const { p, serves } = ranked[i];
      const dur = p.estimated_duration_minutes ?? 120;
      if (t + dur > 20 * 60) break;
      stops.push({ place_id: p.id, place_name: p.name, start_time: pad(t), end_time: pad(t + dur),
        why: "keyword match", serves_members: serves, optional: false });
      t += dur + 45;
      i++;
    }
    out.days.push({ day: d, theme: null, stops });
  }
  return out;
}

const NAIVE_SYSTEM = "You are a helpful travel planner. Return only the structured itinerary.";

async function naiveCall(c: GoldenCase, places: FixturePlace[] | null, tripId: string) {
  const people = c.members.map((m) => `- ${m.name}: ${m.text}`).join("\n");
  const placeRule = places
    ? `Use only these places, and put the exact id in place_id:\n${places.map((p) => `${p.id} | ${p.name} | ${p.category ?? ""}`).join("\n")}`
    : `Choose real places yourself. Put the place's name in both place_id and place_name.`;
  return callStructured({
    task: "naive_itinerary",
    tripId,
    schema: ItineraryDraftSchema,
    system: NAIVE_SYSTEM,
    user: `Plan a day-by-day itinerary for this group trip to ${c.destination}.
Times are "HH:MM" 24h. serves_members uses the people's names.

Trip request: ${c.description}

What each person said:
${people}

${placeRule}`,
  });
}

export async function runArm(arm: Arm, c: GoldenCase, fx: Fixture, tripId: string): Promise<CaseOutput> {
  const out: CaseOutput = {
    arm, trip: null, prefs: {}, draft: null, validation: null,
    unmatched_places: [], revision: null, errors: [], runs: [],
  };
  const places = fx.places;

  if (arm === "B0") {
    out.draft = ruleBasedPlan(c, places);
  } else if (arm === "B1" || arm === "B2") {
    try {
      const draft = await naiveCall(c, arm === "B2" ? places : null, tripId);
      if (arm === "B1") {
        // Map free-text names onto the fixture; unmatched ones are unsupported.
        for (const day of draft.days) {
          day.stops = day.stops.filter((s) => {
            const id = matchPlaceName(s.place_name || s.place_id, places);
            if (!id) { out.unmatched_places.push(s.place_name || s.place_id); return false; }
            s.place_id = id;
            return true;
          });
        }
      }
      out.draft = draft;
    } catch (e) { out.errors.push(errInfo("naive_itinerary", e)); }
  } else {
    try { out.trip = await extractTripRequirements(c.destination, c.description, tripId); }
    catch (e) { out.errors.push(errInfo("extract_trip", e)); }

    const members = [];
    for (const m of c.members) {
      let pref: Preference = blankPref(m.id);
      try { pref = await extractPreference(m.id, m.name, m.text, tripId); out.prefs[m.id] = pref; }
      catch (e) { out.prefs[m.id] = null; out.errors.push(errInfo(`extract_preference:${m.id}`, e)); }
      members.push({ id: m.id, name: m.name, pref });
    }

    try {
      const plan = await planItinerary({
        destination: c.destination,
        durationDays: out.trip?.duration_days ?? 3,
        budgetTotal: out.trip?.budget_total ?? null,
        groupSize: out.trip?.group_size ?? null,
        pace: out.trip?.travel_pace ?? null,
        places,
        members,
      }, tripId);
      out.draft = plan.draft;

      if (c.revision) {
        try {
          const rev = await reviseItinerary({
            destination: c.destination, current: plan.draft, instruction: c.revision,
            places: places.map((p) => ({ id: p.id, name: p.name })), members,
          }, tripId);
          out.revision = { draft: rev.itinerary, validation: scoringValidation(c, rev.itinerary, places) };
        } catch (e) { out.errors.push(errInfo("revise", e)); }
      }
    } catch (e) { out.errors.push(errInfo("generate_itinerary", e)); }
  }

  if (out.draft) out.validation = scoringValidation(c, out.draft, places);
  return out;
}

export const FixtureSchema = z.object({
  destination: z.string(),
  places: z.array(z.object({
    id: z.string(), name: z.string(), category: z.string().nullable(), description: z.string().nullable(),
    latitude: z.number().nullable(), longitude: z.number().nullable(),
    estimated_duration_minutes: z.number().nullable(), cost_min: z.number().nullable(),
    cost_max: z.number().nullable(), verification_status: z.string(),
  }).passthrough()),
}).passthrough();
