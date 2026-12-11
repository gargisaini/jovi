import {
  callGeoapify,
  geocodeUrl,
  placesUrl,
  type GeoapifyFeature,
  type GeoapifyResponse,
} from "./_shared/geoapify.js";
import { json } from "./_shared/secrets.js";
import { pickBestMatch } from "./_shared/nameMatch.js";
import { isSamePlace, limitChains } from "./_shared/placeName.js";

/**
 * Place discovery proxy.
 *
 * The browser never talks to Geoapify directly — it calls here, and the key is
 * attached server-side. Three operations, matching the three candidate sources
 * the M4 evidence justified:
 *
 *   geocode  — free text to one located place (also verifies a proposed name)
 *   places   — category search, used for cafés and restaurants where OSM
 *              tagging is reliable
 *   resolve  — a batch of names to located places, dropping anything that does
 *              not resolve inside the destination radius
 */

const MAX_NAMES = 30;
const DEST_RADIUS_M = 60_000;

function key(): string {
  const k = process.env["GEOAPIFY_KEY"];
  if (!k) throw new Error("GEOAPIFY_KEY is not configured");
  return k;
}

export interface ResolvedPlace {
  /** The name that was asked for, when this came from a batch resolve. The
   *  resolved name often differs ("Kempty Falls" resolves to "Kempty
   *  waterfall"), so the caller needs this to match a place back to its
   *  request. */
  query?: string;
  name: string;
  lat: number;
  lon: number;
  address?: string;
  categories?: string[];
  openingHours?: string;
  website?: string;
  sourceId?: string;
}

function toPlaces(res: GeoapifyResponse, fallbackName?: string): ResolvedPlace[] {
  const out: ResolvedPlace[] = [];
  for (const feature of res.features ?? []) {
    const place = featureToPlace(feature, fallbackName);
    if (place) out.push(place);
  }
  return out;
}

function toPlace(res: GeoapifyResponse, fallbackName?: string): ResolvedPlace | null {
  return toPlaces(res, fallbackName)[0] ?? null;
}

function featureToPlace(
  feature: GeoapifyFeature,
  fallbackName?: string,
): ResolvedPlace | null {
  const p = feature.properties;
  if (!p || typeof p.lat !== "number" || typeof p.lon !== "number") return null;

  const name = p.name ?? fallbackName ?? p.address_line1;
  if (!name) return null;

  return {
    name,
    lat: p.lat,
    lon: p.lon,
    ...(p.formatted ? { address: p.formatted } : {}),
    ...(p.categories ? { categories: p.categories } : {}),
    ...(p.opening_hours ? { openingHours: p.opening_hours } : {}),
    ...(p.website ? { website: p.website } : {}),
    ...(p.place_id ? { sourceId: p.place_id } : {}),
  };
}

function metresBetween(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.sqrt(h));
}

export async function handleGeocode(text: string): Promise<Response> {
  if (!text.trim()) return json({ ok: false, reason: "Empty query" }, 400);
  const res = await callGeoapify(geocodeUrl(text, key()));
  const place = toPlace(res);
  return json(place ? { ok: true, place } : { ok: false, reason: "No match" });
}

export async function handlePlaces(
  categories: string,
  lat: number,
  lon: number,
  radiusM: number,
  limit: number,
): Promise<Response> {
  const res = await callGeoapify(
    placesUrl(categories, { lat, lon }, radiusM, limit, key()),
  );

  const places: ResolvedPlace[] = [];

  for (const feature of res.features ?? []) {
    const place = featureToPlace(feature);
    if (!place) continue;
    /** Geoapify returns the same venue more than once for multi-tagged POIs,
     *  and sometimes spelled differently ("Cafe" / "Café"). Collapse by name
     *  and proximity, so a chain's separate branches still both show. */
    if (places.some((kept) => isSamePlace(kept, place))) continue;
    places.push(place);
  }

  /** Geoapify orders by proximity, so the first outlet of a chain is the
   *  nearest one — which is the one worth keeping. */
  return json({ ok: true, places: limitChains(places) });
}

/**
 * Verifies a batch of proposed names against the geocoder.
 *
 * This is the guard that stops a proposed name becoming an invented place: a
 * name that does not resolve, or resolves outside the destination radius, is
 * dropped and reported. The caller gets back only places that exist and are
 * actually near the destination.
 */
export async function handleResolve(
  names: string[],
  centre: { lat: number; lon: number },
): Promise<Response> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, MAX_NAMES);
  const apiKey = key();

  const settled = await Promise.allSettled(
    unique.map(async (name) => {
      // Ask for several candidates so the right one can be chosen by name,
      // not merely by proximity.
      const res = await callGeoapify(geocodeUrl(name, apiKey, centre, 5));
      return { name, place: pickBestMatch(name, toPlaces(res, name)) };
    }),
  );

  if (settled.length > 0 && settled.every((r) => r.status === "rejected")) {
    const failed = settled[0];
    if (failed?.status === "rejected") throw failed.reason;
  }

  const places: ResolvedPlace[] = [];
  const rejected: { name: string; reason: string }[] = [];

  for (const [i, outcome] of settled.entries()) {
    const requested = unique[i] ?? "";
    if (outcome.status === "rejected") {
      rejected.push({ name: requested, reason: "lookup failed" });
      continue;
    }
    const { place } = outcome.value;
    if (!place) {
      rejected.push({ name: requested, reason: "no confident match" });
      continue;
    }
    place.query = requested;
    const distance = metresBetween(centre, place);
    if (distance > DEST_RADIUS_M) {
      rejected.push({ name: requested, reason: `${Math.round(distance / 1000)} km away` });
      continue;
    }
    places.push(place);
  }

  return json({ ok: true, places, rejected });
}

export { metresBetween, DEST_RADIUS_M, MAX_NAMES };


/** Route matrix. Geoapify prices this as
 *  `max(sources,targets) × min(sources,targets,10)`, so a 13-stop matrix is
 *  130 credits of 3,000/day. The caller sends the shortlist, never every
 *  candidate, and the client caches the result. */
export async function handleMatrix(
  nodes: { id: string; lat: number; lon: number }[],
  mode: string,
): Promise<Response> {
  if (nodes.length < 2 || nodes.length > 20) {
    return json({ ok: false, reason: "Between 2 and 20 nodes required" }, 400);
  }

  const travelMode = mode === "public" ? "transit" : mode === "walk_taxi" ? "walk" : "drive";
  const points = nodes.map((n) => ({ location: [n.lon, n.lat] }));

  const res = await fetch(
    `https://api.geoapify.com/v1/routematrix?apiKey=${encodeURIComponent(key())}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: travelMode, sources: points, targets: points }),
    },
  );

  if (!res.ok) {
    return json({ ok: false, reason: `Geoapify matrix responded ${res.status}` }, 502);
  }

  const body = (await res.json()) as {
    sources_to_targets?: { source_index: number; target_index: number; time?: number; distance?: number }[][];
  };

  const matrix: Record<string, Record<string, { min: number; km: number; source: "api" }>> = {};
  for (const node of nodes) matrix[node.id] = {};

  for (const row of body.sources_to_targets ?? []) {
    for (const cell of row) {
      const from = nodes[cell.source_index];
      const to = nodes[cell.target_index];
      if (!from || !to || cell.time === undefined || cell.distance === undefined) continue;
      matrix[from.id]![to.id] = {
        min: Math.max(from.id === to.id ? 0 : 1, Math.round(cell.time / 60)),
        km: Math.round((cell.distance / 1000) * 10) / 10,
        source: "api",
      };
    }
  }

  return json({ ok: true, matrix });
}
