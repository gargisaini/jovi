import type { Place } from "../types/place";

/** Fetching place photographs, and remembering them.
 *
 *  Wikimedia rate-limits anonymous callers after roughly ten rapid requests,
 *  so photos are fetched once per set of places and then cached with them.
 *  Nothing here is on a render path.
 */

export interface PlacePhoto {
  query: string;
  url: string;
  attribution: string;
}

export async function fetchPhotos(
  names: string[],
  fetchImpl: typeof fetch = fetch,
): Promise<Map<string, PlacePhoto>> {
  const byName = new Map<string, PlacePhoto>();
  if (names.length === 0) return byName;

  try {
    const res = await fetchImpl("/api/photos", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ names }),
    });
    const body = (await res.json()) as { ok?: boolean; photos?: PlacePhoto[] };
    for (const photo of body.photos ?? []) {
      byName.set(photo.query.toLowerCase(), photo);
    }
  } catch {
    // No photos is a normal state, not an error. Cards fall back to their
    // category placeholder.
  }

  return byName;
}

/** Adds landmark photos from Wikipedia; cafe cards search Commons on demand. */
export async function withPhotos(
  places: Place[],
  fetchImpl: typeof fetch = fetch,
): Promise<Place[]> {
  const worthAsking = places.filter((p) => p.category !== "cafe");
  if (worthAsking.length === 0) return places;

  const photos = await fetchPhotos(
    worthAsking.map((p) => p.name),
    fetchImpl,
  );
  if (photos.size === 0) return places;

  return places.map((place) => {
    const photo = photos.get(place.name.toLowerCase());
    if (!photo) return place;
    return { ...place, photoUrl: photo.url, photoAttribution: photo.attribution };
  });
}


/** Cafe photos load on demand, including for previously saved trips. */
export interface CafePhoto {
  url: string;
  sourceUrl: string;
  author: string;
  license: string;
  licenseUrl: string;
}

export async function fetchCafePhoto(name: string, lat: number, lon: number, signal: AbortSignal): Promise<CafePhoto | null> {
  try {
    const response = await fetch("/api/cafe-photo", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, lat, lon }), signal, cache: "no-store",
    });
    if (!response.ok) return null;
    const body = await response.json() as { photo?: CafePhoto | null };
    return body.photo ?? null;
  } catch { return null; }
}


const REPRESENTATIVE_CAFES = [
  { url: `${import.meta.env.BASE_URL}images/cafe-representative.jpg`, sourceUrl: "https://commons.wikimedia.org/wiki/File:Cafe_interior_-_San_Francisco,_CA.jpg", author: "Daderot" },
  { url: `${import.meta.env.BASE_URL}images/cafe-representative-2.jpg`, sourceUrl: "https://commons.wikimedia.org/wiki/File:Interior_of_Kitchen_Cafe_2025-01-29.jpg", author: "Andy Li" },
  { url: `${import.meta.env.BASE_URL}images/cafe-representative-3.jpg`, sourceUrl: "https://commons.wikimedia.org/wiki/File:W00158.jpg", author: "O.Mustafin" },
  { url: `${import.meta.env.BASE_URL}images/cafe-representative-4.jpg`, sourceUrl: "https://commons.wikimedia.org/wiki/File:Cafe_in_Paris_-_001.jpg", author: "Nicolas Vigier" },
];

/** A venue keeps the same representative photo across filters and reloads. */
export function representativeCafePhoto(seed: string): CafePhoto {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  return { ...REPRESENTATIVE_CAFES[hash % REPRESENTATIVE_CAFES.length]!, license: "CC0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/" };
}
