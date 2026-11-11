import { GoogleGenAI } from "@google/genai";
import type { z } from "zod";
import { RoamlyAIError, type Provider, type GroundedResult, type StructuredResult } from "./types";
import { zodToGemini } from "./schema";
import type { Tier } from "../tasks";
import { Keyring, keysFromEnv, SHORT_COOLDOWN_MS, type Purpose } from "./keyring";

/**
 * Free-tier quota is metered PER MODEL, not per account. When one model's daily
 * allowance is gone the next still answers, so the adapter walks a chain rather
 * than failing the run. Order: most capable first, cheapest last.
 */
const parse = (v: string | undefined, fallback: string) =>
  (v || fallback).split(",").map((m) => m.trim()).filter(Boolean);

/**
 * One chain per capability tier (spec §5.1). Within a tier the chain exists
 * because free-tier quota is metered per model -- when one is spent the next
 * still answers. Cheapest capable model first for `light`, strongest first for
 * `reasoning`.
 */
export const GEMINI_TIERS: Record<Tier, string[]> = {
  light: parse(process.env.GEMINI_LIGHT, "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.5-flash"),
  standard: parse(process.env.GEMINI_STANDARD, "gemini-3.5-flash,gemini-3.6-flash,gemini-3.5-flash-lite"),
  reasoning: parse(process.env.GEMINI_REASONING, "gemini-3.6-flash,gemini-3.5-flash,gemini-3.5-flash-lite"),
};

export const GEMINI_MODEL_CHAIN = GEMINI_TIERS.standard;
export const DEFAULT_GEMINI_MODEL = process.env.GEMINI_MODEL || GEMINI_TIERS.standard[0];

function classify(err: unknown): RoamlyAIError {
  const msg = err instanceof Error ? err.message : String(err);
  const lower = msg.toLowerCase();
  if (lower.includes("api key") || lower.includes("unauthenticated") || lower.includes("permission"))
    return new RoamlyAIError("no_credentials", "The Google AI Studio key was rejected.");
  if (lower.includes("quota") || lower.includes("rate") || lower.includes("429") || lower.includes("resource_exhausted"))
    return new RoamlyAIError(
      "rate_limited",
      "Gemini's free tier rate limit was hit. Wait a moment and try again.",
    );
  if (lower.includes("safety") || lower.includes("blocked"))
    return new RoamlyAIError("model_refused", "The model declined this request.");
  return new RoamlyAIError("upstream", msg);
}

/**
 * Walks the (model x key) grid for a purpose. Free-tier quota is metered per
 * model AND per account, so a spent combination is recorded on the keyring and
 * the next one is tried. Anything that is not a quota problem fails fast.
 */
export async function overGrid<T>(
  keyring: Keyring,
  chain: string[],
  purpose: Purpose,
  fn: (model: string, apiKey: string) => Promise<T>,
): Promise<{ result: T; model: string; keyLabel: string }> {
  let last: unknown;
  let attempted = false;
  for (const model of chain) {
    // Cooldowns are per (key, model): a key spent on one model still serves the next.
    const scope = `${purpose}:${model}` as const;
    const keys = keyring.available(scope);
    if (keys.length === 0) continue;
    attempted = true;
    for (const { key, label } of keys) {
      try {
        const result = await fn(model, key);
        keyring.markUsed(key);
        return { result, model, keyLabel: label };
      } catch (err) {
        last = err;
        const e = err instanceof RoamlyAIError ? err : classify(err);
        if (e.kind !== "rate_limited") throw e;
        // Google names the quota it hit. A per-minute limit clears in seconds;
        // only a daily one is worth the long cooldown.
        const daily = /PerDay/i.test(err instanceof Error ? err.message : String(err));
        keyring.markExhausted(key, scope, daily ? undefined : SHORT_COOLDOWN_MS);
      }
    }
  }
  // Nothing was even tried: every credential is already on cooldown for this
  // purpose. Say so, rather than throwing classify(undefined) -- which produced
  // the useless "upstream: undefined" that masked a quota problem as a bug.
  if (!attempted) {
    throw new RoamlyAIError(
      "rate_limited",
      `Every available credential is rate limited for ${purpose}. Add another ` +
        `key via GEMINI_API_KEYS, or wait for the quota to reset.`,
    );
  }
  throw last instanceof RoamlyAIError ? last : classify(last);
}

export function geminiProvider(model = DEFAULT_GEMINI_MODEL): Provider {
  const keys = keysFromEnv();
  if (keys.length === 0) {
    throw new RoamlyAIError("no_credentials", "No Gemini API key is set.");
  }
  const keyring = new Keyring(keys);
  // One client per credential, built once and reused.
  const clients = new Map<string, GoogleGenAI>();
  const clientFor = (apiKey: string) => {
    let c = clients.get(apiKey);
    if (!c) { c = new GoogleGenAI({ apiKey }); clients.set(apiKey, c); }
    return c;
  };
  const chainFor = (tier: Tier = "standard") => {
    const t = GEMINI_TIERS[tier] ?? GEMINI_TIERS.standard;
    // Evals need one model per tier; a spent tier must stop the run, not switch model.
    if (process.env.GEMINI_STRICT_TIERS === "true") return t;
    // Every model stays reachable as a last resort, so a spent tier still runs.
    const all = [...new Set([...t, ...GEMINI_TIERS.standard, ...GEMINI_TIERS.light])];
    return all;
  };

  return {
    name: "gemini",
    model,

    async structured<S extends z.ZodType>(opts: {
      schema: S;
      system: string;
      user: string;
      maxTokens?: number;
      tier?: Tier;
      lowVariability?: boolean;
    }): Promise<StructuredResult<z.infer<S>>> {
      try {
        const { result: res, model: used } = await overGrid(keyring, chainFor(opts.tier), "model", (m, k) =>
          clientFor(k).models.generateContent({
            model: m,
            contents: opts.user,
            config: {
              systemInstruction: opts.system,
              responseMimeType: "application/json",
              responseSchema: zodToGemini(opts.schema),
              maxOutputTokens: opts.maxTokens ?? 16000,
              // §11.2 -- low variability for extraction tasks.
              ...(opts.lowVariability ? { temperature: 0 } : {}),
            },
          }),
        );

        const text = res.text;
        if (!text) {
          throw new RoamlyAIError("invalid_output", "The model returned no output.");
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(text);
        } catch {
          throw new RoamlyAIError("invalid_output", "The model returned text that was not valid JSON.");
        }

        // The schema is enforced on our side too -- a provider's "structured
        // output" guarantee is not something we take on trust.
        const result = opts.schema.safeParse(parsedJson);
        if (!result.success) {
          throw new RoamlyAIError(
            "invalid_output",
            `The model's output did not match the expected shape: ${result.error.issues
              .slice(0, 3)
              .map((i) => `${i.path.join(".")} ${i.message}`)
              .join("; ")}`,
          );
        }

        return {
          value: result.data,
          model: used,
          usage: {
            inputTokens: res.usageMetadata?.promptTokenCount,
            outputTokens: res.usageMetadata?.candidatesTokenCount,
          },
        };
      } catch (err) {
        throw err instanceof RoamlyAIError ? err : classify(err);
      }
    },

    async grounded(opts: {
      system: string;
      user: string;
      maxTokens?: number;
      tier?: Tier;
    }): Promise<GroundedResult> {
      // Gemini cannot combine googleSearch with responseSchema, which is why
      // research is split into this evidence call and a separate synthesis
      // call that produces the structured records.
      try {
        const { result: res, model: used } = await overGrid(keyring, chainFor(opts.tier), "grounding", (m, k) =>
          clientFor(k).models.generateContent({
            model: m,
            contents: opts.user,
            config: {
              systemInstruction: opts.system,
              tools: [{ googleSearch: {} }],
              maxOutputTokens: opts.maxTokens ?? 16000,
            },
          }),
        );

        const sources: GroundedResult["sources"] = [];
        const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        for (const c of chunks) {
          if (c.web?.uri) sources.push({ url: c.web.uri, title: c.web.title ?? null });
        }

        return {
          model: used,
          text: res.text ?? "",
          sources,
          grounded: sources.length > 0,
          usage: {
            inputTokens: res.usageMetadata?.promptTokenCount,
            outputTokens: res.usageMetadata?.candidatesTokenCount,
          },
        };
      } catch (err) {
        const e = err instanceof RoamlyAIError ? err : classify(err);
        // Google Search grounding carries its own daily free-tier quota,
        // separate from the model's. When it is gone we do NOT fail the trip --
        // we fall back to the model's own knowledge and tell the caller it is
        // ungrounded, so every resulting activity is marked unverified.
        //
        // This degrades on ANY grounding failure, not only a rate limit.
        // Grounding is an enhancement: losing it should cost verification, not
        // the whole research step. Gating this on rate_limited alone meant a
        // retry -- by which point the quota was already marked spent -- threw a
        // different error class and skipped the fallback entirely.
        if (e.kind === "no_credentials" || e.kind === "model_refused") throw e;

        const { result: res, model: used2 } = await overGrid(keyring, chainFor(opts.tier), "model", (m, k) =>
          clientFor(k).models.generateContent({
          model: m,
          contents:
            opts.user +
            "\n\nNOTE: web search is unavailable. Answer from your own knowledge only, " +
            "and state plainly that none of it has been verified against a source.",
          config: {
            systemInstruction: opts.system,
            maxOutputTokens: opts.maxTokens ?? 16000,
          },
          }),
        );

        return {
          model: used2,
          text: res.text ?? "",
          sources: [],
          grounded: false,
          usage: {
            inputTokens: res.usageMetadata?.promptTokenCount,
            outputTokens: res.usageMetadata?.candidatesTokenCount,
          },
        };
      }
    },
  };
}
