import { Keyring } from "../src/lib/providers/keyring";
let pass = 0, fail = 0;
const ck = (n: string, c: boolean, d = "") =>
  c ? (pass++, console.log(`  ok   ${n}`)) : (fail++, console.log(`  FAIL ${n} ${d}`));

let clock = 1_000_000;
const now = () => clock;

console.log("\nbasics");
const r = new Keyring(["a", "b", "c"], 60_000, now);
ck("three keys registered", r.size === 3);
ck("duplicates collapse", new Keyring(["a", "a", "b"], 1, now).size === 2);
ck("all available initially", r.available("model").length === 3);
ck("labels never leak key material",
   r.status().every((s) => !["a","b","c"].includes(s.label)), JSON.stringify(r.status()));

console.log("\nexhaustion is per purpose");
r.markExhausted("a", "grounding");
ck("'a' is gone for grounding", !r.available("grounding").some((k) => k.key === "a"));
ck("'a' still works for plain model calls", r.available("model").some((k) => k.key === "a"),
   "grounding has its own daily cap, so one must not disable the other");

console.log("\nrotation spreads load");
const r2 = new Keyring(["a", "b", "c"], 60_000, now);
r2.markUsed("a");
ck("next request starts at 'b'", r2.available("model")[0].key === "b");

console.log("\ncooldown expiry");
const r3 = new Keyring(["a", "b"], 60_000, now);
r3.markExhausted("a", "model");
ck("exhausted key is skipped", r3.available("model").length === 1);
clock += 61_000;
ck("and returns once the cooldown lapses", r3.available("model").length === 2);

console.log("\nexhausted everywhere");
const r4 = new Keyring(["a"], 60_000, now);
r4.markExhausted("a", "model");
ck("no keys available is an empty list, not a throw", r4.available("model").length === 0);

let threw = false;
try { new Keyring([], 1, now); } catch { threw = true; }
ck("an empty keyring is rejected at construction", threw);



// --- overGrid: how the provider walks (model x key) for a purpose ----------
const { overGrid } = await import("../src/lib/providers/gemini");
const { RoamlyAIError } = await import("../src/lib/providers/types");

const rateLimit = () => {
  throw new RoamlyAIError("rate_limited", "quota");
};

console.log("\noverGrid: exhaustion reporting (regression)");
{
  const kr = new Keyring(["a"], 60_000, now);
  kr.markExhausted("a", "model");
  let err: any;
  try {
    await overGrid(kr, ["m1", "m2"], "model", async () => "never");
  } catch (e) { err = e; }
  // Before the fix this threw classify(undefined) -> "upstream: undefined",
  // which hid a spent quota behind a meaningless error and stopped retries.
  ck("exhausted-before-start is reported as rate_limited", err?.kind === "rate_limited", String(err?.kind));
  ck("and the message names the cause",
     /rate limited for model/i.test(String(err?.message)), String(err?.message));
  ck("message is never the string 'undefined'", String(err?.message) !== "undefined");
}

console.log("\noverGrid: walks models then gives up");
{
  const kr = new Keyring(["a"], 60_000, now);
  let calls = 0;
  let err: any;
  try {
    await overGrid(kr, ["m1", "m2", "m3"], "model", async () => { calls++; rateLimit(); });
  } catch (e) { err = e; }
  // Quota is per model AND per key: a key spent on m1 still has m2 and m3.
  // (This used to assert calls === 1, which encoded a key-wide lockout.)
  ck("a key spent on one model is still tried on the next", calls === 3, `calls=${calls}`);
  ck("and surfaces rate_limited", err?.kind === "rate_limited", String(err?.kind));
}

console.log("\noverGrid: cooldown is per (key, model) -- regression");
{
  let t = 0;
  const clock = () => t;
  const kr = new Keyring(["a"], 15 * 60_000, clock);
  const daily = () => { throw new Error("429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel-FreeTier"); };
  const out = await overGrid(kr, ["m1", "m2"], "model", async (m) => (m === "m1" ? daily() : "ok-from-m2"));
  ck("a key spent on m1 answers on m2", out.result === "ok-from-m2" && out.model === "m2", JSON.stringify(out));

  let err: any;
  try { await overGrid(kr, ["m1"], "model", async () => "never"); } catch (e) { err = e; }
  ck("the same key stays cooled down for m1", err?.kind === "rate_limited", String(err?.kind));
  const again = await overGrid(kr, ["m2"], "model", async () => "m2-still-fine");
  ck("but is not locked out of m2", again.result === "m2-still-fine");
}

console.log("\noverGrid: per-minute limits cool down briefly, daily ones for long");
{
  let t = 0;
  const clock = () => t;
  const kr = new Keyring(["a"], 15 * 60_000, clock);
  const perMinute = () => { throw new Error("429 RESOURCE_EXHAUSTED GenerateRequestsPerMinutePerProjectPerModel-FreeTier"); };
  const daily = () => { throw new Error("429 RESOURCE_EXHAUSTED GenerateRequestsPerDayPerProjectPerModel-FreeTier"); };
  try { await overGrid(kr, ["m1"], "model", async () => perMinute()); } catch { /* expected */ }
  try { await overGrid(kr, ["m2"], "model", async () => daily()); } catch { /* expected */ }
  t = 61_000;
  ck("a per-minute limit is retried after a minute", kr.available("model:m1").length === 1);
  ck("a daily limit is not", kr.available("model:m2").length === 0);
}

console.log("\noverGrid: succeeds on a later key");
{
  const kr = new Keyring(["a", "b"], 60_000, now);
  const out = await overGrid(kr, ["m1"], "model", async (_m, k) => {
    if (k === "a") rateLimit();
    return "ok-from-b";
  });
  ck("falls through to the second credential", out.result === "ok-from-b", String(out.result));
  ck("and reports which key answered", out.keyLabel === "key2", out.keyLabel);
}

console.log("\noverGrid: a non-quota error fails fast");
{
  const kr = new Keyring(["a", "b"], 60_000, now);
  let calls = 0;
  let err: any;
  try {
    await overGrid(kr, ["m1"], "model", async () => {
      calls++;
      throw new RoamlyAIError("model_refused", "declined");
    });
  } catch (e) { err = e; }
  ck("it does not burn other credentials", calls === 1, `calls=${calls}`);
  ck("and preserves the original kind", err?.kind === "model_refused", String(err?.kind));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
