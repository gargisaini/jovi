import type { z } from "zod";
import type { Tier } from "../tasks";

export type AIErrorKind =
  | "no_credentials"
  | "rate_limited"
  | "model_refused"
  | "invalid_output"
  | "upstream"
  | "timeout"
  /** Spec §19.4 kill switch: ROAMLY_AI_DISABLED=true. */
  | "disabled";

export class RoamlyAIError extends Error {
  constructor(
    public kind: AIErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "RoamlyAIError";
  }
}

export type Usage = { inputTokens?: number; outputTokens?: number };

export type GroundedResult = {
  model: string;
  text: string;
  sources: { url: string | null; title: string | null }[];
  usage: Usage;
  /**
   * False when live web grounding was unavailable (quota, outage) and the text
   * came from the model's own knowledge instead. Callers MUST downgrade
   * verification accordingly -- this flag is the difference between a sourced
   * fact and a recollection.
   */
  grounded: boolean;
};

export type StructuredResult<T> = { value: T; usage: Usage; model: string };

/**
 * Every model call in Roamly goes through these two methods. Nothing above this
 * interface knows which vendor is answering, which is what made swapping
 * providers a 2-file change rather than a rewrite.
 */
export interface Provider {
  readonly name: string;
  readonly model: string;
  /** Constrained JSON. Used for every step whose output the app must parse. */
  structured<S extends z.ZodType>(opts: {
    schema: S;
    system: string;
    user: string;
    maxTokens?: number;
    /** Capability class the task needs (spec §5.1). */
    tier?: Tier;
    /** §11.2 -- low variability for extraction. */
    lowVariability?: boolean;
  }): Promise<StructuredResult<z.infer<S>>>;
  /** Web-grounded free text with real citations. Used for the research step. */
  grounded(opts: {
    system: string;
    user: string;
    maxTokens?: number;
    tier?: Tier;
  }): Promise<GroundedResult>;
}
