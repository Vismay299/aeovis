// F30 §6.2 — credits for quotes, approvals and scan claims.
//
// A quote's credit price comes from the shared rate card. Scan allowances
// (trial and weekly) and the first question-panel setup are included; the
// remaining credits are held through `beginCharge` and settled or refunded by
// the caller.

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import type { PriceQuote } from "../../shared/pricing.ts";
import { BILLING } from "../../shared/billing/plans.ts";
import { floorCredits, rateFor, scanAnswerCredits } from "../../shared/billing/rateCard.ts";
import {
  createAccountStore,
  type AccountStatus,
  type SubjectKind,
} from "./accounts.ts";
import { getBillingState, weekStartUtc, type BillingState } from "./state.ts";

export type { SubjectKind } from "./accounts.ts";

export type QuoteCredits = {
  required: number;
  included: boolean;
  includedReason: "weekly_scan" | "trial_scan" | "first_setup" | null;
  available: number;
  sufficient: boolean;
  status: AccountStatus;
  blocked: null | {
    code: "subscription_required" | "brand_slot_required" | "insufficient_credits";
    message: string;
    recovery: string;
  };
  /**
   * Schedule quotes only. Saving a schedule charges nothing; each scheduled
   * scan is charged when it runs, the same way a manual scan is (see
   * startScanCharge): `full` for a scan outside the weekly allowance, and
   * `includedWeekly` for the scan that takes the week's included allowance
   * (0 unless the panel has more than 30 questions).
   */
  scheduledScan?: { full: number; includedWeekly: number };
  /**
   * Scan and schedule quotes: what the plan's weekly allowance covers, and the
   * credits those answers would otherwise use on this workspace's engines.
   */
  weeklyAllowance?: { questions: number; credits: number };
  /**
   * Saves that are free but start runs charged on a schedule
   * (backlinks.snapshots.track, rank_tracking.config.save): the credits each
   * scheduled run uses, so the price names what tracking really costs.
   */
  /**
   * Credits of the priced requests the same click starts and charges
   * separately (quote.followUpCharges), e.g. a backlink lookup's first rows
   * page. Not part of `required`; shown with it so the price is complete.
   */
  alsoCharged?: Array<{ label: string; credits: number }>;
  scheduledRun?: {
    credits: number;
    interval: "daily" | "weekly" | "monthly";
    runsPerMonth: number;
  };
};

export type CreditCharge = {
  holdId: string;
  credits: number;
  complete(): Promise<void>;
  refund(reason: string): Promise<void>;
  attach(subject: { kind: SubjectKind; id: string }): Promise<void>;
};

const SUBSCRIPTION_MESSAGE = "Your plan is not active.";
const TRIAL_USED_MESSAGE = "Your free scan has been used.";
const SUBSCRIPTION_RECOVERY = "Choose a plan in Settings → Billing to keep running this.";
const BRAND_SLOT_MESSAGE = "This workspace is not covered by your plan.";
const BRAND_SLOT_RECOVERY =
  "Add a brand to your plan or choose it as an active brand in Settings → Billing.";
const INSUFFICIENT_RECOVERY =
  "Buy more credits or raise your monthly credits in Settings → Billing.";

function insufficientMessage(required: number, available: number): string {
  return `You need ${required} credits for this. You have ${available}.`;
}

function normalizeCredits(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : 0;
}

function subscriptionBlock(message: string): NonNullable<QuoteCredits["blocked"]> {
  return { code: "subscription_required", message, recovery: SUBSCRIPTION_RECOVERY };
}

function brandSlotBlock(): NonNullable<QuoteCredits["blocked"]> {
  return { code: "brand_slot_required", message: BRAND_SLOT_MESSAGE, recovery: BRAND_SLOT_RECOVERY };
}

function insufficientBlock(
  required: number,
  available: number,
): NonNullable<QuoteCredits["blocked"]> {
  return {
    code: "insufficient_credits",
    message: insufficientMessage(required, available),
    recovery: INSUFFICIENT_RECOVERY,
  };
}

async function includedScanTaken(
  admin: SupabaseClient,
  brandKey: string,
  weekStart: string,
): Promise<boolean> {
  const { data, error } = await admin
    .from("billing_included_scans")
    .select("brand_key")
    .eq("brand_key", brandKey)
    .eq("week_start", weekStart)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data !== null && data !== undefined;
}

async function completedSetupExists(admin: SupabaseClient, brandKey: string): Promise<boolean> {
  const { data, error } = await admin
    .from("jobs")
    .select("id")
    .eq("brand_key", brandKey)
    .eq("kind", "questions.setup")
    .eq("status", "completed")
    .limit(1);
  if (error) throw new Error(error.message);
  return Array.isArray(data) && data.length > 0;
}

function scanQuestions(quote: PriceQuote, engineAnswers?: Record<string, number>): number {
  const unit = quote.units.find((u) => u.key === "questions");
  if (unit) return Math.max(0, unit.count);
  const answers = Object.values(engineAnswers ?? {});
  return answers.length > 0 ? Math.max(...answers) : 0;
}

function hasEngineAnswers(
  engineAnswers: Record<string, number> | undefined | null,
): engineAnswers is Record<string, number> {
  return Boolean(engineAnswers && Object.keys(engineAnswers).length > 0);
}

function scanAnswersUnit(quote: PriceQuote): number | undefined {
  const unit = quote.units.find((u) => u.key === "answers");
  return unit ? Math.max(0, unit.count) : undefined;
}

function scanFullCredits(i: {
  engineAnswers?: Record<string, number> | null;
  answers?: number;
  questions: number;
}): number {
  if (hasEngineAnswers(i.engineAnswers)) {
    return normalizeCredits(scanAnswerCredits(i.engineAnswers));
  }
  const answers = i.answers !== undefined && i.answers > 0 ? i.answers : i.questions;
  return normalizeCredits(answers * 10);
}

function scanExtraCredits(
  engineAnswers: Record<string, number> | undefined,
  questions: number,
  fullCredits: number,
): number {
  if (questions <= 30) return 0;
  if (hasEngineAnswers(engineAnswers)) {
    const extra: Record<string, number> = {};
    for (const [engine, count] of Object.entries(engineAnswers)) {
      extra[engine] = Math.max(0, Number(count) - 30);
    }
    return normalizeCredits(scanAnswerCredits(extra));
  }
  return questions > 0
    ? Math.max(0, Math.round((fullCredits * (questions - 30)) / questions))
    : 0;
}

/**
 * Credit price and eligibility for an action. Returns null when the workspace
 * is not billing-managed.
 */
export async function computeQuoteCredits(i: {
  admin: SupabaseClient;
  brandKey: string;
  action: string;
  input: unknown;
  quote: PriceQuote;
  env: Record<string, string | undefined>;
  now: Date;
  state?: BillingState;
}): Promise<QuoteCredits | null> {
  const state = i.state ?? (await getBillingState(i.admin, i.brandKey, { env: i.env }));
  if (!state.managed) return null;

  const rawEngineAnswers = (i.quote as { engineAnswers?: Record<string, number> }).engineAnswers;
  const rawBillableModels = (i.quote as { billableModels?: unknown }).billableModels;
  const billableModels = Array.isArray(rawBillableModels)
    ? rawBillableModels.map(String)
    : undefined;
  const engineAnswers = hasEngineAnswers(rawEngineAnswers) ? rawEngineAnswers : undefined;
  const entry = rateFor(i.action);
  // A follow-up request the same click starts (a lookup's first results page)
  // is charged by its own route, so it must not also price this action:
  // otherwise a lookup above its credit floor bills the page twice.
  const ownTotalUsd = Math.max(0, i.quote.totalUsd - followUpUsd(i.quote));
  const questions = scanQuestions(i.quote, engineAnswers);
  const fullCredits =
    i.action === "ai_visibility.scan.run"
      ? scanFullCredits({
          engineAnswers,
          answers: scanAnswersUnit(i.quote),
          questions,
        })
      : entry
        ? normalizeCredits(
            entry.credits({
              quote: {
                totalUsd: ownTotalUsd,
                units: i.quote.units,
                ...(engineAnswers ? { engineAnswers } : {}),
                ...(billableModels ? { billableModels } : {}),
              },
              input: i.input,
            }),
          )
        : 0;

  let required = fullCredits;
  let included = false;
  let includedReason: QuoteCredits["includedReason"] = null;
  const account = state.account;
  const status = account.status;

  if (i.action === "ai_visibility.scan.run") {
    if (status === "trial") {
      if (!account.trialScanUsed) {
        included = true;
        includedReason = "trial_scan";
        required = 0;
      }
    } else {
      const taken = await includedScanTaken(i.admin, i.brandKey, weekStartUtc(i.now));
      if (!taken) {
        included = true;
        includedReason = "weekly_scan";
        required = scanExtraCredits(engineAnswers, questions, fullCredits);
      }
    }
  } else if (i.action === "questions.setup.run") {
    if (!(await completedSetupExists(i.admin, i.brandKey))) {
      included = true;
      includedReason = "first_setup";
      required = 0;
    }
  }

  const available = state.balance.available;
  let blocked: QuoteCredits["blocked"] = null;
  if (status === "trial") {
    if (i.action === "ai_visibility.scan.run" && !account.trialScanUsed) {
      if (state.slot !== "active") blocked = brandSlotBlock();
    } else if (i.action === "ai_visibility.scan.run" && account.trialScanUsed) {
      blocked = subscriptionBlock(TRIAL_USED_MESSAGE);
    } else {
      blocked = subscriptionBlock(SUBSCRIPTION_MESSAGE);
    }
  } else if (status !== "active" && status !== "past_due" && status !== "comped") {
    blocked = subscriptionBlock(SUBSCRIPTION_MESSAGE);
  } else if (state.slot !== "active") {
    blocked = brandSlotBlock();
  }
  // Nothing owed (free baseline audit, first question setup, approve-recurring
  // saves) is never refused for the plan's status. Scans keep their own rules:
  // the weekly included scan still needs an active plan (F30-AC-21).
  if (required === 0 && i.action !== "ai_visibility.scan.run") {
    blocked = null;
  }
  const alsoCharged = followUpCredits(i.quote);
  const clickTotal =
    required + (alsoCharged ?? []).reduce((sum, item) => sum + item.credits, 0);
  if (!blocked && clickTotal > available) {
    blocked = insufficientBlock(clickTotal, available);
  }

  let scheduledScan: QuoteCredits["scheduledScan"];
  if (i.action === "ai_visibility.schedule.save") {
    const full = scanFullCredits({
      engineAnswers,
      answers: scanAnswersUnit(i.quote),
      questions,
    });
    scheduledScan = {
      full,
      includedWeekly: scanExtraCredits(engineAnswers, questions, full),
    };
  }

  let weeklyAllowance: QuoteCredits["weeklyAllowance"];
  if (
    engineAnswers &&
    (i.action === "ai_visibility.schedule.save" || includedReason === "weekly_scan")
  ) {
    const covered = Object.fromEntries(
      Object.keys(engineAnswers).map((engine) => [engine, BILLING.questionsPerBrand]),
    );
    weeklyAllowance = {
      questions: BILLING.questionsPerBrand,
      credits: normalizeCredits(scanAnswerCredits(covered)),
    };
  }

  const scheduledRun = scheduledRunCredits(i.action, i.quote);

  return {
    required,
    included,
    includedReason,
    available,
    sufficient: available >= clickTotal,
    status,
    blocked,
    ...(scheduledScan ? { scheduledScan } : {}),
    ...(weeklyAllowance ? { weeklyAllowance } : {}),
    ...(scheduledRun ? { scheduledRun } : {}),
    ...(alsoCharged ? { alsoCharged } : {}),
  };
}

/**
 * Credits of each follow-up request (see QuoteCredits.alsoCharged), priced by
 * the same rate card entry that charges it. A $0 follow-up (cached) is 0.
 */
function followUpUsd(quote: PriceQuote): number {
  const raw = (quote as { followUpCharges?: unknown }).followUpCharges;
  if (!Array.isArray(raw)) return 0;
  return raw.reduce((sum, item) => {
    const usd = Number(item?.usd);
    return Number.isFinite(usd) && usd > 0 ? sum + usd : sum;
  }, 0);
}

function followUpCredits(quote: PriceQuote): QuoteCredits["alsoCharged"] {
  const raw = (quote as { followUpCharges?: unknown }).followUpCharges;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const items: NonNullable<QuoteCredits["alsoCharged"]> = [];
  for (const item of raw) {
    const action = typeof item?.action === "string" ? item.action : "";
    const usd = Number(item?.usd);
    const entry = rateFor(action);
    if (!entry || !Number.isFinite(usd)) continue;
    items.push({
      label: typeof item?.label === "string" ? item.label : entry.label,
      credits: normalizeCredits(
        entry.credits({ quote: { totalUsd: usd, units: [] }, input: {} }),
      ),
    });
  }
  return items.length > 0 ? items : undefined;
}

function unitCountOf(quote: PriceQuote, key: string): number {
  const count = Number(quote.units.find((u) => u.key === key)?.count ?? 0);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

/**
 * Credits each scheduled run of a free-to-save tracker uses, charged the same
 * way the run is charged when it starts:
 * - a backlink snapshot: max(5, floorCredits(per-run USD)) (backlinks/jobs.ts);
 * - a scheduled rank check: 1 credit per keyword per device, because
 *   scheduled checks run queued (rate card rank_tracking.check.run).
 */
export function scheduledRunCredits(
  action: string,
  quote: PriceQuote,
): QuoteCredits["scheduledRun"] | undefined {
  const monthly = quote.monthly;
  if (!monthly) return undefined;
  let credits: number;
  if (action === "backlinks.snapshots.track") {
    credits = Math.max(5, floorCredits(quote.totalUsd));
  } else if (action === "rank_tracking.config.save") {
    credits = unitCountOf(quote, "keywords") * Math.max(1, unitCountOf(quote, "devices"));
  } else {
    return undefined;
  }
  return {
    credits: normalizeCredits(credits),
    interval: monthly.interval,
    runsPerMonth: monthly.runsPerMonth,
  };
}

export function creditsRefusal(qc: QuoteCredits): AppError {
  const blocked = qc.blocked;
  if (!blocked) {
    return new AppError(500, "not_blocked", "This action is not blocked.");
  }
  return new AppError(402, blocked.code, blocked.message, {
    recovery: blocked.recovery,
    details: { required: qc.required, available: qc.available },
  });
}

export async function beginCharge(
  admin: SupabaseClient,
  i: {
    brandKey: string;
    accountId: string;
    action: string;
    credits: number;
    idempotencyKey: string;
    subject?: { kind: SubjectKind; id: string } | null;
  },
): Promise<CreditCharge | null> {
  if (!Number.isFinite(i.credits) || i.credits <= 0) return null;
  const credits = Math.ceil(i.credits);
  const store = createAccountStore(admin);
  const hold = await store.hold({
    accountId: i.accountId,
    brandKey: i.brandKey,
    action: i.action,
    credits,
    idempotencyKey: i.idempotencyKey,
    subject: i.subject ?? null,
  });
  if (!hold.granted && hold.reason === "idempotency_mismatch") {
    throw new AppError(
      409,
      "duplicate_paid_call",
      "This request was already started with a different price. Start it again.",
    );
  }
  if (!hold.granted) {
    throw new AppError(402, "insufficient_credits", insufficientMessage(credits, hold.available), {
      recovery: INSUFFICIENT_RECOVERY,
      details: { required: credits, available: hold.available },
    });
  }
  if (!hold.holdId) {
    throw new AppError(500, "hold_not_created", "Credits could not be held.");
  }
  const holdId = hold.holdId;
  return {
    holdId,
    credits,
    async complete() {
      await store.settle(holdId, credits);
    },
    async refund(reason: string) {
      await store.settle(holdId, 0, reason);
    },
    async attach(subject) {
      await store.attach(holdId, subject);
    },
  };
}

function scanRefusal(
  code: "subscription_required" | "brand_slot_required" | "insufficient_credits",
  message: string,
  recovery: string,
  required: number,
  available: number,
): AppError {
  return new AppError(402, code, message, {
    recovery,
    details: { required, available },
  });
}

/**
 * Claims a scan's included allowance (trial or weekly) and holds any extra
 * credits with the scan job as their subject. A refusal throws 402; the caller
 * releases its provider spend hold.
 */
export async function startScanCharge(
  admin: SupabaseClient,
  i: {
    brandKey: string;
    scanJobId: string;
    engineAnswers: Record<string, number>;
    questions: number;
    now: Date;
    env: Record<string, string | undefined>;
    state?: BillingState;
  },
): Promise<{
  managed: boolean;
  included: boolean;
  credits: number;
  charge: CreditCharge | null;
}> {
  const state = i.state ?? (await getBillingState(admin, i.brandKey, { env: i.env }));
  if (!state.managed) {
    return { managed: false, included: false, credits: 0, charge: null };
  }

  const account = state.account;
  const available = state.balance.available;
  const store = createAccountStore(admin);
  const weekStart = weekStartUtc(i.now);

  if (account.status === "trial") {
    if (account.trialScanUsed) {
      throw scanRefusal(
        "subscription_required",
        TRIAL_USED_MESSAGE,
        SUBSCRIPTION_RECOVERY,
        0,
        available,
      );
    }
    if (state.slot !== "active") {
      throw scanRefusal(
        "brand_slot_required",
        BRAND_SLOT_MESSAGE,
        BRAND_SLOT_RECOVERY,
        0,
        available,
      );
    }
    const claimed = await store.claimIncludedScan({
      brandKey: i.brandKey,
      scanJobId: i.scanJobId,
      weekStart,
      trial: true,
    });
    if (!claimed) {
      throw scanRefusal(
        "subscription_required",
        TRIAL_USED_MESSAGE,
        SUBSCRIPTION_RECOVERY,
        0,
        available,
      );
    }
    return { managed: true, included: true, credits: 0, charge: null };
  }

  if (account.status !== "active" && account.status !== "past_due" && account.status !== "comped") {
    throw scanRefusal(
      "subscription_required",
      SUBSCRIPTION_MESSAGE,
      SUBSCRIPTION_RECOVERY,
      0,
      available,
    );
  }
  if (state.slot !== "active") {
    throw scanRefusal(
      "brand_slot_required",
      BRAND_SLOT_MESSAGE,
      BRAND_SLOT_RECOVERY,
      0,
      available,
    );
  }

  const claimed = await store.claimIncludedScan({
    brandKey: i.brandKey,
    scanJobId: i.scanJobId,
    weekStart,
    trial: false,
  });
  const engineAnswers = hasEngineAnswers(i.engineAnswers) ? i.engineAnswers : undefined;
  const fullCredits = scanFullCredits({ engineAnswers, questions: i.questions });
  const credits = claimed
    ? scanExtraCredits(engineAnswers, i.questions, fullCredits)
    : fullCredits;
  let charge: CreditCharge | null = null;
  if (credits > 0) {
    try {
      charge = await beginCharge(admin, {
        brandKey: i.brandKey,
        accountId: state.accountId,
        action: "ai_visibility.scan.run",
        credits,
        idempotencyKey: `scan:${i.scanJobId}`,
        subject: { kind: "scan_job", id: i.scanJobId },
      });
    } catch (err) {
      if (claimed) {
        try {
          await store.unclaimIncludedScan(i.scanJobId);
        } catch (unclaimErr) {
          console.error("[billing] included scan unclaim failed:", unclaimErr);
        }
      }
      throw err;
    }
  }
  return { managed: true, included: claimed, credits, charge };
}
