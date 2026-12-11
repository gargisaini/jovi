import { handleGeocode, handlePlaces, handleResolve, handleMatrix } from "./places.js";
import { handleAi, type AiRequest } from "./ai.js";
import { handleCafePhoto } from "./cafePhotos.js";
import { handlePhotos } from "./photos.js";
import { json } from "./_shared/secrets.js";

/**
 * One router, two homes.
 *
 * In development a Vite plugin mounts this on the dev server. In production
 * the host's function runtime calls the same function. Either way the request
 * is a standard Request and the key is read from the server environment, so
 * nothing here changes when a deployment target is finally chosen.
 */
export async function route(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "");

  try {
    if (path === "/health") {
      return json({
        ok: true,
        geoapifyConfigured: Boolean(process.env["GEOAPIFY_KEY"]),
        geminiConfigured: Boolean(process.env["GEMINI_API_KEY"]),
        makeExtractConfigured: Boolean(process.env["MAKE_EXTRACT_WEBHOOK_URL"]),
      });
    }

    if (path === "/geocode") {
      return await handleGeocode(url.searchParams.get("text") ?? "");
    }

    if (path === "/places") {
      const lat = Number(url.searchParams.get("lat"));
      const lon = Number(url.searchParams.get("lon"));
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        return json({ ok: false, reason: "lat and lon are required" }, 400);
      }
      return await handlePlaces(
        url.searchParams.get("categories") ?? "catering.cafe",
        lat,
        lon,
        Number(url.searchParams.get("radius") ?? 12000),
        Number(url.searchParams.get("limit") ?? 20),
      );
    }

    if (path === "/resolve" && req.method === "POST") {
      const body = (await req.json()) as { names?: unknown; lat?: unknown; lon?: unknown };
      const names = Array.isArray(body.names)
        ? body.names.filter((n): n is string => typeof n === "string")
        : [];
      const lat = Number(body.lat);
      const lon = Number(body.lon);
      if (names.length === 0 || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        return json({ ok: false, reason: "names, lat and lon are required" }, 400);
      }
      return await handleResolve(names, { lat, lon });
    }

    if (path === "/matrix" && req.method === "POST") {
      const body = (await req.json()) as { nodes?: unknown; mode?: unknown };
      const nodes = Array.isArray(body.nodes)
        ? body.nodes.filter(
            (n): n is { id: string; lat: number; lon: number } =>
              typeof n === "object" &&
              n !== null &&
              typeof (n as { id?: unknown }).id === "string" &&
              Number.isFinite((n as { lat?: unknown }).lat) &&
              Number.isFinite((n as { lon?: unknown }).lon),
          )
        : [];
      return await handleMatrix(nodes, typeof body.mode === "string" ? body.mode : "cab");
    }

    if (path === "/cafe-photo" && req.method === "POST") {
      const body = await req.json().catch(() => null) as { name?: unknown; lat?: unknown; lon?: unknown } | null;
      if (!body || typeof body.name !== "string" || !body.name.trim() || body.name.length > 120 ||
          typeof body.lat !== "number" || !Number.isFinite(body.lat) || Math.abs(body.lat) > 90 ||
          typeof body.lon !== "number" || !Number.isFinite(body.lon) || Math.abs(body.lon) > 180) {
        return json({ ok: false, reason: "A place name and valid coordinates are required" }, 400);
      }
      return await handleCafePhoto(body.name.trim(), body.lat, body.lon);
    }

    if (path === "/photos" && req.method === "POST") {
      const body = (await req.json()) as { names?: unknown };
      const names = Array.isArray(body.names)
        ? body.names.filter((n): n is string => typeof n === "string")
        : [];
      if (names.length === 0) return json({ ok: false, reason: "names are required" }, 400);
      return await handlePhotos(names);
    }

    if (path === "/ai" && req.method === "POST") {
      const body = (await req.json()) as Partial<AiRequest>;
      if (
        (body.task !== "extract" && body.task !== "recommend") ||
        typeof body.systemInstruction !== "string" ||
        typeof body.input !== "string" ||
        typeof body.promptVersion !== "string" ||
        body.schema === undefined
      ) {
        return json({ ok: false, reason: "task, systemInstruction, input, schema and promptVersion are required" }, 400);
      }
      return await handleAi({
        task: body.task,
        systemInstruction: body.systemInstruction,
        input: body.input,
        schema: body.schema,
        promptVersion: body.promptVersion,
        ...(body.model ? { model: body.model } : {}),
      });
    }

    return json({ ok: false, reason: "Not found" }, 404);
  } catch (err) {
    // The message may name Geoapify but never carries the key or the URL.
    const reason = err instanceof Error ? err.message : "Unexpected error";
    console.error("[proxy]", reason);
    return json({ ok: false, reason }, 502);
  }
}
