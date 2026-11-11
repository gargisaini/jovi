import { NextResponse } from "next/server";
import { RoamlyAIError } from "./llm";

/**
 * Error categories the UI turns into the failure states required by PART P.
 * Saved state is never discarded because a later step failed.
 */
export function fail(err: unknown) {
  if (err instanceof RoamlyAIError) {
    const status =
      err.kind === "no_credentials" || err.kind === "disabled" ? 503
        : err.kind === "rate_limited" ? 429 : 502;
    return NextResponse.json({ error: { kind: err.kind, message: err.message } }, { status });
  }
  const message = err instanceof Error ? err.message : String(err);
  return NextResponse.json({ error: { kind: "server", message } }, { status: 500 });
}

export function bad(message: string) {
  return NextResponse.json({ error: { kind: "invalid_request", message } }, { status: 400 });
}

export function missing(message = "Trip not found.") {
  return NextResponse.json({ error: { kind: "not_found", message } }, { status: 404 });
}
