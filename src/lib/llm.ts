import type { z } from "zod";
import { TASKS, type TaskName } from "./tasks";
import { store, uid, now } from "./store";
import { RoamlyAIError, type Provider } from "./providers/types";
import { geminiProvider, DEFAULT_GEMINI_MODEL } from "./providers/gemini";
import { anthropicProvider, DEFAULT_ANTHROPIC_MODEL } from "./providers/anthropic";

export { RoamlyAIError };
export type { AIErrorKind } from "./providers/types";

/** ADR: one provider for prototype v0, chosen by env var, swapped without code changes. */
export const PROVIDER_NAME = (process.env.LLM_PROVIDER || "gemini").toLowerCase();

export const MODEL =
  PROVIDER_NAME === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : DEFAULT_GEMINI_MODEL;

let _provider: Provider | null = null;
function provider(): Provider {
  if (_provider) return _provider;
  _provider = PROVIDER_NAME === "anthropic" ? anthropicProvider() : geminiProvider();
  return _provider;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Spec §19.4 kill switch. Read per call so flipping the env var needs no redeploy of code. */
function assertEnabled() {
  if (process.env.ROAMLY_AI_DISABLED === "true") {
    throw new RoamlyAIError(
      "disabled",
      "AI planning is temporarily turned off. Your saved trips are unaffected.",
    );
  }
}

/**
 * Free-tier quotas are per-minute as well as per-day, so a transient 429/503
 * is worth retrying. A genuinely exhausted daily quota fails fast after these
 * attempts rather than hanging the request.
 */
const BACKOFF_MS = [2000, 5000, 10000, 20000];

function isTransient(err: unknown): boolean {
  const kind = err instanceof RoamlyAIError ? err.kind : "upstream";
  if (kind === "rate_limited") return true;
  if (kind !== "upstream") return false;
  // Free-tier capacity wobbles minute to minute; 503/UNAVAILABLE is worth waiting out.
  const m = String(err instanceof Error ? err.message : err);
  return /503|UNAVAILABLE|high demand|overloaded|500|502|504|ECONNRESET|ETIMEDOUT/i.test(m);
}

async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let last: unknown;
  for (let i = 0; i <= BACKOFF_MS.length; i++) {
    try {
      return await fn();
    } catch (err) {
      last = err;
      if (!isTransient(err) || i === BACKOFF_MS.length) break;
      await sleep(BACKOFF_MS[i]);
    }
  }
  throw last;
}

function logRun(args: {
  tripId: string | null;
  step: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs: number;
  ok: boolean;
  error?: string;
}) {
  // Telemetry must never break or delay the request path: fire and forget.
  void store()
    .query(
      `INSERT INTO ai_runs
         (id, trip_id, step, model, input_tokens, output_tokens, latency_ms, ok, error, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      [
        uid("run"),
        args.tripId,
        args.step,
        `${PROVIDER_NAME}:${args.model ?? MODEL}`,
        args.inputTokens ?? null,
        args.outputTokens ?? null,
        args.latencyMs,
        args.ok ? 1 : 0,
        args.error ?? null,
        now(),
      ],
    )
    .catch(() => {});
}

export async function callStructured<S extends z.ZodType>(opts: {
  /** Named pipeline task. Its tier, token budget, variability and escalation
   *  policy come from the registry in tasks.ts (spec §5.1, §5.4, §11.2-11.3). */
  task: TaskName;
  tripId: string | null;
  schema: S;
  system: string;
  user: string;
  /** Overrides the registry's token budget for this call only. */
  maxTokens?: number;
}): Promise<z.infer<S>> {
  assertEnabled();
  const spec = TASKS[opts.task];
  const started = Date.now();

  const run = async (tier: typeof spec.tier) =>
    withRetry(() =>
      provider().structured({
        schema: opts.schema,
        system: opts.system,
        user: opts.user,
        maxTokens: opts.maxTokens ?? spec.maxTokens,
        tier,
        lowVariability: spec.lowVariability,
      }),
    );

  try {
    let out;
    try {
      out = await run(spec.tier);
    } catch (err) {
      // §5.4 -- escalate when the response fails schema validation, once, and
      // only to the tier the registry names. Bounded by retry and cost limits.
      const kind = err instanceof RoamlyAIError ? err.kind : "upstream";
      if (kind !== "invalid_output" || !spec.escalateTo) throw err;
      logRun({
        tripId: opts.tripId, step: `${opts.task}:escalate`,
        latencyMs: Date.now() - started, ok: false,
        error: `schema failure on ${spec.tier}, escalating to ${spec.escalateTo}`,
      });
      out = await run(spec.escalateTo);
    }

    logRun({
      tripId: opts.tripId, step: opts.task, model: out.model,
      inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens,
      latencyMs: Date.now() - started, ok: true,
    });
    return out.value;
  } catch (err) {
    const e = err instanceof RoamlyAIError ? err : new RoamlyAIError("upstream", String(err));
    logRun({
      tripId: opts.tripId, step: opts.task, latencyMs: Date.now() - started,
      ok: false, error: `${e.kind}: ${e.message}`,
    });
    throw e;
  }
}

export type GroundedResult = {
  text: string;
  sources: { url: string | null; title: string | null }[];
  grounded: boolean;
};

export async function callGrounded(opts: {
  task: TaskName;
  tripId: string | null;
  system: string;
  user: string;
  maxTokens?: number;
}): Promise<GroundedResult> {
  assertEnabled();
  const spec = TASKS[opts.task];
  const started = Date.now();
  try {
    const out = await withRetry(() =>
      provider().grounded({
        system: opts.system,
        user: opts.user,
        maxTokens: opts.maxTokens ?? spec.maxTokens,
        tier: spec.tier,
      }),
    );
    logRun({
      tripId: opts.tripId, step: opts.task, model: out.model,
      inputTokens: out.usage.inputTokens, outputTokens: out.usage.outputTokens,
      latencyMs: Date.now() - started, ok: true,
    });
    return { text: out.text, sources: out.sources, grounded: out.grounded };
  } catch (err) {
    const e = err instanceof RoamlyAIError ? err : new RoamlyAIError("upstream", String(err));
    logRun({
      tripId: opts.tripId, step: opts.task, latencyMs: Date.now() - started,
      ok: false, error: `${e.kind}: ${e.message}`,
    });
    throw e;
  }
}
