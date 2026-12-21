import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../http/appError.ts";
import {
  BILLING,
  PRESETS,
  addMonthsUtc,
  billingModeFor,
  formatMinor,
  inrUnitPaise,
  monthlyPriceUsd,
  priceFor,
  prorateMinor,
  proratedCredits,
  topupPrice,
  unitsFor,
  validateSelection,
  type PriceBreakdown,
} from "./plans.ts";

function assertInvalidPlan(err: unknown): boolean {
  assert.ok(err instanceof AppError, "expected AppError");
  assert.equal(err.status, 400);
  assert.equal(err.code, "invalid_plan");
  return true;
}

function assertInvalidTopup(err: unknown): boolean {
  assert.ok(err instanceof AppError, "expected AppError");
  assert.equal(err.status, 400);
  assert.equal(err.code, "invalid_topup");
  return true;
}

describe("src/shared/billing/plans.ts", () => {
  it("exposes the pricing constants from the brief", () => {
    assert.deepEqual(BILLING, {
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
    });
  });

  it("defines the five presets with their prices", () => {
    assert.deepEqual(PRESETS, [
      { id: "solo", label: "Solo", brands: 1, credits: 1000 },
      { id: "research", label: "Research-heavy", brands: 1, credits: 4000 },
      { id: "two", label: "Two brands", brands: 2, credits: 1000 },
      { id: "team", label: "Team", brands: 3, credits: 3000 },
      { id: "agency", label: "Agency", brands: 5, credits: 4000 },
    ]);
    assert.deepEqual(
      PRESETS.map((preset) => monthlyPriceUsd(preset)),
      [50, 80, 80, 130, 200],
    );
  });

  it("AC-01: monthlyPriceUsd = 50 + 30(brands-1) + 10(credits-1000)/1000", () => {
    assert.equal(monthlyPriceUsd({ brands: 1, credits: 1000 }), 50);
    assert.equal(monthlyPriceUsd({ brands: 1, credits: 4000 }), 80);
    assert.equal(monthlyPriceUsd({ brands: 2, credits: 1000 }), 80);
    assert.equal(monthlyPriceUsd({ brands: 3, credits: 3000 }), 130);
    assert.equal(monthlyPriceUsd({ brands: 5, credits: 4000 }), 200);
    assert.equal(monthlyPriceUsd({ brands: 10, credits: 1000 }), 320);
    assert.equal(monthlyPriceUsd({ brands: 1, credits: 20000 }), 240);
    assert.equal(monthlyPriceUsd({ brands: 10, credits: 20000 }), 510);
  });

  it("AC-01: unitsFor is price / 10", () => {
    assert.equal(unitsFor({ brands: 1, credits: 1000 }), 5);
    assert.equal(unitsFor({ brands: 1, credits: 4000 }), 8);
    assert.equal(unitsFor({ brands: 2, credits: 1000 }), 8);
    assert.equal(unitsFor({ brands: 3, credits: 3000 }), 13);
    assert.equal(unitsFor({ brands: 5, credits: 4000 }), 20);
    assert.equal(unitsFor({ brands: 10, credits: 20000 }), 51);
  });

  it("AC-01: validateSelection accepts valid selections and rejects everything else with invalid_plan", () => {
    assert.deepEqual(validateSelection({ brands: 1, credits: 1000 }), { brands: 1, credits: 1000 });
    assert.deepEqual(validateSelection({ brands: 10, credits: 20000 }), { brands: 10, credits: 20000 });
    assert.deepEqual(validateSelection({ brands: 2, credits: 3000 }), { brands: 2, credits: 3000 });

    const invalid: unknown[] = [
      null,
      undefined,
      "solo",
      42,
      [],
      {},
      { brands: 0, credits: 1000 },
      { brands: 11, credits: 1000 },
      { brands: 1.5, credits: 1000 },
      { brands: "1", credits: 1000 },
      { brands: Number.NaN, credits: 1000 },
      { brands: 1, credits: 0 },
      { brands: 1, credits: 500 },
      { brands: 1, credits: 999 },
      { brands: 1, credits: 1500 },
      { brands: 1, credits: 21000 },
      { brands: 1, credits: 1000.5 },
      { brands: 1, credits: "1000" },
      { brands: undefined, credits: 1000 },
      { brands: 1, credits: undefined },
    ];
    for (const sel of invalid) {
      assert.throws(() => validateSelection(sel), assertInvalidPlan);
    }
  });

  it("AC-01: monthlyPriceUsd and unitsFor reject invalid selections", () => {
    assert.throws(() => monthlyPriceUsd({ brands: 0, credits: 1000 }), assertInvalidPlan);
    assert.throws(() => monthlyPriceUsd({ brands: 1, credits: 1500 }), assertInvalidPlan);
    assert.throws(() => unitsFor({ brands: 11, credits: 1000 }), assertInvalidPlan);
    assert.throws(() => unitsFor({ brands: 1, credits: 20001 }), assertInvalidPlan);
  });

  it("reads BILLING_INR_UNIT_PAISE within 1000..10,000,000, else defaults to 88000", () => {
    assert.equal(inrUnitPaise(), 88000);
    assert.equal(inrUnitPaise({}), 88000);
    assert.equal(inrUnitPaise({ BILLING_INR_UNIT_PAISE: "103840" }), 103840);
    assert.equal(inrUnitPaise({ BILLING_INR_UNIT_PAISE: " 90000 " }), 90000);
    assert.equal(inrUnitPaise({ BILLING_INR_UNIT_PAISE: "1000" }), 1000);
    assert.equal(inrUnitPaise({ BILLING_INR_UNIT_PAISE: "10000000" }), 10_000_000);
    for (const bad of ["999", "10000001", "88000.5", "abc", "", "0", "-88000", "1e5"]) {
      assert.equal(inrUnitPaise({ BILLING_INR_UNIT_PAISE: bad }), 88000, `bad env value ${bad}`);
    }
  });

  it("AC-02 USD: units x 1000 cents a month, units x 10000 a year, no tax", () => {
    assert.deepEqual(priceFor({ brands: 1, credits: 1000 }, "USD", "month"), {
      currency: "USD",
      interval: "month",
      units: 5,
      baseMinor: 5000,
      taxMinor: 0,
      totalMinor: 5000,
      unitTotalMinor: 1000,
      monthlyUsd: 50,
    });
    assert.deepEqual(priceFor({ brands: 1, credits: 1000 }, "USD", "year"), {
      currency: "USD",
      interval: "year",
      units: 5,
      baseMinor: 50000,
      taxMinor: 0,
      totalMinor: 50000,
      unitTotalMinor: 1000,
      monthlyUsd: 50,
    });
    const teamMonth = priceFor({ brands: 3, credits: 3000 }, "USD", "month");
    assert.equal(teamMonth.units, 13);
    assert.equal(teamMonth.totalMinor, 13000);
    assert.equal(teamMonth.baseMinor, 13000);
    assert.equal(teamMonth.taxMinor, 0);
    assert.equal(teamMonth.monthlyUsd, 130);

    const teamYear = priceFor({ brands: 3, credits: 3000 }, "USD", "year");
    assert.equal(teamYear.units, 13);
    assert.equal(teamYear.totalMinor, 130000);
    assert.equal(teamYear.baseMinor, 130000);
    assert.equal(teamYear.taxMinor, 0);
    assert.equal(teamYear.monthlyUsd, 130);

    const agencyMonth = priceFor({ brands: 5, credits: 4000 }, "USD", "month");
    assert.equal(agencyMonth.units, 20);
    assert.equal(agencyMonth.totalMinor, 20000);
    assert.equal(agencyMonth.monthlyUsd, 200);
  });

  it("AC-02 INR: GST-inclusive unit total, period total and tax", () => {
    assert.deepEqual(priceFor({ brands: 1, credits: 1000 }, "INR", "month"), {
      currency: "INR",
      interval: "month",
      units: 5,
      baseMinor: 440000,
      taxMinor: 79200,
      totalMinor: 519200,
      unitTotalMinor: 103840,
      monthlyUsd: 50,
    });

    const teamMonth = priceFor({ brands: 3, credits: 3000 }, "INR", "month");
    assert.equal(teamMonth.units, 13);
    assert.equal(teamMonth.unitTotalMinor, 103840);
    assert.equal(teamMonth.totalMinor, 1_349_920);
    assert.equal(teamMonth.baseMinor, 1_144_000);
    assert.equal(teamMonth.taxMinor, 205_920);

    const agencyMonth = priceFor({ brands: 5, credits: 4000 }, "INR", "month");
    assert.equal(agencyMonth.units, 20);
    assert.equal(agencyMonth.unitTotalMinor, 103840);
    assert.equal(agencyMonth.totalMinor, 2_076_800);
    assert.equal(agencyMonth.baseMinor, 1_760_000);
    assert.equal(agencyMonth.taxMinor, 316_800);
    assert.equal(agencyMonth.monthlyUsd, 200);

    const soloYear = priceFor({ brands: 1, credits: 1000 }, "INR", "year");
    assert.equal(soloYear.totalMinor, 5_192_000);
    assert.equal(soloYear.baseMinor, 4_400_000);
    assert.equal(soloYear.taxMinor, 792_000);
    assert.equal(soloYear.unitTotalMinor, 103840);

    const teamYear = priceFor({ brands: 3, credits: 3000 }, "INR", "year");
    assert.equal(teamYear.totalMinor, 13_499_200);
    assert.equal(teamYear.baseMinor, 11_440_000);
    assert.equal(teamYear.taxMinor, 2_059_200);
  });

  it("AC-02: honors a custom BILLING_INR_UNIT_PAISE and rounds the unit total", () => {
    const custom = priceFor({ brands: 1, credits: 1000 }, "INR", "month", {
      BILLING_INR_UNIT_PAISE: "100000",
    });
    assert.equal(custom.unitTotalMinor, 118000);
    assert.equal(custom.baseMinor, 500000);
    assert.equal(custom.totalMinor, 590000);
    assert.equal(custom.taxMinor, 90000);

    const rounded = priceFor({ brands: 1, credits: 1000 }, "INR", "month", {
      BILLING_INR_UNIT_PAISE: "88001",
    });
    // 88001 * 1.18 = 103841.18 -> 103841
    assert.equal(rounded.unitTotalMinor, 103841);
    assert.equal(rounded.baseMinor, 440005);
    assert.equal(rounded.totalMinor, 519205);
    assert.equal(rounded.taxMinor, 79200);

    // The INR env var never affects USD prices.
    const usd = priceFor({ brands: 1, credits: 1000 }, "USD", "month", {
      BILLING_INR_UNIT_PAISE: "100000",
    });
    assert.equal(usd.totalMinor, 5000);
  });

  it("priceFor rejects unknown currencies and intervals", () => {
    assert.throws(
      () => priceFor({ brands: 1, credits: 1000 }, "EUR" as unknown as "INR", "month"),
      assertInvalidPlan,
    );
    assert.throws(
      () => priceFor({ brands: 1, credits: 1000 }, "USD", "week" as unknown as "month"),
      assertInvalidPlan,
    );
  });

  it("AC-03: billingModeFor uses subscription unless annual or INR monthly over 1,500,000 paise", () => {
    assert.equal(billingModeFor(priceFor({ brands: 1, credits: 1000 }, "INR", "month")), "subscription");
    assert.equal(billingModeFor(priceFor({ brands: 3, credits: 3000 }, "INR", "month")), "subscription");
    // Agency INR month: 2,076,800 paise > 1,500,000 -> invoice.
    assert.equal(billingModeFor(priceFor({ brands: 5, credits: 4000 }, "INR", "month")), "invoice");
    assert.equal(billingModeFor(priceFor({ brands: 1, credits: 1000 }, "INR", "year")), "invoice");
    assert.equal(billingModeFor(priceFor({ brands: 1, credits: 1000 }, "USD", "month")), "subscription");
    assert.equal(billingModeFor(priceFor({ brands: 10, credits: 20000 }, "USD", "month")), "subscription");
    assert.equal(billingModeFor(priceFor({ brands: 1, credits: 1000 }, "USD", "year")), "invoice");

    // The RBI limit is strictly greater-than; at the limit auto-debit is allowed.
    const atLimit: PriceBreakdown = {
      currency: "INR",
      interval: "month",
      units: 5,
      baseMinor: 1_271_186,
      taxMinor: 228_814,
      totalMinor: 1_500_000,
      unitTotalMinor: 103840,
      monthlyUsd: 50,
    };
    assert.equal(billingModeFor(atLimit), "subscription");
    assert.equal(billingModeFor({ ...atLimit, totalMinor: 1_500_001 }), "invoice");
    // The paise limit only applies to INR.
    assert.equal(billingModeFor({ ...atLimit, currency: "USD", totalMinor: 1_500_001 }), "subscription");
    assert.equal(billingModeFor({ ...atLimit, interval: "year" }), "invoice");
  });

  it("AC-04: prorateMinor charges the remaining fraction, rounding up, never negative", () => {
    const periodStart = new Date("2026-01-01T00:00:00.000Z");
    const periodEnd = new Date("2026-01-31T00:00:00.000Z"); // 30 days
    const half = new Date("2026-01-16T00:00:00.000Z"); // 15 days remaining

    assert.equal(
      prorateMinor({ oldTotalMinor: 5000, newTotalMinor: 10000, periodStart, periodEnd, now: periodStart }),
      5000,
    );
    assert.equal(
      prorateMinor({ oldTotalMinor: 5000, newTotalMinor: 10000, periodStart, periodEnd, now: half }),
      2500,
    );
    // One second left on a 30-day period: 5000 cents * 1 / 2592000 = 0.0019 -> ceil 1.
    assert.equal(
      prorateMinor({
        oldTotalMinor: 5000,
        newTotalMinor: 10000,
        periodStart,
        periodEnd,
        now: new Date("2026-01-30T23:59:59.000Z"),
      }),
      1,
    );
    assert.equal(
      prorateMinor({ oldTotalMinor: 5000, newTotalMinor: 10000, periodStart, periodEnd, now: periodEnd }),
      0,
    );
    assert.equal(
      prorateMinor({
        oldTotalMinor: 5000,
        newTotalMinor: 10000,
        periodStart,
        periodEnd,
        now: new Date("2026-02-01T00:00:00.000Z"),
      }),
      0,
    );
    // Downgrades and equal totals charge nothing.
    assert.equal(
      prorateMinor({ oldTotalMinor: 10000, newTotalMinor: 5000, periodStart, periodEnd, now: half }),
      0,
    );
    assert.equal(
      prorateMinor({ oldTotalMinor: 5000, newTotalMinor: 5000, periodStart, periodEnd, now: half }),
      0,
    );
    // Before the period starts the whole difference is due (fraction clamped to 1).
    assert.equal(
      prorateMinor({
        oldTotalMinor: 5000,
        newTotalMinor: 10000,
        periodStart,
        periodEnd,
        now: new Date("2025-12-31T00:00:00.000Z"),
      }),
      5000,
    );

    // Uneven split rounds up: 600s period, 300s remaining, 5 cents -> ceil(2.5) = 3.
    const start = new Date("2026-01-01T12:00:00.000Z");
    const end = new Date("2026-01-01T12:10:00.000Z");
    const now = new Date("2026-01-01T12:05:00.000Z");
    assert.equal(prorateMinor({ oldTotalMinor: 0, newTotalMinor: 5, periodStart: start, periodEnd: end, now }), 3);
    // A non-positive period never produces a charge.
    assert.equal(prorateMinor({ oldTotalMinor: 0, newTotalMinor: 5, periodStart: end, periodEnd: start, now }), 0);
  });

  it("AC-04: proratedCredits charges the remaining fraction, rounding up, never negative", () => {
    const periodStart = new Date("2026-01-01T00:00:00.000Z");
    const periodEnd = new Date("2026-01-31T00:00:00.000Z");
    const half = new Date("2026-01-16T00:00:00.000Z");

    assert.equal(
      proratedCredits({ oldCredits: 1000, newCredits: 4000, periodStart, periodEnd, now: periodStart }),
      3000,
    );
    assert.equal(
      proratedCredits({ oldCredits: 1000, newCredits: 4000, periodStart, periodEnd, now: half }),
      1500,
    );
    assert.equal(
      proratedCredits({ oldCredits: 1000, newCredits: 4000, periodStart, periodEnd, now: periodEnd }),
      0,
    );
    assert.equal(
      proratedCredits({
        oldCredits: 1000,
        newCredits: 4000,
        periodStart,
        periodEnd,
        now: new Date("2026-02-01T00:00:00.000Z"),
      }),
      0,
    );
    assert.equal(
      proratedCredits({ oldCredits: 4000, newCredits: 1000, periodStart, periodEnd, now: half }),
      0,
    );

    const start = new Date("2026-01-01T12:00:00.000Z");
    const end = new Date("2026-01-01T12:10:00.000Z");
    const now = new Date("2026-01-01T12:05:00.000Z");
    // ceil(5 * 300 / 600) = 3
    assert.equal(proratedCredits({ oldCredits: 0, newCredits: 5, periodStart: start, periodEnd: end, now }), 3);
  });

  it("AC-22: topupPrice prices 1..20 blocks at $10 (or INR incl. GST) per 1,000 credits", () => {
    assert.deepEqual(topupPrice(1, "USD"), {
      blocks: 1,
      credits: 1000,
      baseMinor: 1000,
      taxMinor: 0,
      totalMinor: 1000,
    });
    assert.deepEqual(topupPrice(20, "USD"), {
      blocks: 20,
      credits: 20000,
      baseMinor: 20000,
      taxMinor: 0,
      totalMinor: 20000,
    });
    assert.deepEqual(topupPrice(1, "INR"), {
      blocks: 1,
      credits: 1000,
      baseMinor: 88000,
      taxMinor: 15840,
      totalMinor: 103840,
    });
    assert.deepEqual(topupPrice(3, "INR"), {
      blocks: 3,
      credits: 3000,
      baseMinor: 264000,
      taxMinor: 47520,
      totalMinor: 311520,
    });
    assert.deepEqual(topupPrice(2, "INR", { BILLING_INR_UNIT_PAISE: "100000" }), {
      blocks: 2,
      credits: 2000,
      baseMinor: 200000,
      taxMinor: 36000,
      totalMinor: 236000,
    });
  });

  it("AC-22: topupPrice throws 400 invalid_topup outside 1..20 blocks", () => {
    for (const bad of [0, 21, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(() => topupPrice(bad, "USD"), assertInvalidTopup);
    }
    assert.throws(() => topupPrice(1, "EUR" as unknown as "INR"), assertInvalidTopup);
  });

  it("formatMinor renders whole amounts without decimals and keeps minor units when present", () => {
    assert.equal(formatMinor(519200, "INR"), "₹5,192");
    assert.equal(formatMinor(5000, "USD"), "$50");
    assert.equal(formatMinor(5025, "USD"), "$50.25");
    assert.equal(formatMinor(0, "USD"), "$0");
    assert.equal(formatMinor(0, "INR"), "₹0");
    assert.equal(formatMinor(103840, "INR"), "₹1,038.40");
    assert.equal(formatMinor(519250, "INR"), "₹5,192.50");
    assert.equal(formatMinor(130000, "USD"), "$1,300");
    assert.equal(formatMinor(20_768_000, "INR"), "₹2,07,680");
    assert.equal(formatMinor(-5000, "USD"), "-$50");
  });

  it("addMonthsUtc clamps to month end, handles leap years and preserves UTC time", () => {
    assert.equal(addMonthsUtc(new Date("2026-01-31T00:00:00.000Z"), 1).toISOString(), "2026-02-28T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2028-01-31T00:00:00.000Z"), 1).toISOString(), "2028-02-29T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-03-31T12:34:56.789Z"), 1).toISOString(), "2026-04-30T12:34:56.789Z");
    assert.equal(addMonthsUtc(new Date("2026-12-15T08:00:00.000Z"), 2).toISOString(), "2027-02-15T08:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-01-31T00:00:00.000Z"), 3).toISOString(), "2026-04-30T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-03-31T00:00:00.000Z"), -1).toISOString(), "2026-02-28T00:00:00.000Z");
    assert.equal(addMonthsUtc(new Date("2026-07-15T00:00:00.000Z"), 0).toISOString(), "2026-07-15T00:00:00.000Z");

    const original = new Date("2026-01-31T05:06:07.008Z");
    const shifted = addMonthsUtc(original, 1);
    assert.equal(original.toISOString(), "2026-01-31T05:06:07.008Z");
    assert.notEqual(shifted, original);
    assert.equal(shifted.toISOString(), "2026-02-28T05:06:07.008Z");
  });
});
