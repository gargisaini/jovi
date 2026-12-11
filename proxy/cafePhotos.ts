import { json } from "./_shared/secrets.js";
import { nameOverlap, hasDistinctiveMatch } from "./_shared/nameMatch.js";
import { metresApart, normaliseName } from "./_shared/placeName.js";

interface CommonsImage {
  thumburl?: string;
  descriptionurl?: string;
  mime?: string;
  extmetadata?: Record<string, { value?: string }>;
}

function safeUrl(value: string | undefined, hosts: string[]): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || !hosts.includes(url.hostname)) return undefined;
    url.protocol = "https:";
    return url.toString();
  } catch { return undefined; }
}

/** Commons attribution fields contain HTML; display them as text, never injected markup. */
function plainText(value: string): string {
  const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return value.replace(/<[^>]*>/g, "").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (whole, entity: string) => {
    if (!entity.startsWith("#")) return entities[entity.toLowerCase()] ?? whole;
    const code = entity[1]?.toLowerCase() === "x" ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  }).trim();
}

export async function handleCafePhoto(name: string, lat: number, lon: number): Promise<Response> {
  let photo = null;
  try {
    const query = normaliseName(name);
    const url = new URL("https://commons.wikimedia.org/w/api.php");
    url.search = new URLSearchParams({
      action: "query", format: "json", generator: "search", gsrnamespace: "6", gsrlimit: "5",
      gsrsearch: `"${query}" nearcoord:1km,${lat},${lon} filetype:bitmap`,
      prop: "imageinfo", iiprop: "url|mime|extmetadata", iiurlwidth: "900",
      iiextmetadatafilter: "Artist|LicenseShortName|LicenseUrl|GPSLatitude|GPSLongitude|Restrictions",
    }).toString();
    const response = await fetch(url.toString(), {
      headers: { "user-agent": "JOVI/0.1 (group trip planning; https://github.com/DeeptiKoranga/iterinary_aifeature)" },
      signal: AbortSignal.timeout(5000),
    });
    if (response.ok) {
      const body = await response.json() as { query?: { pages?: Record<string, { title?: string; imageinfo?: CommonsImage[] }> } };
      for (const page of Object.values(body.query?.pages ?? {})) {
        const title = normaliseName((page.title ?? "").replace(/^File:/i, ""));
        if (nameOverlap(query, title) < 1 || !hasDistinctiveMatch(query, title)) continue;
        const info = page.imageinfo?.[0];
        const meta = info?.extmetadata ?? {};
        const imageUrl = safeUrl(info?.thumburl, ["upload.wikimedia.org", "thumb.wikimedia.org"]);
        const sourceUrl = safeUrl(info?.descriptionurl, ["commons.wikimedia.org"]);
        const licenseUrl = safeUrl(meta.LicenseUrl?.value, ["creativecommons.org"]);
        const license = plainText(meta.LicenseShortName?.value ?? "");
        const author = plainText(meta.Artist?.value ?? "");
        if (!imageUrl || !sourceUrl || !licenseUrl || !license || !author || meta.Restrictions?.value ||
            !info?.mime?.startsWith("image/")) continue;
        if (meta.GPSLatitude?.value || meta.GPSLongitude?.value) {
          const position = { lat: Number(meta.GPSLatitude?.value), lon: Number(meta.GPSLongitude?.value) };
          if (!Number.isFinite(position.lat) || !Number.isFinite(position.lon) || metresApart({ lat, lon }, position) > 1000) continue;
        }
        // shortcut: require a full name match within 1 km; use curated IDs if ambiguous venue names become common.
        photo = { url: imageUrl, sourceUrl, author, license, licenseUrl };
        break;
      }
    }
  } catch {
    // Timeouts and rate limits leave the labelled local representative image in place.
  }
  const response = json({ ok: true, photo });
  response.headers.set("cache-control", "no-store");
  return response;
}
