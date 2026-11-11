/**
 * Freezes live research for one destination into evals/fixtures/<slug>.json
 * (spec §12.4: controlled comparisons use frozen evidence).
 * Run: npx tsx scripts/eval-freeze.mts <Destination> [--force]
 */
import fs from "node:fs";
import { loadEnv, gitSha, runsFor } from "../evals/env";

loadEnv();
const { researchActivities } = await import("../src/lib/pipeline");
const { PROMPT_VERSION } = await import("../src/lib/prompts");

const destination = process.argv[2];
if (!destination) { console.error("usage: eval-freeze.mts <Destination> [--force]"); process.exit(1); }
const slug = destination.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const file = `evals/fixtures/${slug}.json`;
if (fs.existsSync(file) && !process.argv.includes("--force")) {
  console.error(`${file} exists; pass --force to re-freeze (this changes the dataset).`);
  process.exit(1);
}

const tripId = `freeze_${slug}_${Date.now().toString(36)}`;
const activities = await researchActivities(destination, [], [], tripId);
const places = [...activities]
  .sort((a, b) => a.name.localeCompare(b.name))
  .map((a, i) => ({
    id: `${slug}-${String(i + 1).padStart(2, "0")}`,
    name: a.name,
    category: a.category,
    description: a.description,
    latitude: a.latitude,
    longitude: a.longitude,
    estimated_duration_minutes: a.estimated_duration_minutes,
    cost_min: a.cost_min,
    cost_max: a.cost_max,
    verification_status: a.verification_status,
    unknown_fields: a.unknown_fields,
    sources: a.sources,
  }));

const runs = await runsFor(tripId);
fs.mkdirSync("evals/fixtures", { recursive: true });
fs.writeFileSync(file, JSON.stringify({
  destination,
  frozen_at: new Date().toISOString(),
  prompt_version: PROMPT_VERSION,
  git_sha: gitSha(),
  models: [...new Set(runs.filter((r) => r.ok).map((r) => r.model))],
  grounded: places.some((p) => p.sources.length > 0),
  places,
}, null, 2) + "\n");

const withCoords = places.filter((p) => p.latitude != null).length;
console.log(`${file}: ${places.length} places, ${withCoords} with coordinates, ${runs.length} AI calls`);
