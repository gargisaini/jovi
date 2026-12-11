import { route } from "../proxy/router.js";

/** Vercel entry. vercel.json rewrites /api/<path> to /api?__path=<path>;
 *  rebuild the original URL so the shared router sees what the dev server sees. */
async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("__path") ?? "";
  url.searchParams.delete("__path");
  url.pathname = `/api/${path}`;
  const body = req.method === "POST" ? await req.text() : undefined;
  return route(new Request(url, { method: req.method, headers: req.headers, body }));
}

export const GET = handler;
export const POST = handler;
