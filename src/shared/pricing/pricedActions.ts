// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/server/features/ai-visibility/services/aiVisibilityRuns.ts:190-208
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { ZodType } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../http/errors.ts";
import { stableStringify } from "../../server/cache/providerCache.ts";
import { PRICE_TABLE_VERSION } from "./version.ts";
import { MAX_ESTIMATE_USD } from "../spend/index.ts";
import type { SpendFeature } from "../spend-features.ts";
import {
  priceQuoteSchema,
  quoteExceeds,
  formatUsd,
  type PriceQuote,
} from "../pricing.ts";
import { rateFor } from "../billing/rateCard.ts";
import {
  beginCharge,
  computeQuoteCredits,
  creditsRefusal,
  type CreditCharge,
  type QuoteCredits,
} from "../../server/billing/credits.ts";
import { getBillingState } from "../../server/billing/state.ts";

export type PricingContext = {
  brandKey: string;
  admin: SupabaseClient;
  env: Record<string, string | undefined>;
  now: Date;
};

export type PricedActionEstimateResult = {
  canRunAioOnly?: boolean;
  aioOnly?: boolean;
  totalUsd: number;
  expectedUsd: number | null;
  units: Array<{ key: string; label: string; count: number }>;
  lines: Array<{ label: string; quantity: number; unitUsd: number; totalUsd: number; model?: string }>;
  monthly: { interval: "daily" | "weekly" | "monthly"; runsPerMonth: number; totalUsd: number } | null;
  warnings: Array<{ code: string; message: string }>;
  blocked: { code: string; message: string; recovery?: string } | null;
  engineAnswers?: Record<string, number>;
  /**
   * Prompt Explorer: the models this run will actually ask (not skipped for
   * the country, not reused). The credit price charges exactly these.
   */
  billableModels?: string[];
  /**
   * Priced requests the same click starts right after this one and charges
   * separately (a backlink lookup also loads its first rows page, charged as
   * `backlinks.page`). The credit price names them so the figure shown is
   * every charge the click triggers; they are not charged with this action.
   */
  followUpCharges?: Array<{ action: string; label: string; usd: number }>;
};

export type PricedAction<I> = {
  key: string;
  feature: SpendFeature | (string & {});
  input: ZodType<I>;
  requireApproval: boolean;
  estimate(ctx: PricingContext, input: I): Promise<PricedActionEstimateResult>;
};

const ACTION_KEY_REGEX = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const registry = new Map<string, PricedAction<any>>();

function rootIsClosed(schema: unknown): boolean {
  return (
    typeof schema === "object" &&
    schema !== null &&
    (schema as { additionalProperties?: unknown }).additionalProperties === false
  );
}

export function definePricedAction<I>(a: PricedAction<I>): PricedAction<I> {
  if (!ACTION_KEY_REGEX.test(a.key)) {
    throw new AppError(500, "invalid_action_key", `Invalid priced action key: ${a.key}`);
  }
  if (registry.has(a.key)) {
    throw new AppError(500, "duplicate_price_action", `Duplicate priced action: ${a.key}`);
  }
  let jsonSchema: unknown;
  try {
    jsonSchema = z.toJSONSchema(a.input, { io: "input" });
  } catch {
    throw new AppError(500, "invalid_action_schema", "Priced action input schema is not representable as JSON Schema");
  }
  if (!rootIsClosed(jsonSchema)) {
    throw new AppError(500, "invalid_action_schema", "Priced action input schema must be strict (use z.strictObject)");
  }
  registry.set(a.key, a);
  return a;
}

export function getPricedAction(key: string): PricedAction<unknown> | null {
  return registry.get(key) ?? null;
}

export function listPricedActionKeys(): string[] {
  return [...registry.keys()].sort();
}

/** Clear all registered priced actions. For unit testing only. */
export function clearPricedActionsForTesting(): void {
  registry.clear();
}

export async function quote<I>(
  key: string,
  ctx: PricingContext,
  rawInput: unknown,
): Promise<PriceQuote> {
  const action = getPricedAction(key);
  if (!action) {
    throw new AppError(404, "unknown_price_action", "This action cannot be priced.");
  }
  const input = action.input.parse(rawInput);
  const partial = (await action.estimate(ctx, input)) as PricedActionEstimateResult;
  const inputsHash = createHash("sha256")
    .update(stableStringify({ action: key, brandKey: ctx.brandKey, input }))
    .digest("hex");
  const fullQuote: PriceQuote = {
    ...partial,
    action: key,
    currency: "USD",
    priceVersion: PRICE_TABLE_VERSION,
    quotedAt: (ctx.now ?? new Date()).toISOString(),
    inputsHash,
  };
  // A quote that fails its own schema is a server fault, not bad input, so it must not surface as
  // a ZodError (which callers map to 400 invalid_request).
  const checked = priceQuoteSchema.safeParse(fullQuote);
  if (!checked.success) {
    throw new Error(`Priced action ${key} produced an invalid quote`, { cause: checked.error });
  }
  let result = checked.data as PriceQuote;
  const credits = await computeQuoteCredits({
    admin: ctx.admin,
    brandKey: ctx.brandKey,
    action: key,
    input,
    quote: result,
    env: ctx.env,
    now: ctx.now ?? new Date(),
  });
  if (credits !== null) {
    const withCredits = { ...result, credits };
    const rechecked = priceQuoteSchema.safeParse(withCredits);
    if (!rechecked.success) {
      throw new Error(`Priced action ${key} produced invalid credits`, { cause: rechecked.error });
    }
    result = rechecked.data as PriceQuote;
  }
  return result;
}

export async function requireApprovedPrice<I>(
  key: string,
  ctx: PricingContext,
  rawInput: unknown,
  maxUsd: number | undefined,
  opts?: { idempotencyKey?: string; charge?: boolean },
): Promise<{
  quote: PriceQuote;
  approvedMaxUsd: number;
  source: "dialog" | "implicit";
  credits: QuoteCredits | null;
  charge: CreditCharge | null;
}> {
  const action = getPricedAction(key);
  if (!action) {
    throw new AppError(404, "unknown_price_action", "This action cannot be priced.");
  }
  // quote() validates the input; an invalid one throws ZodError (toErrorResponse converts to 400).
  const freshQuote = await quote(key, ctx, rawInput);
  if (freshQuote.blocked !== null) {
    throw new AppError(409, freshQuote.blocked.code, freshQuote.blocked.message, {
      recovery: freshQuote.blocked.recovery,
      details: { quote: freshQuote },
    });
  }

  let approvedMaxUsd: number;
  let source: "dialog" | "implicit";
  if (maxUsd === undefined) {
    if (action.requireApproval) {
      throw new AppError(
        400,
        "approval_required",
        "Review and approve the price before running this.",
        { details: { quote: freshQuote } },
      );
    }
    approvedMaxUsd = freshQuote.totalUsd;
    source = "implicit";
  } else {
    if (typeof maxUsd !== "number" || !Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > MAX_ESTIMATE_USD) {
      throw new AppError(400, "invalid_request", "The approved maximum is invalid.");
    }

    if (quoteExceeds(freshQuote.totalUsd, maxUsd)) {
      throw new AppError(
        409,
        "price_changed",
        `This now costs up to ${formatUsd(freshQuote.totalUsd)}, more than the ${formatUsd(maxUsd)} you approved. Review the new price.`,
        {
          recovery: "Review the new price and approve it to continue.",
          details: { approvedMaxUsd: maxUsd, quote: freshQuote },
        },
      );
    }
    approvedMaxUsd = maxUsd;
    source = "dialog";
  }

  const credits = (freshQuote as PriceQuote & { credits?: QuoteCredits | null }).credits ?? null;
  if (credits?.blocked) {
    throw creditsRefusal(credits);
  }

  let charge: CreditCharge | null = null;
  const mode = rateFor(key)?.mode ?? null;
  if ((mode === "sync" || mode === "job") && opts?.charge !== false && credits && credits.required > 0) {
    const state = await getBillingState(ctx.admin, ctx.brandKey, { env: ctx.env });
    if (state.managed) {
      charge = await beginCharge(ctx.admin, {
        brandKey: ctx.brandKey,
        accountId: state.accountId,
        action: key,
        credits: credits.required,
        idempotencyKey: opts?.idempotencyKey ?? `${key}:${randomUUID()}`,
        subject: null,
      });
    }
  }

  return { quote: freshQuote, approvedMaxUsd, source, credits, charge };
}

export async function recordApproval(
  admin: SupabaseClient,
  a: {
    brandKey: string;
    action: string;
    approvedMaxUsd: number;
    quote: PriceQuote;
    source: "dialog" | "implicit" | "schedule";
    subject?: { kind: string; id: string };
    approvedBy?: string;
  },
): Promise<string> {
  const { data, error } = await admin
    .from("price_approvals")
    .insert({
      brand_key: a.brandKey,
      action: a.action,
      approved_max_usd: a.approvedMaxUsd,
      quoted_usd: a.quote.totalUsd,
      source: a.source,
      quote: a.quote,
      price_version: a.quote.priceVersion,
      subject_kind: a.subject?.kind ?? null,
      subject_id: a.subject?.id ?? null,
      approved_by: a.approvedBy ?? null,
    })
    .select("id")
    .single();

  if (error) {
    throw new Error(error.message);
  }
  return data.id;
}
