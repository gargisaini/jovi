/**
 * Credential rotation, as its own module (spec §7.3: each concern separately
 * debuggable and replaceable; §22-23: credentials stay server-side).
 *
 * Free-tier quota is metered per account AND per model, and web-search
 * grounding carries its own separate daily cap. A keyring lets several free
 * accounts back one pipeline: when a key is exhausted for a given purpose it is
 * put on cooldown and the next key takes over.
 *
 * This module knows nothing about Gemini, HTTP or prompts. It is a scheduler
 * over opaque credential strings, which is what makes it unit-testable with no
 * network and swappable for any provider.
 */

export type Purpose = "model" | "grounding";

/**
 * What a cooldown applies to: a purpose, optionally narrowed to one model
 * ("model:gemini-3.5-flash"). Quota is metered per key AND per model, so a key
 * spent on one model must stay usable on the others.
 */
export type Scope = Purpose | `${Purpose}:${string}`;

type KeyState = {
  key: string;
  label: string;
  /** Epoch ms until which this key is considered spent, per scope. */
  cooldownUntil: Record<string, number>;
};

/** A spent daily quota is not worth retrying for a long while. */
export const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;
/** A per-minute limit clears quickly; locking the key for 15 minutes wastes it. */
export const SHORT_COOLDOWN_MS = 60 * 1000;

export class Keyring {
  private states: KeyState[];
  private cursor = 0;

  constructor(
    keys: string[],
    private cooldownMs: number = DEFAULT_COOLDOWN_MS,
    private now: () => number = Date.now,
  ) {
    const unique = [...new Set(keys.map((k) => k.trim()).filter(Boolean))];
    if (unique.length === 0) throw new Error("Keyring needs at least one key.");
    this.states = unique.map((key, i) => ({
      key,
      // Never log or expose a key; a label is what appears in telemetry.
      label: `key${i + 1}`,
      cooldownUntil: {},
    }));
  }

  get size(): number {
    return this.states.length;
  }

  /**
   * Keys currently usable for `purpose`, starting after the last one handed
   * out, so load spreads instead of hammering the first key.
   */
  available(scope: Scope): { key: string; label: string }[] {
    const t = this.now();
    const ordered = [
      ...this.states.slice(this.cursor),
      ...this.states.slice(0, this.cursor),
    ];
    // A purpose-wide cooldown ("model") still covers every model under it.
    const parent = scope.split(":")[0];
    return ordered
      .filter((s) => (s.cooldownUntil[scope] ?? 0) <= t && (s.cooldownUntil[parent] ?? 0) <= t)
      .map((s) => ({ key: s.key, label: s.label }));
  }

  /** Marks a key as spent for a scope, so later calls skip it. */
  markExhausted(key: string, scope: Scope, ms: number = this.cooldownMs): void {
    const s = this.states.find((x) => x.key === key);
    if (!s) return;
    s.cooldownUntil[scope] = this.now() + ms;
    this.cursor = (this.states.indexOf(s) + 1) % this.states.length;
  }

  /** Records a success so the next request starts at the following key. */
  markUsed(key: string): void {
    const i = this.states.findIndex((x) => x.key === key);
    if (i >= 0) this.cursor = (i + 1) % this.states.length;
  }

  /** Telemetry-safe snapshot. Never includes key material. */
  status(): { label: string; model: boolean; grounding: boolean }[] {
    const t = this.now();
    // A purpose counts as available while at least one of its scopes is not cooling down.
    const free = (s: KeyState, p: Purpose) =>
      !Object.entries(s.cooldownUntil).some(([k, until]) => (k === p || k.startsWith(`${p}:`)) && until > t);
    return this.states.map((s) => ({
      label: s.label,
      model: free(s, "model"),
      grounding: free(s, "grounding"),
    }));
  }
}

/** Reads keys from env: GEMINI_API_KEY plus optional comma-separated GEMINI_API_KEYS. */
export function keysFromEnv(): string[] {
  const single = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  const many = process.env.GEMINI_API_KEYS || "";
  return [single, ...many.split(",")].map((k) => k.trim()).filter(Boolean);
}
