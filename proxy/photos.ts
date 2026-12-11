import { json } from "./_shared/secrets.js";
import { nameOverlap, hasDistinctiveMatch } from "./_shared/nameMatch.js";

/**
 * Photographs of places, from Wikimedia.
 *
 * Free and keyless, and the pictures are of the actual place rather than
 * stock standing in for it. Coverage is landmarks only: of twelve real JOVI
 * places tested, seven had a photo and no café had one.
 *
 * Wikipedia search returns something for almost any query, which is the
 * danger. "Dylan's Cafe Shillong" returned the article "Deaths in January
 * 2022". So a result is accepted only when the page title genuinely matches
 * the place asked for — the same guard that stopped "Kempty Falls" resolving
 * to a health centre.
 */

const ENDPOINT = "https://en.wikipedia.org/w/api.php";
const UA = "JOVI/0.1 (group trip planning; https://github.com/DeeptiKoranga/iterinary_aifeature)";

/** Wikimedia rate-limits anonymous callers hard — HTTP 429 after roughly ten
 *  rapid requests. Callers must cache; this only paces a single batch. */
const GAP_MS = 350;
const MAX_NAMES = 12;
const MIN_TITLE_MATCH = 0.5;

export interface PlacePhoto {
  query: string;
  url: string;
  pageTitle: string;
  attribution: string;
}

interface WikiPage {
  title?: string;
  thumbnail?: { source?: string };
}

async function search(name: string): Promise<WikiPage | null> {
  const u = new URL(ENDPOINT);
  for (const [k, v] of Object.entries({
    action: "query",
    generator: "search",
    gsrsearch: name,
    gsrlimit: "1",
    prop: "pageimages",
    piprop: "thumbnail",
    pithumbsize: "900",
    format: "json",
    origin: "*",
  })) {
    u.searchParams.set(k, v);
  }

  const res = await fetch(u, { headers: { "user-agent": UA } });
  if (!res.ok) return null;

  const body = (await res.json()) as { query?: { pages?: Record<string, WikiPage> } };
  return Object.values(body.query?.pages ?? {})[0] ?? null;
}

/**
 * Whether this page is really about the place we asked for.
 *
 * Rejects an unrelated article, and also rejects the town standing in for a
 * place inside it: "Lal Tibba" returned the Mussoorie page, whose photo is of
 * the town, not the viewpoint.
 */
export function titleMatches(query: string, title: string): boolean {
  return nameOverlap(query, title) >= MIN_TITLE_MATCH && hasDistinctiveMatch(query, title);
}

export async function handlePhotos(names: string[]): Promise<Response> {
  const unique = [...new Set(names.map((n) => n.trim()).filter(Boolean))].slice(0, MAX_NAMES);
  const photos: PlacePhoto[] = [];
  const missing: string[] = [];

  for (const name of unique) {
    try {
      const page = await search(name);
      const url = page?.thumbnail?.source;
      const title = page?.title;

      if (url && title && titleMatches(name, title)) {
        photos.push({
          query: name,
          url,
          pageTitle: title,
          attribution: `${title} · Wikimedia`,
        });
      } else {
        missing.push(name);
      }
    } catch {
      missing.push(name);
    }

    await new Promise((r) => setTimeout(r, GAP_MS));
  }

  return json({ ok: true, photos, missing });
}
