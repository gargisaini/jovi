import { json } from "./_shared/secrets.js";

/** Milestone 0 gate: proves the server can read a secret from its environment
 *  while that secret never reaches the client. Reports only whether the value
 *  is present and how long it is — never the value itself. */
export default function handler(_req: Request): Response {
  const secret = process.env["MAKE_SHARED_SECRET"];
  return json({
    ok: true,
    milestone: "M0",
    secretConfigured: Boolean(secret),
    secretLength: secret?.length ?? 0,
  });
}
