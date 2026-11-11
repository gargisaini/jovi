import type { ItineraryDraft, Preference } from "./schemas";
import { estimateTravelMinutes, toMinutes } from "./geo";

export type PlaceRecord = {
  id: string;
  name: string;
  category?: string | null;
  description?: string | null;
  latitude: number | null;
  longitude: number | null;
  cost_min: number | null;
  cost_max: number | null;
  estimated_duration_minutes: number | null;
  verification_status: string;
};

export type ValidatedStop = {
  place_id: string;
  place_name: string;
  start_time: string;
  end_time: string;
  why: string;
  optional: boolean;
  serves_members: string[];
  duration_minutes: number;
  travel_minutes_from_previous: number | null;
  travel_is_estimate: boolean;
  cost_min: number | null;
  cost_max: number | null;
  cost_known: boolean;
  verification_status: string;
};

export type ValidationIssue = {
  code:
    | "overlap"
    | "travel_impossible"
    | "over_budget"
    | "hard_constraint"
    | "day_too_long"
    | "unknown_place"
    | "duplicate_stop"
    | "member_unserved";
  severity: "blocking" | "warning";
  message: string;
  day?: number;
};

export type ValidationResult = {
  validation_status: "ok" | "needs_verification" | "infeasible";
  issues: ValidationIssue[];
  known_cost_min: number;
  known_cost_max: number;
  unpriced_item_count: number;
  has_unpriced_items: boolean;
  budget_total: number | null;
  /** Share of group members who get at least one stop matching their interests. */
  coverage_by_member: Record<string, number>;
  least_served_member: string | null;
  unresolved_constraints: string[];
};

export type ValidatedItinerary = {
  days: {
    day: number;
    theme: string | null;
    stops: ValidatedStop[];
    day_known_cost_min: number;
    day_known_cost_max: number;
    day_end_time: string;
  }[];
  tradeoffs: string[];
};

const DAY_END_LIMIT = toMinutes("22:00");

/**
 * Deterministic sanity check on extracted trip requirements.
 *
 * Found in production on the very first live run: given "4 days in march" with
 * no date, the model returned start_date "2025-03-01" -- invented, and twenty
 * months in the past -- while simultaneously listing "What is the exact start
 * date in March?" as a clarification it still needed.
 *
 * A trip cannot start before today. The rule is cheap, certain, and belongs
 * here rather than in a prompt, because asking a model to be honest about its
 * own guessing is not a control.
 */
export function sanitiseTripDates<
  T extends { start_date: string | null; clarification_required: string[] },
>(req: T, today = new Date()): T {
  if (!req.start_date) return req;

  const parsed = new Date(`${req.start_date}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    return {
      ...req,
      start_date: null,
      clarification_required: [...new Set([...req.clarification_required, "Trip start date"])],
    };
  }

  const midnightToday = new Date(
    Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()),
  );
  if (parsed.getTime() < midnightToday.getTime()) {
    return {
      ...req,
      start_date: null,
      clarification_required: [
        ...new Set([...req.clarification_required, "Trip start date"]),
      ],
    };
  }
  return req;
}

/**
 * The deterministic half of the system. Costs, clock arithmetic, travel
 * feasibility, budget and fairness are computed here in plain TypeScript --
 * never taken from the model's output. The spec's architecture principle:
 * "AI generates proposals. Rules validate objective constraints."
 */
export function validateItinerary(
  draft: ItineraryDraft,
  places: PlaceRecord[],
  opts: {
    budget_total: number | null;
    group_size: number | null;
    preferences: { member_id: string; member_name: string; pref: Preference }[];
  },
): { itinerary: ValidatedItinerary; validation: ValidationResult } {
  const byId = new Map(places.map((p) => [p.id, p]));
  const issues: ValidationIssue[] = [];
  const unresolved: string[] = [];

  let knownMin = 0;
  let knownMax = 0;
  // Group total: a required stop is paid by everyone, an optional one only by
  // the members it serves (ris-06: one person's paramotoring is not x4).
  const groupSize = opts.group_size ?? 1;
  let groupMax = 0;
  let unpriced = 0;

  const servedMembers = new Set<string>();
  const memberHits: Record<string, number> = {};
  for (const { member_id } of opts.preferences) memberHits[member_id] = 0;

  const days: ValidatedItinerary["days"] = [];

  for (const day of draft.days) {
    const stops: ValidatedStop[] = [];
    let prev: PlaceRecord | null = null;
    let prevEnd: number | null = null;
    let dayMin = 0;
    let dayMax = 0;

    for (const stop of day.stops) {
      const place = byId.get(stop.place_id);
      if (!place) {
        issues.push({
          code: "unknown_place",
          severity: "blocking",
          message: `The plan refers to a place that is not in the researched list: "${stop.place_name}".`,
          day: day.day,
        });
        continue;
      }

      const start = toMinutes(stop.start_time);
      const end = toMinutes(stop.end_time);
      const duration = end - start;

      const travel = estimateTravelMinutes(
        prev && prev.latitude != null && prev.longitude != null
          ? { lat: prev.latitude, lon: prev.longitude }
          : null,
        place.latitude != null && place.longitude != null
          ? { lat: place.latitude, lon: place.longitude }
          : null,
      );

      if (prevEnd != null && start < prevEnd) {
        issues.push({
          code: "overlap",
          severity: "blocking",
          message: `Day ${day.day}: "${stop.place_name}" starts at ${stop.start_time}, before the previous stop ends.`,
          day: day.day,
        });
      } else if (prevEnd != null && travel != null && start < prevEnd + travel) {
        issues.push({
          code: "travel_impossible",
          severity: "blocking",
          message: `Day ${day.day}: only ${start - prevEnd} min between stops, but the hop to "${stop.place_name}" needs about ${travel} min.`,
          day: day.day,
        });
      }

      const costKnown = place.cost_min != null || place.cost_max != null;
      if (costKnown) {
        const lo = place.cost_min ?? place.cost_max ?? 0;
        const hi = place.cost_max ?? place.cost_min ?? 0;
        knownMin += lo;
        knownMax += hi;
        dayMin += lo;
        dayMax += hi;
        const payers = stop.optional && stop.serves_members.length
          ? Math.min(stop.serves_members.length, groupSize) : groupSize;
        groupMax += hi * payers;
      } else {
        unpriced += 1;
      }

      for (const m of stop.serves_members) {
        servedMembers.add(m);
        memberHits[m] = (memberHits[m] ?? 0) + 1;
      }

      stops.push({
        place_id: place.id,
        place_name: place.name,
        start_time: stop.start_time,
        end_time: stop.end_time,
        why: stop.why,
        optional: stop.optional,
        serves_members: stop.serves_members,
        duration_minutes: duration,
        travel_minutes_from_previous: travel,
        travel_is_estimate: travel != null,
        cost_min: place.cost_min,
        cost_max: place.cost_max,
        cost_known: costKnown,
        verification_status: place.verification_status,
      });

      prev = place;
      prevEnd = end;
    }

    if (prevEnd != null && prevEnd > DAY_END_LIMIT) {
      issues.push({
        code: "day_too_long",
        severity: "warning",
        message: `Day ${day.day} runs past 22:00.`,
        day: day.day,
      });
    }

    days.push({
      day: day.day,
      theme: day.theme,
      stops,
      day_known_cost_min: dayMin,
      day_known_cost_max: dayMax,
      day_end_time: prevEnd != null ? day.stops[day.stops.length - 1].end_time : "--:--",
    });
  }

  // A place scheduled twice across the trip is a planning error, not a feature.
  // Found in the first live run: the same monastery appeared on Day 1 and Day 2.
  const seen = new Map<string, number>();
  for (const d of days) {
    for (const st of d.stops) {
      const prevDay = seen.get(st.place_id);
      if (prevDay != null) {
        issues.push({
          code: "duplicate_stop",
          severity: "blocking",
          message: `"${st.place_name}" is scheduled twice (day ${prevDay} and day ${d.day}).`,
          day: d.day,
        });
      } else {
        seen.set(st.place_id, d.day);
      }
    }
  }

  if (opts.budget_total != null && groupMax > opts.budget_total) {
    issues.push({
      code: "over_budget",
      severity: "blocking",
      message: `Known costs already reach ${Math.round(groupMax)} against a budget of ${opts.budget_total}, and ${unpriced} item(s) still have no price.`,
    });
    unresolved.push("budget_total");
  }

  // Hard constraints are enforced, not merely penalised in scoring (spec PART M).
  //
  // We match against the RESEARCHED facts about a place (name, category,
  // description) and never against the model's own `why` justification. That
  // text is advocacy, not evidence: an earlier version scanned it and blocked a
  // plan because a stop was described as "flat grounds suitable for Priya's
  // knee injury" -- the word "injury" matched, though the sentence said the
  // opposite. Keyword matching cannot read negation, so it is pointed only at
  // neutral descriptive data.
  //
  // Stop-words are dropped so that a constraint like "no steep climbs due to
  // knee injury" matches on "steep"/"climbs", not on "knee" or "injury", which
  // describe the person rather than the activity.
  const CONSTRAINT_STOPWORDS = new Set([
    "due", "the", "and", "for", "with", "that", "this", "from", "because",
    "injury", "injured", "recovering", "cannot", "can't", "don't", "avoid",
    "no", "not", "any", "too", "very", "really", "my", "me",
  ]);
  for (const { member_id, member_name, pref } of opts.preferences) {
    for (const hc of pref.hard_constraints) {
      const words = hc
        .toLowerCase()
        .split(/[^a-z]+/)
        .filter((w) => w.length > 3 && !CONSTRAINT_STOPWORDS.has(w));
      if (words.length === 0) continue;

      const offending = days
        .flatMap((d) => d.stops)
        .find((s) => {
          if (s.optional) return false;
          const place = byId.get(s.place_id);
          const hay = `${s.place_name} ${place?.category ?? ""} ${place?.description ?? ""}`.toLowerCase();
          return words.some((w) => hay.includes(w));
        });

      if (offending) {
        issues.push({
          code: "hard_constraint",
          severity: "blocking",
          message: `${member_name} ruled out "${hc}", but required stop "${offending.place_name}" appears to involve it.`,
        });
        unresolved.push(hc);
      }
    }
    if ((memberHits[member_id] ?? 0) === 0) {
      issues.push({
        code: "member_unserved",
        severity: "warning",
        message: `${member_name} has no stop matched to their stated interests.`,
      });
    }
  }

  const totalStops = days.reduce((n, d) => n + d.stops.length, 0) || 1;
  const coverage: Record<string, number> = {};
  for (const { member_id } of opts.preferences) {
    coverage[member_id] = Number(((memberHits[member_id] ?? 0) / totalStops).toFixed(3));
  }
  const leastServed =
    opts.preferences.length > 0
      ? opts.preferences
          .map((p) => p.member_id)
          .sort((a, b) => (coverage[a] ?? 0) - (coverage[b] ?? 0))[0]
      : null;

  const blocking = issues.some((i) => i.severity === "blocking");
  const status: ValidationResult["validation_status"] = blocking
    ? "infeasible"
    : unpriced > 0 || days.some((d) => d.stops.some((s) => s.verification_status !== "verified"))
      ? "needs_verification"
      : "ok";

  return {
    itinerary: { days, tradeoffs: draft.tradeoffs },
    validation: {
      validation_status: status,
      issues,
      known_cost_min: Math.round(knownMin),
      known_cost_max: Math.round(knownMax),
      unpriced_item_count: unpriced,
      has_unpriced_items: unpriced > 0,
      budget_total: opts.budget_total,
      coverage_by_member: coverage,
      least_served_member: leastServed,
      unresolved_constraints: [...new Set(unresolved)],
    },
  };
}
