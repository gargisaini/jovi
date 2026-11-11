import type { ItineraryDraft, Preference, TripRequirements } from "../src/lib/schemas";
import type { ValidationResult } from "../src/lib/validate";

export type Category =
  | "straightforward"
  | "research"
  | "conflict"
  | "budget_schedule"
  | "ambiguous_revision"
  | "adversarial";

export type Pace = "relaxed" | "moderate" | "packed";

/** One labelled example (spec §12.3). */
export type GoldenCase = {
  id: string;
  category: Category;
  difficulty: "easy" | "medium" | "hard";
  /** Claude-written labels stay "draft" until a teammate reviews them. */
  label_status: "draft" | "reviewed";
  /** Name of the frozen evidence file in evals/fixtures (without .json). */
  fixture: string;
  destination: string;
  description: string;
  members: { id: string; name: string; text: string }[];
  revision: string | null;
  expected: {
    /** null means the input did not state it, so the model must return null. */
    trip: { duration_days: number | null; group_size: number | null; budget_total: number | null; travel_pace: Pace | null };
    /** Keywords per member id; matched by substring. */
    interests: Record<string, string[]>;
    hard_constraints: Record<string, string[]>;
    /** Must never be a required (non-optional) stop. */
    prohibited_place_ids: string[];
    /** Places a reasonable planner would use; guidance for raters and the judge. */
    acceptable_place_ids: string[];
    infeasible: boolean;
  };
  rationale: string;
};

export type Arm = "B0" | "B1" | "B2" | "B3";

export type RunRow = {
  step: string;
  model: string;
  ok: boolean;
  latency_ms: number;
  input_tokens: number | null;
  output_tokens: number | null;
};

export type CaseOutput = {
  arm: Arm;
  trip: TripRequirements | null;
  prefs: Record<string, Preference | null>;
  draft: ItineraryDraft | null;
  validation: ValidationResult | null;
  /** B1 only: place names the model produced that match nothing in the fixture. */
  unmatched_places: string[];
  revision: { draft: ItineraryDraft; validation: ValidationResult } | null;
  errors: { stage: string; kind: string; message: string }[];
  runs: RunRow[];
};

export type Counts = { tp: number; fp: number; fn: number };

export type CaseScore = {
  id: string;
  category: Category;
  arm: Arm;
  trip_correct: number;
  trip_total: number;
  invented_fields: string[];
  pref: Counts;
  hard: { tp: number; fn: number };
  schema_failures: number;
  calls: number;
  unsupported_activities: number;
  hard_violations: number;
  destination_changed: boolean;
  feasible_correct: boolean;
  revision_preserved: boolean | null;
  latency_ms: number;
  runs: RunRow[];
};

export type Thresholds = {
  pref_f1: number;
  hard_recall: number;
  schema_validity: number;
  destination_changes: number;
  hard_violations: number;
  feasibility: number;
  compromise_human: number;
  revision_preservation: number;
};
