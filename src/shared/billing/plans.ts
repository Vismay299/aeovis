// F30 pricing maths — pure and client-safe (no Node-only imports, no env reads
// except through the optional `env` argument).
// Source of truth: the owner's pricing brief rev. 7 (21 December 2026).

import { AppError } from "../http/appError.ts";

export const BILLING = {
  unitUsd: 10,
  baseUsd: 50,
  brandUsd: 30,
  baseCredits: 1000,
  creditBlock: 1000,
  creditBlockUsd: 10,
  minBrands: 1,
  maxBrands: 10,
  minCredits: 1000,
  maxCredits: 20000,
  questionsPerBrand: 30,
  annualMonthsCharged: 10,
  topupBlockCredits: 1000,
  topupBlockUsd: 10,
  maxTopupBlocks: 20,
  topupExpiryMonths: 12,
  gstRate: 0.18,
  rbiAutoDebitLimitPaise: 1_500_000,
  defaultInrUnitPaise: 88_000,
  invoiceGraceDays: 3,
  renewalNoticeDays: 7,
} as const;

export type Currency = "INR" | "USD";
export type BillingInterval = "month" | "year";
export type BillingMode = "subscription" | "invoice";
export type PlanSelection = { brands: number; credits: number };

export type PriceBreakdown = {
  currency: Currency;
  interval: BillingInterval;
  units: number;
  baseMinor: number;
  taxMinor: number;
  totalMinor: number;
  /**
   * Per-unit total for one month, including tax: INR `round(unitPaise × 1.18)`,
   * USD 1000 cents. The period total is `units × unitTotalMinor` for a month and
   * `units × unitTotalMinor × 10` for a year.
   */
  unitTotalMinor: number;
  monthlyUsd: number;
};

export const PRESETS: ReadonlyArray<{
  id: "solo" | "research" | "two" | "team" | "agency";
  label: string;
  brands: number;
  credits: number;
}> = [
  { id: "solo", label: "Solo", brands: 1, credits: 1000 },
  { id: "research", label: "Research-heavy", brands: 1, credits: 4000 },
  { id: "two", label: "Two brands", brands: 2, credits: 1000 },
  { id: "team", label: "Team", brands: 3, credits: 3000 },
  { id: "agency", label: "Agency", brands: 5, credits: 4000 },
];

function invalidPlan(
  message = "Choose between 1 and 10 brands and between 1,000 and 20,000 credits in steps of 1,000.",
): AppError {
  return new AppError(400, "invalid_plan", message);
}

function invalidTopup(message = "Choose between 1 and 20 top-up blocks."): AppError {
  return new AppError(400, "invalid_topup", message);
}

function assertCurrency(currency: unknown): asserts currency is Currency {
  if (currency !== "INR" && currency !== "USD") {
    throw invalidPlan("Choose INR or USD.");
  }
}

export function validateSelection(sel: unknown): PlanSelection {
  if (typeof sel !== "object" || sel === null || Array.isArray(sel)) {
    throw invalidPlan();
  }
  const { brands, credits } = sel as { brands?: unknown; credits?: unknown };
  if (
    typeof brands !== "number" ||
    !Number.isInteger(brands) ||
    brands < BILLING.minBrands ||
    brands > BILLING.maxBrands ||
    typeof credits !== "number" ||
    !Number.isInteger(credits) ||
    credits < BILLING.minCredits ||
    credits > BILLING.maxCredits ||
    (credits - BILLING.minCredits) % BILLING.creditBlock !== 0
  ) {
    throw invalidPlan();
  }
  return { brands, credits };
}

function priceUsdForValid(sel: PlanSelection): number {
  return (
    BILLING.baseUsd +
    BILLING.brandUsd * (sel.brands - BILLING.minBrands) +
    BILLING.creditBlockUsd * ((sel.credits - BILLING.baseCredits) / BILLING.creditBlock)
  );
}

function unitsForValid(sel: PlanSelection): number {
  return priceUsdForValid(sel) / BILLING.unitUsd;
}

export function monthlyPriceUsd(sel: PlanSelection): number {
  return priceUsdForValid(validateSelection(sel));
}

export function unitsFor(sel: PlanSelection): number {
  return unitsForValid(validateSelection(sel));
}

export function inrUnitPaise(env?: Record<string, string | undefined>): number {
  const raw = env?.BILLING_INR_UNIT_PAISE;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
      const value = Number(trimmed);
      if (Number.isInteger(value) && value >= 1000 && value <= 10_000_000) {
        return value;
      }
    }
  }
  return BILLING.defaultInrUnitPaise;
}

export function priceFor(
  sel: PlanSelection,
  currency: Currency,
  interval: BillingInterval,
  env?: Record<string, string | undefined>,
): PriceBreakdown {
  const selection = validateSelection(sel);
  assertCurrency(currency);
  if (interval !== "month" && interval !== "year") {
    throw invalidPlan("Choose monthly or annual billing.");
  }
  const units = unitsForValid(selection);
  const monthlyUsd = units * BILLING.unitUsd;
  const months = interval === "year" ? BILLING.annualMonthsCharged : 1;

  if (currency === "INR") {
    const unitPaise = inrUnitPaise(env);
    const unitTotalMinor = Math.round(unitPaise * (1 + BILLING.gstRate));
    const baseMinor = units * unitPaise * months;
    const totalMinor = units * unitTotalMinor * months;
    return {
      currency,
      interval,
      units,
      baseMinor,
      taxMinor: totalMinor - baseMinor,
      totalMinor,
      unitTotalMinor,
      monthlyUsd,
    };
  }

  const unitTotalMinor = BILLING.unitUsd * 100;
  const baseMinor = units * unitTotalMinor * months;
  return {
    currency,
    interval,
    units,
    baseMinor,
    taxMinor: 0,
    totalMinor: baseMinor,
    unitTotalMinor,
    monthlyUsd,
  };
}

export function billingModeFor(price: PriceBreakdown): BillingMode {
  if (price.interval === "year") return "invoice";
  if (price.currency === "INR" && price.totalMinor > BILLING.rbiAutoDebitLimitPaise) {
    return "invoice";
  }
  return "subscription";
}

function prorateDelta(
  delta: number,
  periodStart: Date,
  periodEnd: Date,
  now: Date,
): number {
  if (!Number.isFinite(delta) || delta <= 0) return 0;
  const start = periodStart.getTime();
  const end = periodEnd.getTime();
  const current = now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(current)) return 0;
  const periodSeconds = (end - start) / 1000;
  if (periodSeconds <= 0) return 0;
  const remainingSeconds = Math.min(periodSeconds, Math.max(0, (end - current) / 1000));
  if (remainingSeconds <= 0) return 0;
  // Multiply before dividing and subtract a tiny epsilon so exact integer
  // boundaries do not round up from floating-point noise.
  return Math.max(0, Math.ceil((delta * remainingSeconds) / periodSeconds - 1e-9));
}

export function prorateMinor(i: {
  oldTotalMinor: number;
  newTotalMinor: number;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): number {
  return prorateDelta(i.newTotalMinor - i.oldTotalMinor, i.periodStart, i.periodEnd, i.now);
}

export function proratedCredits(i: {
  oldCredits: number;
  newCredits: number;
  periodStart: Date;
  periodEnd: Date;
  now: Date;
}): number {
  return prorateDelta(i.newCredits - i.oldCredits, i.periodStart, i.periodEnd, i.now);
}

export function topupPrice(
  blocks: number,
  currency: Currency,
  env?: Record<string, string | undefined>,
): { blocks: number; credits: number; baseMinor: number; taxMinor: number; totalMinor: number } {
  if (
    typeof blocks !== "number" ||
    !Number.isInteger(blocks) ||
    blocks < 1 ||
    blocks > BILLING.maxTopupBlocks
  ) {
    throw invalidTopup();
  }
  if (currency !== "INR" && currency !== "USD") {
    throw invalidTopup("Choose INR or USD.");
  }
  const credits = blocks * BILLING.topupBlockCredits;
  if (currency === "INR") {
    const unitPaise = inrUnitPaise(env);
    const unitTotalMinor = Math.round(unitPaise * (1 + BILLING.gstRate));
    const baseMinor = blocks * unitPaise;
    const totalMinor = blocks * unitTotalMinor;
    return { blocks, credits, baseMinor, taxMinor: totalMinor - baseMinor, totalMinor };
  }
  const perBlockMinor = BILLING.topupBlockUsd * 100;
  const baseMinor = blocks * perBlockMinor;
  return { blocks, credits, baseMinor, taxMinor: 0, totalMinor: baseMinor };
}

export function formatMinor(minor: number, currency: Currency): string {
  const rounded = Math.round(minor);
  const hasFraction = Math.abs(rounded) % 100 !== 0;
  return new Intl.NumberFormat(currency === "INR" ? "en-IN" : "en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: hasFraction ? 2 : 0,
  }).format(rounded / 100);
}

export function addMonthsUtc(d: Date, n: number): Date {
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + n;
  const day = d.getUTCDate();
  const hours = d.getUTCHours();
  const minutes = d.getUTCMinutes();
  const seconds = d.getUTCSeconds();
  const ms = d.getUTCMilliseconds();
  const firstOfTarget = new Date(Date.UTC(year, month, 1, hours, minutes, seconds, ms));
  const targetYear = firstOfTarget.getUTCFullYear();
  const targetMonth = firstOfTarget.getUTCMonth();
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(targetYear, targetMonth, Math.min(day, lastDay), hours, minutes, seconds, ms),
  );
}
