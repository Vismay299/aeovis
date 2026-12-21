// F30 provider budget maths — pure and client-safe.
// Estimates the worst-case provider dollars a plan can consume and the
// headroom over live provider balances (the "float").

import { BILLING } from "./plans.ts";

export const COSTS = {
  dfsAnswerUsd: 0.0012,
  cheapEngines: 4,
  retryBuffer: 1.25,
  weeksPerMonth: 4.33,
  creditCostCapUsd: 0.0025,
  defaultPerplexityUsd: 0.0055,
} as const;

export function perplexityAnswerUsd(env?: Record<string, string | undefined>): number {
  const raw = env?.BILLING_PERPLEXITY_ANSWER_USD;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed !== "") {
      const value = Number(trimmed);
      if (Number.isFinite(value) && value > 0 && value <= 1) return value;
    }
  }
  return COSTS.defaultPerplexityUsd;
}

export function brandScanBudgetUsd(env?: Record<string, string | undefined>): {
  totalUsd: number;
  dataforseoUsd: number;
  openrouterUsd: number;
} {
  const perplexity = perplexityAnswerUsd(env);
  const questions = BILLING.questionsPerBrand;
  const weeks = COSTS.weeksPerMonth;
  const cheapPerAnswer = COSTS.cheapEngines * COSTS.dfsAnswerUsd;
  const dataforseoUsd = questions * weeks * cheapPerAnswer * COSTS.retryBuffer;
  const openrouterUsd = questions * weeks * perplexity * COSTS.retryBuffer;
  const totalUsd = questions * weeks * (cheapPerAnswer + perplexity) * COSTS.retryBuffer;
  return { totalUsd, dataforseoUsd, openrouterUsd };
}

export function providerBudget(i: {
  brands: number;
  creditsPerMonth: number;
  topupCredits?: number;
  env?: Record<string, string | undefined>;
}): {
  scansUsd: number;
  creditsUsd: number;
  totalUsd: number;
  byPool: { dataforseo: number; openrouter: number };
} {
  const scan = brandScanBudgetUsd(i.env);
  const credits = i.creditsPerMonth + (i.topupCredits ?? 0);
  const scansUsd = i.brands * scan.totalUsd;
  const creditsUsd = credits * COSTS.creditCostCapUsd;
  // Perplexity's share of scans is paid from the OpenRouter balance; the cheap
  // engines' share of scans and all credit usage are paid from DataForSEO.
  const dataforseo = i.brands * scan.dataforseoUsd + creditsUsd;
  const openrouter = i.brands * scan.openrouterUsd;
  return {
    scansUsd,
    creditsUsd,
    totalUsd: scansUsd + creditsUsd,
    byPool: { dataforseo, openrouter },
  };
}

export function monthlyCapUsd(i: {
  brands: number;
  creditsPerMonth: number;
  topupCredits: number;
  env?: Record<string, string | undefined>;
}): number {
  // Per workspace, not per account: every active workspace is budgeted for two
  // brand scans a month (the included scan and one extra) plus its credits.
  // `brands` is part of the contract but does not scale a single workspace's cap.
  const scanUsd = brandScanBudgetUsd(i.env).totalUsd;
  const credits = i.creditsPerMonth + i.topupCredits;
  const raw = 2 * scanUsd + credits * COSTS.creditCostCapUsd;
  return Math.ceil(raw * 100 - 1e-9) / 100;
}

export type PoolStatus = "ok" | "low" | "short" | "unknown";

export function coverage(i: {
  balances: { dataforseo: number | null; openrouter: number | null };
  committed: { dataforseo: number; openrouter: number };
  minHeadroomUsd: number;
}): {
  pools: Array<{
    provider: "dataforseo" | "openrouter";
    balanceUsd: number | null;
    committedUsd: number;
    headroomUsd: number | null;
    status: PoolStatus;
  }>;
  shortfall: boolean;
} {
  const providers: Array<"dataforseo" | "openrouter"> = ["dataforseo", "openrouter"];
  const epsilon = 1e-9;
  const pools = providers.map((provider) => {
    const committedUsd = i.committed[provider];
    const balance = i.balances[provider];
    if (balance === null || !Number.isFinite(balance)) {
      return {
        provider,
        balanceUsd: null,
        committedUsd,
        headroomUsd: null,
        status: "unknown" as PoolStatus,
      };
    }
    const headroomUsd = balance - committedUsd;
    const status: PoolStatus =
      headroomUsd < -epsilon
        ? "short"
        : headroomUsd < i.minHeadroomUsd - epsilon
          ? "low"
          : "ok";
    return { provider, balanceUsd: balance, committedUsd, headroomUsd, status };
  });
  return { pools, shortfall: pools.some((pool) => pool.status === "short") };
}

export function plansCoverable(
  headroomUsd: number,
  sel: { brands: number; credits: number },
  env?: Record<string, string | undefined>,
): number {
  if (!Number.isFinite(headroomUsd) || headroomUsd <= 0) return 0;
  const budget = providerBudget({
    brands: sel.brands,
    creditsPerMonth: sel.credits,
    env,
  });
  if (!Number.isFinite(budget.totalUsd) || budget.totalUsd <= 0) return 0;
  return Math.max(0, Math.floor(headroomUsd / budget.totalUsd));
}
