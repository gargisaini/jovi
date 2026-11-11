import fs from "node:fs";
import { execSync } from "node:child_process";

/**
 * Loads .env.local for eval scripts WITHOUT overriding variables already set,
 * so command-line pins (GEMINI_LIGHT=... npx tsx ...) win over the file.
 * Must run before the pipeline is imported: provider config is read at load.
 */
export function loadEnv(): void {
  if (fs.existsSync(".env.local")) {
    for (const line of fs.readFileSync(".env.local", "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && process.env[m[1]] === undefined && m[2] !== "") process.env[m[1]] = m[2];
    }
  }
  // Evals never write to the app database.
  process.env.ROAMLY_DATA_DIR ??= "evals/.data";
  // One model per tier: a spent model stops the run (resumable) instead of silently switching.
  process.env.GEMINI_STRICT_TIERS ??= "true";
}

export function gitSha(): string {
  try { return execSync("git rev-parse --short HEAD", { encoding: "utf8" }).trim(); }
  catch { return "unknown"; }
}

/** Model ids that actually answered for a given trip id, from ai_runs. */
export async function runsFor(tripId: string) {
  const { store } = await import("../src/lib/store");
  const rows = await store().query<{
    step: string; model: string; ok: number; latency_ms: number;
    input_tokens: number | null; output_tokens: number | null;
  }>(
    `SELECT step, model, ok, latency_ms, input_tokens, output_tokens
       FROM ai_runs WHERE trip_id = ? ORDER BY created_at`,
    [tripId],
  );
  return rows.map((r) => ({
    step: r.step, model: r.model, ok: Number(r.ok) === 1, latency_ms: Number(r.latency_ms ?? 0),
    input_tokens: r.input_tokens == null ? null : Number(r.input_tokens),
    output_tokens: r.output_tokens == null ? null : Number(r.output_tokens),
  }));
}
