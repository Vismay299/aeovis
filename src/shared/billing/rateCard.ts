// F30 credit rate card — pure and client-safe (no imports, no env reads).
// One entry per registered priced action. The registry lives in
// src/shared/pricing/actions/index.ts; rateCard.test.ts guards parity.

export const CREDIT_USD = 0.01;
export const FLOOR_CREDITS_PER_USD = 400; // provider cost <= 25% of retail

export type ChargeMode = "sync" | "job" | "custom" | "none";
export type UsageGroup =
  | "scans"
  | "explorer"
  | "research"
  | "ranks"
  | "audits"
  | "local"
  | "questions"
  | "content";

export type RateEntry = {
  action: string;
  mode: ChargeMode;
  group: UsageGroup;
  label: string;
  display: string;
  credits: (i: {
    quote: {
      totalUsd: number;
      units: Array<{ key: string; count: number }>;
      engineAnswers?: Record<string, number>;
      /** Prompt Explorer quotes: the models the run will actually ask. */
      billableModels?: string[];
    };
    input: unknown;
  }) => number;
};

// Per-answer scan rates. Unknown engines cost the most expensive rate (10).
export const SCAN_ENGINE_CREDITS: Readonly<Record<string, number>> = {
  aio: 1,
  ai_mode: 1,
  chatgpt: 1,
  gemini: 1,
  perplexity: 10,
};

// Keys are the model ids exploreRunActionInput accepts (`EXPLORE_MODELS` in
// src/shared/explore.ts): "chatgpt" | "gemini" | "perplexity".
export const EXPLORE_MODEL_CREDITS: Readonly<Record<string, number>> = {
  chatgpt: 40,
  gemini: 50,
  perplexity: 20,
};

/** "0 credits", "1 credit", "1,200 credits". */
export function formatCredits(count: number): string {
  return `${count.toLocaleString("en-US")} ${count === 1 ? "credit" : "credits"}`;
}

export function floorCredits(totalUsd: number): number {
  if (!Number.isFinite(totalUsd) || totalUsd <= 0) return 0;
  return Math.max(0, Math.ceil(totalUsd * FLOOR_CREDITS_PER_USD - 1e-9));
}

export function scanAnswerCredits(engineAnswers: Record<string, number>): number {
  let credits = 0;
  for (const [engine, raw] of Object.entries(engineAnswers ?? {})) {
    const answers = Number(raw);
    if (!Number.isFinite(answers) || answers <= 0) continue;
    const rate = SCAN_ENGINE_CREDITS[String(engine).trim().toLowerCase()] ?? 10;
    credits += answers * rate;
  }
  return credits;
}

type RateInput = Parameters<RateEntry["credits"]>[0];

function unitCount(quote: RateInput["quote"], key: string): number {
  const unit = quote.units.find((u) => u.key === key);
  const count = unit ? Number(unit.count) : 0;
  return Number.isFinite(count) && count > 0 ? count : 0;
}

function inputField(input: unknown, key: string): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return undefined;
  return (input as Record<string, unknown>)[key];
}

// A $0 quote means the estimator found nothing to pay for (fully cached or
// reused), so the action is free: "cached repeats cost 0 credits".
function atLeast(base: number, totalUsd: number): number {
  if (!(totalUsd > 0)) return 0;
  return Math.max(base, floorCredits(totalUsd));
}

function fixed(credits: number): RateEntry["credits"] {
  return () => credits;
}

function entry(
  action: string,
  mode: ChargeMode,
  group: UsageGroup,
  label: string,
  display: string,
  credits: RateEntry["credits"],
): RateEntry {
  return { action, mode, group, label, display, credits };
}

const MAX_EXPLORE_MODEL_CREDITS = Math.max(...Object.values(EXPLORE_MODEL_CREDITS));

/** Credits to ask one Prompt Explorer model (unknown models: the highest rate). */
export function exploreModelCredits(model: string): number {
  return EXPLORE_MODEL_CREDITS[String(model)] ?? MAX_EXPLORE_MODEL_CREDITS;
}

/** Credits to ask these models once each (duplicates count once). */
export function exploreModelsCredits(models: readonly string[]): number {
  return Array.from(new Set(models.map(String))).reduce(
    (sum, id) => sum + exploreModelCredits(id),
    0,
  );
}

export const RATE_CARD: Readonly<Record<string, RateEntry>> = {
  "ai_visibility.scan.run": entry(
    "ai_visibility.scan.run",
    "custom",
    "scans",
    "Answer engine scan",
    "1 credit per answer (10 for Perplexity)",
    // Rate each engine from the quote's per-engine answer counts. Until the
    // quote carries `engineAnswers`, fall back to the `answers` unit times 10
    // (the highest per-answer rate), which is deliberately conservative.
    ({ quote }) =>
      quote.engineAnswers
        ? scanAnswerCredits(quote.engineAnswers)
        : unitCount(quote, "answers") * 10,
  ),
  "ai_visibility.schedule.save": entry(
    "ai_visibility.schedule.save",
    "none",
    "scans",
    "Scan schedule",
    "Included",
    fixed(0),
  ),
  "keywords.research.run": entry(
    "keywords.research.run",
    "sync",
    "research",
    "Keyword research",
    "From 30 credits",
    ({ quote }) => atLeast(30, quote.totalUsd),
  ),
  "keywords.serp.run": entry(
    "keywords.serp.run",
    "sync",
    "research",
    "SERP analysis",
    "From 2 credits",
    ({ quote, input }) => {
      const depth = Number(inputField(input, "depth"));
      return atLeast(depth >= 100 ? 7 : 2, quote.totalUsd);
    },
  ),
  "keywords.metrics_refresh.run": entry(
    "keywords.metrics_refresh.run",
    "job",
    "research",
    "Keyword metrics refresh",
    "From 1 credit",
    ({ quote }) => atLeast(1, quote.totalUsd),
  ),
  "keywords.clustering.run": entry(
    "keywords.clustering.run",
    "job",
    "research",
    "Keyword clustering",
    "From 5 credits",
    ({ quote }) => atLeast(5, quote.totalUsd),
  ),
  "domain.lookup.run": entry(
    "domain.lookup.run",
    "sync",
    "research",
    "Domain overview",
    "From 15 credits",
    ({ quote }) => atLeast(15, quote.totalUsd),
  ),
  "domain.keywords.page": entry(
    "domain.keywords.page",
    "sync",
    "research",
    "Domain ranked keywords",
    "From 1 credit",
    ({ quote }) => atLeast(1, quote.totalUsd),
  ),
  "domain.pages.page": entry(
    "domain.pages.page",
    "sync",
    "research",
    "Domain top pages",
    "From 1 credit",
    ({ quote }) => atLeast(1, quote.totalUsd),
  ),
  "domain.competitors.run": entry(
    "domain.competitors.run",
    "sync",
    "research",
    "SERP competitors",
    "From 20 credits",
    ({ quote }) => atLeast(20, quote.totalUsd),
  ),
  "local.profile.lookup": entry(
    "local.profile.lookup",
    "sync",
    "local",
    "Local business profile",
    "From 3 credits",
    ({ quote }) => atLeast(3, quote.totalUsd),
  ),
  "local.listings.search": entry(
    "local.listings.search",
    "sync",
    "local",
    "Local listings search",
    "From 2 credits",
    ({ quote }) => atLeast(2, quote.totalUsd),
  ),
  "local.reviews.collect": entry(
    "local.reviews.collect",
    "sync",
    "local",
    "Local reviews",
    "From 2 credits",
    ({ quote }) => atLeast(2, quote.totalUsd),
  ),
  "local.updates.collect": entry(
    "local.updates.collect",
    "sync",
    "local",
    "Local business updates",
    "From 2 credits",
    ({ quote }) => atLeast(2, quote.totalUsd),
  ),
  "local.questions.collect": entry(
    "local.questions.collect",
    "sync",
    "local",
    "Local questions",
    "From 2 credits",
    ({ quote }) => atLeast(2, quote.totalUsd),
  ),
  "local.serp.search": entry(
    "local.serp.search",
    "sync",
    "local",
    "Local SERP",
    "From 2 credits",
    ({ quote }) => atLeast(2, quote.totalUsd),
  ),
  "local.grid.run": entry(
    "local.grid.run",
    "sync",
    "local",
    "Local grid scan",
    "From 5 credits",
    ({ quote }) => atLeast(5, quote.totalUsd),
  ),
  "questions.setup.run": entry(
    "questions.setup.run",
    "job",
    "questions",
    "Question panel setup",
    "50 credits",
    fixed(50),
  ),
  "questions.generate.run": entry(
    "questions.generate.run",
    "sync",
    "questions",
    "Generate questions",
    "From 10 credits",
    ({ quote }) => atLeast(10, quote.totalUsd),
  ),
  "questions.research.run": entry(
    "questions.research.run",
    "sync",
    "questions",
    "Research questions",
    "From 100 credits",
    ({ quote }) => atLeast(100, quote.totalUsd),
  ),
  "backlinks.lookup.run": entry(
    "backlinks.lookup.run",
    "sync",
    "research",
    "Backlink overview",
    "From 35 credits",
    ({ quote }) => atLeast(35, quote.totalUsd),
  ),
  "backlinks.page": entry(
    "backlinks.page",
    "sync",
    "research",
    "Backlink results page",
    "From 1 credit",
    ({ quote }) => atLeast(1, quote.totalUsd),
  ),
  "backlinks.expand_domain": entry(
    "backlinks.expand_domain",
    "sync",
    "research",
    "Expand referring domains",
    "From 5 credits",
    ({ quote }) => atLeast(5, quote.totalUsd),
  ),
  // Saving a tracked target is free (mode none). Each scheduled snapshot is
  // charged custom at tick time as max(5, floorCredits(quote.totalUsd)).
  "backlinks.snapshots.track": entry(
    "backlinks.snapshots.track",
    "none",
    "research",
    "Backlink snapshots",
    "5 credits per snapshot",
    fixed(0),
  ),
  "site_audit.run": entry(
    "site_audit.run",
    "custom",
    "audits",
    "Site audit",
    "40 credits with Lighthouse + 2 per rendered page",
    ({ quote }) =>
      (unitCount(quote, "lighthouse_checks") > 0 ? 40 : 0) +
      2 * unitCount(quote, "rendered_pages"),
  ),
  "rank_tracking.check.run": entry(
    "rank_tracking.check.run",
    "custom",
    "ranks",
    "Rank check",
    "1 credit per check (queued) or 2 (live)",
    ({ quote, input }) => {
      const checks = unitCount(quote, "checks");
      const method = inputField(input, "method");
      return checks * (method === "queued" ? 1 : 2);
    },
  ),
  "rank_tracking.config.save": entry(
    "rank_tracking.config.save",
    "none",
    "ranks",
    "Rank tracking setup",
    "Included",
    fixed(0),
  ),
  "rank_tracking.suggestions.run": entry(
    "rank_tracking.suggestions.run",
    "sync",
    "ranks",
    "Ranked keyword suggestions",
    "From 10 credits",
    ({ quote }) => atLeast(10, quote.totalUsd),
  ),
  "rank_tracking.metrics.run": entry(
    "rank_tracking.metrics.run",
    "sync",
    "ranks",
    "Rank tracking metrics refresh",
    "From 1 credit",
    ({ quote }) => atLeast(1, quote.totalUsd),
  ),
  "ai_visibility.explore.run": entry(
    "ai_visibility.explore.run",
    "custom",
    "explorer",
    "Prompt explorer",
    "From 20 credits per model",
    ({ quote, input }) => {
      // The quote names the models that will really be asked: a model
      // skipped for the country, or answered from a reused answer, costs 0.
      if (Array.isArray(quote.billableModels)) {
        return exploreModelsCredits(quote.billableModels);
      }
      const rawModels = inputField(input, "models");
      const modelIds = Array.isArray(rawModels)
        ? Array.from(new Set(rawModels.map((model) => String(model))))
        : [];
      const models = unitCount(quote, "models") || modelIds.length;
      if (models <= 0) return 0;
      const reused = unitCount(quote, "reused");
      const sumRates = modelIds.reduce(
        (sum, id) => sum + (EXPLORE_MODEL_CREDITS[id] ?? MAX_EXPLORE_MODEL_CREDITS),
        0,
      );
      const billableModels = Math.max(0, models - reused);
      return Math.ceil((sumRates * billableModels) / models);
    },
  ),
  "content.draft.run": entry(
    "content.draft.run",
    "custom",
    "content",
    "Content draft",
    "60 credits",
    fixed(60),
  ),
};

export function rateFor(action: string): RateEntry | null {
  return Object.hasOwn(RATE_CARD, action) ? RATE_CARD[action] : null;
}

export function rateCardRows(): Array<{
  action: string;
  label: string;
  group: UsageGroup;
  display: string;
}> {
  return Object.values(RATE_CARD).map((e) => ({
    action: e.action,
    label: e.label,
    group: e.group,
    display: e.display,
  }));
}
