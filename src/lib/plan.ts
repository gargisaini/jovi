import { reconcile, generateItinerary, reviseItinerary } from "./pipeline";
import {
  validateItinerary,
  type PlaceRecord,
  type ValidatedItinerary,
  type ValidationResult,
} from "./validate";
import type { ItineraryDraft, Preference, Reconciliation } from "./schemas";

export type PlanInput = {
  destination: string;
  durationDays: number;
  budgetTotal: number | null;
  groupSize: number | null;
  pace: string | null;
  places: (PlaceRecord & { category?: string | null })[];
  members: { id: string; name: string; pref: Preference }[];
};

export type PlanResult = {
  draft: ItineraryDraft;
  itinerary: ValidatedItinerary;
  validation: ValidationResult;
  reconciliation: Reconciliation | null;
  repairAttempted: boolean;
};

/**
 * Steps 6-9 of the pipeline: reconcile, generate, validate, repair once.
 * Shared by the itinerary route and the eval runner so evals measure exactly
 * the code users run (UX spec §36).
 */
export async function planItinerary(input: PlanInput, tripId: string | null): Promise<PlanResult> {
  const { members } = input;

  // Step 6 -- reconcile the group before planning.
  let reconciliation: Reconciliation | null = null;
  try {
    reconciliation = await reconcile(members, tripId);
  } catch {
    // Reconciliation is advisory; planning still proceeds without it.
    reconciliation = null;
  }

  const placeArgs = input.places.map((p) => ({
    id: p.id, name: p.name, category: p.category ?? null,
    duration: p.estimated_duration_minutes, costMin: p.cost_min, costMax: p.cost_max,
  }));

  let draft: ItineraryDraft = await generateItinerary(
    {
      destination: input.destination,
      durationDays: input.durationDays,
      places: placeArgs,
      members,
      reconciliation,
      budgetTotal: input.budgetTotal,
      groupSize: input.groupSize,
      pace: input.pace,
    },
    tripId,
  );

  const validateOpts = {
    budget_total: input.budgetTotal,
    group_size: input.groupSize,
    preferences: members.map((m) => ({ member_id: m.id, member_name: m.name, pref: m.pref })),
  };
  let { itinerary, validation } = validateItinerary(draft, input.places, validateOpts);

  // Step 8 of the scheduling algorithm: repair an infeasible schedule once by
  // handing the model the deterministic failures it has to fix. If the repair
  // still does not validate, we surface the infeasibility rather than hide it.
  let repairAttempted = false;
  if (validation.validation_status === "infeasible" && !draft.infeasible) {
    repairAttempted = true;
    const blocking = validation.issues.filter((i) => i.severity === "blocking");
    try {
      const repair = await reviseItinerary(
        {
          destination: input.destination,
          current: draft,
          instruction:
            "The schedule failed validation. Fix exactly these problems and change nothing else:\n" +
            blocking.map((b) => `- ${b.message}`).join("\n") +
            "\nIf a problem cannot be fixed with the available places, say so in cannot_satisfy.",
          places: input.places.map((p) => ({ id: p.id, name: p.name })),
          members,
        },
        tripId,
      );
      const rev = validateItinerary(repair.itinerary, input.places, validateOpts);
      // Keep the repair only if it is genuinely better.
      if (rev.validation.issues.filter((i) => i.severity === "blocking").length < blocking.length) {
        draft = repair.itinerary;
        itinerary = rev.itinerary;
        validation = rev.validation;
      }
    } catch {
      // Repair is best-effort.
    }
  }

  return { draft, itinerary, validation, reconciliation, repairAttempted };
}
