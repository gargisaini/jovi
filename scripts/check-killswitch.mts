/**
 * Spec §19.4: AI generation can be switched off while saved trips stay intact.
 * Offline: the guard must fire before any provider or network call.
 * Run: npx tsx scripts/check-killswitch.mts
 */
import { z } from "zod";

process.env.ROAMLY_AI_DISABLED = "true";
const { callStructured, callGrounded, RoamlyAIError } = await import("../src/lib/llm");
const { fail } = await import("../src/lib/http");

let pass = 0, failures = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { failures++; console.log(`  FAIL ${name} ${detail}`); }
}

console.log("\nkill switch");
let err: unknown = null;
try {
  await callStructured({ task: "extract_trip", tripId: null, schema: z.object({}), system: "", user: "" });
} catch (e) { err = e; }
check("callStructured refuses with kind 'disabled'",
  err instanceof RoamlyAIError && err.kind === "disabled", String(err));

let gErr: unknown = null;
try {
  await callGrounded({ task: "research_retrieve", tripId: null, system: "", user: "" });
} catch (e) { gErr = e; }
check("callGrounded refuses with kind 'disabled'",
  gErr instanceof RoamlyAIError && gErr.kind === "disabled", String(gErr));

check("a disabled error maps to HTTP 503", err !== null && fail(err).status === 503);

console.log(`\n${pass} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
