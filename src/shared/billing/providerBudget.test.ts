import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  COSTS,
  brandScanBudgetUsd,
  coverage,
  monthlyCapUsd,
  perplexityAnswerUsd,
  plansCoverable,
  providerBudget,
} from "./providerBudget.ts";

function assertClose(actual: number, expected: number, tolerance = 1e-9, label = "") {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${label} expected ${actual} to be within ${tolerance} of ${expected}`,
  );
}

describe("src/shared/billing/providerBudget.ts", () => {
  it("exposes the cost constants from the brief", () => {
    assert.deepEqual(COSTS, {
      dfsAnswerUsd: 0.0012,
      cheapEngines: 4,
      retryBuffer: 1.25,
      weeksPerMonth: 4.33,
      creditCostCapUsd: 0.0025,
      defaultPerplexityUsd: 0.0055,
    });
  });

  it("perplexityAnswerUsd reads BILLING_PERPLEXITY_ANSWER_USD in (0, 1], else 0.0055", () => {
    assert.equal(perplexityAnswerUsd(), 0.0055);
    assert.equal(perplexityAnswerUsd({}), 0.0055);
    assert.equal(perplexityAnswerUsd({ BILLING_PERPLEXITY_ANSWER_USD: "0.01" }), 0.01);
    assert.equal(perplexityAnswerUsd({ BILLING_PERPLEXITY_ANSWER_USD: " 0.004 " }), 0.004);
    assert.equal(perplexityAnswerUsd({ BILLING_PERPLEXITY_ANSWER_USD: "1" }), 1);
    for (const bad of ["0", "-0.1", "1.0001", "abc", "", "Infinity"]) {
      assert.equal(
        perplexityAnswerUsd({ BILLING_PERPLEXITY_ANSWER_USD: bad }),
        0.0055,
        `bad env value ${bad}`,
      );
    }
  });

  it("AC-05: brandScanBudgetUsd = 30 x 4.33 x (4 x 0.0012 + P) x 1.25 (~$1.672)", () => {
    const budget = brandScanBudgetUsd();
    const expectedTotal = 30 * 4.33 * (4 * 0.0012 + 0.0055) * 1.25;
    assertClose(budget.totalUsd, expectedTotal, 1e-12, "totalUsd");
    assertClose(budget.totalUsd, 1.6724625, 1e-9, "totalUsd");
    assert.equal(Math.round(budget.totalUsd * 1000) / 1000, 1.672);
    assertClose(budget.dataforseoUsd, 30 * 4.33 * 4 * 0.0012 * 1.25, 1e-12, "dataforseoUsd");
    assertClose(budget.dataforseoUsd, 0.7794, 1e-9, "dataforseoUsd");
    assertClose(budget.openrouterUsd, 30 * 4.33 * 0.0055 * 1.25, 1e-12, "openrouterUsd");
    assertClose(budget.openrouterUsd, 0.8930625, 1e-9, "openrouterUsd");
    assertClose(budget.dataforseoUsd + budget.openrouterUsd, budget.totalUsd, 1e-12, "pool sum");
  });

  it("AC-05: brandScanBudgetUsd honors BILLING_PERPLEXITY_ANSWER_USD", () => {
    const budget = brandScanBudgetUsd({ BILLING_PERPLEXITY_ANSWER_USD: "0.01" });
    assertClose(budget.totalUsd, 30 * 4.33 * (4 * 0.0012 + 0.01) * 1.25, 1e-12, "totalUsd");
    assertClose(budget.totalUsd, 2.40315, 1e-9, "totalUsd");
    assertClose(budget.openrouterUsd, 30 * 4.33 * 0.01 * 1.25, 1e-12, "openrouterUsd");
    assertClose(budget.openrouterUsd, 1.62375, 1e-9, "openrouterUsd");
    assertClose(budget.dataforseoUsd, 0.7794, 1e-9, "dataforseoUsd");
  });

  it("AC-05: Solo providerBudget = $1.67 scans + $2.50 credits = ~$4.17", () => {
    const solo = providerBudget({ brands: 1, creditsPerMonth: 1000 });
    assertClose(solo.scansUsd, 1.6724625, 1e-9, "scansUsd");
    assert.equal(solo.creditsUsd, 2.5);
    assertClose(solo.totalUsd, 4.1724625, 1e-9, "totalUsd");
    assert.equal(Math.round(solo.totalUsd * 100) / 100, 4.17);
    // Perplexity's share of scans is OpenRouter; cheap engines + credits are DataForSEO.
    assertClose(solo.byPool.openrouter, 0.8930625, 1e-9, "openrouter");
    assertClose(solo.byPool.dataforseo, 0.7794 + 2.5, 1e-9, "dataforseo");
    assertClose(solo.byPool.openrouter + solo.byPool.dataforseo, solo.totalUsd, 1e-12, "pool sum");
  });

  it("providerBudget scales scans by brands and includes top-up credits", () => {
    const budget = providerBudget({
      brands: 3,
      creditsPerMonth: 3000,
      topupCredits: 2000,
    });
    assertClose(budget.scansUsd, 3 * 1.6724625, 1e-9, "scansUsd");
    assertClose(budget.creditsUsd, (3000 + 2000) * 0.0025, 1e-12, "creditsUsd");
    assert.equal(budget.creditsUsd, 12.5);
    assertClose(budget.totalUsd, 3 * 1.6724625 + 12.5, 1e-9, "totalUsd");
    assertClose(budget.byPool.openrouter, 3 * 0.8930625, 1e-9, "openrouter");
    assertClose(budget.byPool.dataforseo, 3 * 0.7794 + 12.5, 1e-9, "dataforseo");
    assertClose(budget.byPool.openrouter + budget.byPool.dataforseo, budget.totalUsd, 1e-12, "pool sum");
  });

  it("AC-23: monthlyCapUsd = 2 x brand scan budget + credits x 0.0025, rounded UP to cents", () => {
    // Raw Solo value: 2 * 1.6724625 + 2.5 = 5.844925 -> rounds up to 5.85 (not 5.84).
    assert.equal(monthlyCapUsd({ brands: 1, creditsPerMonth: 1000, topupCredits: 0 }), 5.85);
    assert.equal(monthlyCapUsd({ brands: 1, creditsPerMonth: 3000, topupCredits: 0 }), 10.85);
    assert.equal(monthlyCapUsd({ brands: 5, creditsPerMonth: 4000, topupCredits: 0 }), 13.35);
    assert.equal(monthlyCapUsd({ brands: 1, creditsPerMonth: 1000, topupCredits: 1000 }), 8.35);
    // The cap is per workspace, so it does not scale with the plan's brand count.
    assert.equal(
      monthlyCapUsd({ brands: 1, creditsPerMonth: 1000, topupCredits: 0 }),
      monthlyCapUsd({ brands: 10, creditsPerMonth: 1000, topupCredits: 0 }),
    );
    // env P=0.01: 2 * 2.40315 + 2.5 = 7.3063 -> 7.31
    assert.equal(
      monthlyCapUsd({
        brands: 1,
        creditsPerMonth: 1000,
        topupCredits: 0,
        env: { BILLING_PERPLEXITY_ANSWER_USD: "0.01" },
      }),
      7.31,
    );
  });

  it("AC-25: coverage classifies unknown, short, low and ok pools and reports shortfall", () => {
    const healthy = coverage({
      balances: { dataforseo: 100, openrouter: 200 },
      committed: { dataforseo: 40, openrouter: 150 },
      minHeadroomUsd: 25,
    });
    assert.deepEqual(healthy, {
      pools: [
        {
          provider: "dataforseo",
          balanceUsd: 100,
          committedUsd: 40,
          headroomUsd: 60,
          status: "ok",
        },
        {
          provider: "openrouter",
          balanceUsd: 200,
          committedUsd: 150,
          headroomUsd: 50,
          status: "ok",
        },
      ],
      shortfall: false,
    });

    // null balance -> unknown, headroom null, no shortfall; low pool still flagged low.
    const unknownAndLow = coverage({
      balances: { dataforseo: null, openrouter: 10 },
      committed: { dataforseo: 40, openrouter: 0 },
      minHeadroomUsd: 25,
    });
    assert.deepEqual(unknownAndLow, {
      pools: [
        {
          provider: "dataforseo",
          balanceUsd: null,
          committedUsd: 40,
          headroomUsd: null,
          status: "unknown",
        },
        {
          provider: "openrouter",
          balanceUsd: 10,
          committedUsd: 0,
          headroomUsd: 10,
          status: "low",
        },
      ],
      shortfall: false,
    });

    // headroom < 0 -> short and shortfall true (even when the other pool is ok).
    const short = coverage({
      balances: { dataforseo: 49.99, openrouter: 200 },
      committed: { dataforseo: 50, openrouter: 100 },
      minHeadroomUsd: 25,
    });
    assert.equal(short.pools[0].status, "short");
    assert.ok(Math.abs(short.pools[0].headroomUsd! - -0.01) < 1e-9);
    assert.equal(short.pools[1].status, "ok");
    assert.equal(short.shortfall, true);

    // Exactly at minHeadroom is ok; just below it is low.
    const atThreshold = coverage({
      balances: { dataforseo: 125, openrouter: 124.99 },
      committed: { dataforseo: 100, openrouter: 100 },
      minHeadroomUsd: 25,
    });
    assert.equal(atThreshold.pools[0].status, "ok");
    assert.equal(atThreshold.pools[1].status, "low");
    assert.equal(atThreshold.shortfall, false);

    // Zero headroom with zero minHeadroom is ok; with a positive minHeadroom it is low.
    assert.equal(
      coverage({
        balances: { dataforseo: 50, openrouter: 50 },
        committed: { dataforseo: 50, openrouter: 50 },
        minHeadroomUsd: 0,
      }).pools[0].status,
      "ok",
    );
    assert.equal(
      coverage({
        balances: { dataforseo: 50, openrouter: 50 },
        committed: { dataforseo: 50, openrouter: 50 },
        minHeadroomUsd: 25,
      }).pools[0].status,
      "low",
    );

    // Both balances unknown -> both unknown and no shortfall.
    const allUnknown = coverage({
      balances: { dataforseo: null, openrouter: null },
      committed: { dataforseo: 10, openrouter: 10 },
      minHeadroomUsd: 25,
    });
    assert.deepEqual(
      allUnknown.pools.map((pool) => pool.status),
      ["unknown", "unknown"],
    );
    assert.equal(allUnknown.shortfall, false);
  });

  it("AC-24: plansCoverable = floor(headroom / plan budget), never negative", () => {
    // Solo budget is 4.1724625: ten Solo plans need 41.724625.
    assert.equal(plansCoverable(41.72, { brands: 1, credits: 1000 }), 9);
    assert.equal(plansCoverable(41.73, { brands: 1, credits: 1000 }), 10);
    assert.equal(plansCoverable(4.17, { brands: 1, credits: 1000 }), 0);
    assert.equal(plansCoverable(4.18, { brands: 1, credits: 1000 }), 1);
    assert.equal(plansCoverable(1000, { brands: 1, credits: 1000 }), 239);
    assert.equal(plansCoverable(100, { brands: 2, credits: 1000 }), 17);
    assert.equal(plansCoverable(0, { brands: 1, credits: 1000 }), 0);
    assert.equal(plansCoverable(-10, { brands: 1, credits: 1000 }), 0);
    // Higher Perplexity cost fits fewer plans: budget 2.40315 + 2.5 = 4.90315 -> 20.
    assert.equal(
      plansCoverable(100, { brands: 1, credits: 1000 }, { BILLING_PERPLEXITY_ANSWER_USD: "0.01" }),
      20,
    );
  });
});
