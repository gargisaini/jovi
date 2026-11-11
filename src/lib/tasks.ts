/**
 * Task registry -- spec sections 5.1, 5.3, 5.4, 11.2 and 11.3.
 *
 * The doc's §7.3 argument for an explicit pipeline is the reason this file
 * exists: smaller task-specific prompts, better error attribution, and
 * measurable latency and cost per stage. Each task declares the capability it
 * needs, how much output it may produce, and whether it may escalate.
 */

export type Tier = "light" | "standard" | "reasoning";

export type TaskSpec = {
  tier: Tier;
  /** §11.3 -- task-specific output limits, not one global ceiling. */
  maxTokens: number;
  /** §11.2 -- low variability for extraction tasks. */
  lowVariability: boolean;
  /** §5.4 -- escalate on schema or validation failure, bounded. */
  escalateTo: Tier | null;
  /** §5.1 decision rationale, kept next to the choice it justifies. */
  rationale: string;
};

export const TASKS = {
  extract_trip: {
    tier: "light",
    maxTokens: 1500,
    lowVariability: true,
    escalateTo: "standard",
    rationale: "Narrow structured extraction (§5.1).",
  },
  extract_preference: {
    tier: "light",
    maxTokens: 1500,
    lowVariability: true,
    escalateTo: "standard",
    rationale: "High-frequency structured task; smallest model that holds accuracy (§5.1, §5.3).",
  },
  research_retrieve: {
    tier: "standard",
    maxTokens: 8000,
    lowVariability: false,
    escalateTo: null,
    rationale: "Evidence gathering against live sources (§5.1).",
  },
  research_extract: {
    tier: "standard",
    maxTokens: 6000,
    lowVariability: true,
    escalateTo: "reasoning",
    rationale: "Source-grounded record extraction; accurate evidence handling (§5.1).",
  },
  reconcile: {
    tier: "reasoning",
    maxTokens: 4000,
    lowVariability: false,
    escalateTo: null,
    rationale: "Subjective multi-person trade-offs need the strongest reasoning (§5.1).",
  },
  generate_itinerary: {
    tier: "standard",
    maxTokens: 12000,
    lowVariability: false,
    escalateTo: "reasoning",
    rationale: "Activity selection plus constraint awareness (§5.1).",
  },
  revise: {
    tier: "light",
    maxTokens: 12000,
    lowVariability: true,
    escalateTo: "standard",
    rationale: "Often a narrow extraction task (§5.1).",
  },
  naive_itinerary: {
    tier: "standard",
    maxTokens: 12000,
    lowVariability: false,
    escalateTo: null,
    rationale: "B1/B2 eval baselines: direct LLM generation (UX spec §36). Never used by the app.",
  },
  judge: {
    tier: "reasoning",
    maxTokens: 2000,
    lowVariability: true,
    escalateTo: null,
    rationale: "LLM-as-judge (§5.1, §13.3). Run pinned to a different model than the one graded.",
  },
} as const satisfies Record<string, TaskSpec>;

export type TaskName = keyof typeof TASKS;

/**
 * Research themes. One source of truth, shared by the query stage and the
 * extraction stage so every theme that is searched for is also extracted --
 * the previous split let interest-led queries get cut and whole themes came
 * back empty.
 */
export const RESEARCH_THEMES = [
  {
    key: "landmarks",
    name: "landmarks and culture",
    hint: "temples, monasteries, museums, heritage sites, viewpoints",
    query: "famous temples monasteries and heritage sites",
    want: 4,
  },
  {
    key: "adventure",
    name: "outdoor and adventure",
    hint: "treks, water sports, snow sports, paragliding, nature walks",
    query: "adventure sports paragliding rafting skiing and treks",
    want: 4,
  },
  {
    key: "leisure",
    name: "food, markets and relaxation",
    hint: "markets, cafes, local food, hot springs, spas, shopping",
    query: "local food markets cafes and hot springs",
    want: 4,
  },
] as const;

export type ResearchTheme = (typeof RESEARCH_THEMES)[number];

/**
 * §5.3 -- "Use deterministic templates instead of LLMs for simple
 * clarifications". §5.1 says research query formulation "may not require a
 * separate LLM call", so it does not get one.
 *
 * Every theme gets a query, so no theme can be starved by a long interest
 * list. Interest-led queries are added on top, bounded for cost and latency
 * (§5.4).
 */
export function buildResearchQueries(
  destination: string,
  interests: string[],
  maxInterestQueries = 2,
): string[] {
  const themed = RESEARCH_THEMES.map((t) => `${t.query} in ${destination}`);

  const seen = new Set<string>();
  const interestLed: string[] = [];
  for (const raw of interests) {
    const i = raw.trim().toLowerCase();
    // Skip interests a theme query already covers, and noise words.
    if (i.length < 3 || seen.has(i)) continue;
    seen.add(i);
    if (RESEARCH_THEMES.some((t) => t.hint.includes(i) || t.query.includes(i))) continue;
    interestLed.push(`${i} in ${destination}`);
    if (interestLed.length >= maxInterestQueries) break;
  }

  return [...new Set([`top things to do in ${destination}`, ...themed, ...interestLed])];
}
