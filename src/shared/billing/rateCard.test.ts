import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as pricedActions from "../pricing/pricedActions.ts";
import { EXPLORE_MODELS } from "../explore.ts";
import "../pricing/actions/index.ts"; // registers every priced action
import {
  CREDIT_USD,
  EXPLORE_MODEL_CREDITS,
  FLOOR_CREDITS_PER_USD,
  RATE_CARD,
  SCAN_ENGINE_CREDITS,
  floorCredits,
  rateCardRows,
  rateFor,
  scanAnswerCredits,
  exploreModelsCredits,
  formatCredits,
} from "./rateCard.ts";

type PricedActionsWithLister = typeof pricedActions & {
  listPricedActionKeys?: () => string[];
};

const EXPECTED_MODES: Record<string, "sync" | "job" | "custom" | "none"> = {
  "ai_visibility.scan.run": "custom",
  "ai_visibility.schedule.save": "none",
  "keywords.research.run": "sync",
  "keywords.serp.run": "sync",
  "keywords.metrics_refresh.run": "job",
  "keywords.clustering.run": "job",
  "domain.lookup.run": "sync",
  "domain.keywords.page": "sync",
  "domain.pages.page": "sync",
  "domain.competitors.run": "sync",
  "local.profile.lookup": "sync",
  "local.listings.search": "sync",
  "local.reviews.collect": "sync",
  "local.updates.collect": "sync",
  "local.questions.collect": "sync",
  "local.serp.search": "sync",
  "local.grid.run": "sync",
  "questions.setup.run": "job",
  "questions.generate.run": "sync",
  "questions.research.run": "sync",
  "backlinks.lookup.run": "sync",
  "backlinks.page": "sync",
  "backlinks.expand_domain": "sync",
  "backlinks.snapshots.track": "none",
  "site_audit.run": "custom",
  "rank_tracking.check.run": "custom",
  "rank_tracking.config.save": "none",
  "rank_tracking.suggestions.run": "sync",
  "rank_tracking.metrics.run": "sync",
  "ai_visibility.explore.run": "custom",
  "content.draft.run": "custom",
};

function creditsFor(
  action: string,
  totalUsd: number,
  units: Array<{ key: string; count: number }> = [],
  input: unknown = {},
  engineAnswers?: Record<string, number>,
): number {
  const entry = RATE_CARD[action];
  assert.ok(entry, `missing RATE_CARD entry for ${action}`);
  const quote: {
    totalUsd: number;
    units: Array<{ key: string; count: number }>;
    engineAnswers?: Record<string, number>;
  } = { totalUsd, units };
  if (engineAnswers !== undefined) quote.engineAnswers = engineAnswers;
  return entry.credits({ quote, input });
}

describe("src/shared/billing/rateCard.ts", () => {
  it("exposes the credit constants", () => {
    assert.equal(CREDIT_USD, 0.01);
    assert.equal(FLOOR_CREDITS_PER_USD, 400);
  });

  it("AC-06: every RATE_CARD key resolves in the live registry", () => {
    for (const key of Object.keys(RATE_CARD)) {
      const action = pricedActions.getPricedAction(key);
      assert.ok(action, `RATE_CARD key ${key} is not a registered priced action`);
      assert.equal(action.key, key);
    }
  });

  it("AC-06 registry parity guard: RATE_CARD keys equal listPricedActionKeys()", () => {
    // Second assertion (works before W4 lands the lister): every card key resolves.
    for (const key of Object.keys(RATE_CARD)) {
      assert.ok(pricedActions.getPricedAction(key), `RATE_CARD key ${key} is not registered`);
    }
    // Contract: W4 (credits worker) adds listPricedActionKeys() to pricedActions.ts.
    const lister = (pricedActions as PricedActionsWithLister).listPricedActionKeys;
    assert.equal(
      typeof lister,
      "function",
      "pricedActions.ts must export listPricedActionKeys(): string[] (W4 contract)",
    );
    const registered = lister!.call(pricedActions).slice().sort();
    assert.deepEqual(Object.keys(RATE_CARD).sort(), registered);
  });

  it("AC-06: every entry is well formed and uses the spec's charge mode", () => {
    assert.equal(Object.keys(RATE_CARD).length, Object.keys(EXPECTED_MODES).length);
    assert.deepEqual(
      Object.fromEntries(Object.entries(RATE_CARD).map(([key, entry]) => [key, entry.mode])),
      EXPECTED_MODES,
    );
    for (const [key, entry] of Object.entries(RATE_CARD)) {
      assert.equal(entry.action, key);
      assert.equal(typeof entry.credits, "function");
      assert.ok(entry.label.length > 0, `${key} label`);
      assert.ok(entry.display.length > 0, `${key} display`);
      assert.ok(
        ["scans", "explorer", "research", "ranks", "audits", "local", "questions", "content"].includes(
          entry.group,
        ),
        `${key} group`,
      );
      assert.equal(rateFor(key), entry);
    }
    assert.equal(rateFor("no.such.action"), null);
    assert.equal(rateFor("toString"), null);
    assert.equal(rateFor("__proto__"), null);
  });

  it("AC-07: floorCredits = ceil(totalUsd x 400 - 1e-9), min 0", () => {
    assert.equal(floorCredits(0), 0);
    assert.equal(floorCredits(-1), 0);
    assert.equal(floorCredits(Number.NaN), 0);
    assert.equal(floorCredits(0.075), 30); // exact boundary must not become 31
    assert.equal(floorCredits(0.0075), 3);
    assert.equal(floorCredits(0.0012), 1);
    assert.equal(floorCredits(0.0025), 1);
    assert.equal(floorCredits(0.0055), 3); // 2.2 -> 3
    assert.equal(floorCredits(0.1), 40);
    assert.equal(floorCredits(0.0001), 1);
    assert.equal(floorCredits(0.0000000001), 1);
    assert.equal(floorCredits(0.000000000001), 0); // below the epsilon
  });

  it("AC-07: scan engine credits (aio/ai_mode/chatgpt/gemini 1, perplexity 10, unknown 10)", () => {
    assert.deepEqual(SCAN_ENGINE_CREDITS, {
      aio: 1,
      ai_mode: 1,
      chatgpt: 1,
      gemini: 1,
      perplexity: 10,
    });
    assert.equal(scanAnswerCredits({}), 0);
    assert.equal(scanAnswerCredits({ perplexity: 2 }), 20);
    assert.equal(scanAnswerCredits({ aio: 1, ai_mode: 1, chatgpt: 1, gemini: 1, perplexity: 1 }), 14);
    assert.equal(scanAnswerCredits({ perplexity: 2, chatgpt: 3, aio: 1 }), 24);
    assert.equal(scanAnswerCredits({ unknown_engine: 2 }), 20);
    assert.equal(scanAnswerCredits({ perplexity: 0, chatgpt: 3 }), 3);

    // scan.run uses engineAnswers when present.
    assert.equal(
      creditsFor(
        "ai_visibility.scan.run",
        0.5,
        [
          { key: "questions", count: 2 },
          { key: "engines", count: 3 },
          { key: "answers", count: 6 },
        ],
        {},
        { perplexity: 2, chatgpt: 3, aio: 1 },
      ),
      24,
    );
    // Without engineAnswers it falls back conservatively to answers x 10.
    assert.equal(
      creditsFor(
        "ai_visibility.scan.run",
        0.5,
        [{ key: "answers", count: 6 }],
        {},
        undefined,
      ),
      60,
    );
    // An explicit empty engineAnswers map is 0, not the fallback.
    assert.equal(
      creditsFor("ai_visibility.scan.run", 0.5, [{ key: "answers", count: 6 }], {}, {}),
      0,
    );
    assert.equal(RATE_CARD["ai_visibility.schedule.save"].credits({ quote: { totalUsd: 5, units: [] }, input: {} }), 0);
  });

  it("a $0 quote (fully cached or reused) costs 0 credits on every max(base, floor) entry", () => {
    for (const action of ["keywords.research.run", "keywords.serp.run", "domain.lookup.run", "backlinks.lookup.run", "local.grid.run", "questions.research.run", "rank_tracking.suggestions.run"]) {
      assert.equal(creditsFor(action, 0), 0, action);
    }
  });

  it("AC-07: research and domain sync/job entries use max(base, floor)", () => {
    assert.equal(creditsFor("keywords.research.run", 0.001), 30);
    assert.equal(creditsFor("keywords.research.run", 0.05), 30); // floor 20
    assert.equal(creditsFor("keywords.research.run", 0.1), 40);

    assert.equal(creditsFor("keywords.serp.run", 0.001, [], { depth: 20 }), 2);
    assert.equal(creditsFor("keywords.serp.run", 0.001, [], { depth: 100 }), 7);
    assert.equal(creditsFor("keywords.serp.run", 0.001, [], {}), 2);
    assert.equal(creditsFor("keywords.serp.run", 0.05, [], { depth: 20 }), 20);
    assert.equal(creditsFor("keywords.serp.run", 0.05, [], { depth: 100 }), 20);

    assert.equal(creditsFor("keywords.metrics_refresh.run", 0.001), 1);
    assert.equal(creditsFor("keywords.metrics_refresh.run", 0.01), 4);
    assert.equal(creditsFor("keywords.clustering.run", 0.001), 5);
    assert.equal(creditsFor("keywords.clustering.run", 0.05), 20);

    assert.equal(creditsFor("domain.lookup.run", 0.001), 15);
    assert.equal(creditsFor("domain.lookup.run", 0.1), 40);
    assert.equal(creditsFor("domain.keywords.page", 0.001), 1);
    assert.equal(creditsFor("domain.keywords.page", 0.02), 8);
    assert.equal(creditsFor("domain.pages.page", 0.001), 1);
    assert.equal(creditsFor("domain.pages.page", 0.02), 8);
    assert.equal(creditsFor("domain.competitors.run", 0.001), 20);
    assert.equal(creditsFor("domain.competitors.run", 0.1), 40);
  });

  it("AC-07: local entries use max(base, floor)", () => {
    assert.equal(creditsFor("local.profile.lookup", 0.001), 3);
    assert.equal(creditsFor("local.profile.lookup", 0.02), 8);
    for (const action of [
      "local.listings.search",
      "local.reviews.collect",
      "local.updates.collect",
      "local.questions.collect",
      "local.serp.search",
    ]) {
      assert.equal(creditsFor(action, 0.001), 2, action);
      assert.equal(creditsFor(action, 0.02), 8, action);
    }
    assert.equal(creditsFor("local.grid.run", 0.001), 5);
    assert.equal(creditsFor("local.grid.run", 0.05), 20);
  });

  it("AC-07: questions entries", () => {
    assert.equal(creditsFor("questions.setup.run", 0.001), 50);
    assert.equal(creditsFor("questions.setup.run", 100), 50);
    assert.equal(creditsFor("questions.generate.run", 0.001), 10);
    assert.equal(creditsFor("questions.generate.run", 0.05), 20);
    assert.equal(creditsFor("questions.research.run", 0.001), 100);
    assert.equal(creditsFor("questions.research.run", 0.5), 200);
  });

  it("AC-07: backlinks entries", () => {
    assert.equal(creditsFor("backlinks.lookup.run", 0.001), 35);
    assert.equal(creditsFor("backlinks.lookup.run", 0.1), 40);
    assert.equal(creditsFor("backlinks.page", 0.001), 1);
    assert.equal(creditsFor("backlinks.page", 0.01), 4);
    assert.equal(creditsFor("backlinks.expand_domain", 0.001), 5);
    assert.equal(creditsFor("backlinks.expand_domain", 0.05), 20);
    assert.equal(creditsFor("backlinks.snapshots.track", 0.001), 0);
    assert.equal(creditsFor("backlinks.snapshots.track", 10), 0);
  });

  it("AC-07: site_audit.run = 40 with Lighthouse + 2 per rendered page", () => {
    assert.equal(creditsFor("site_audit.run", 0, []), 0);
    assert.equal(creditsFor("site_audit.run", 0, [{ key: "pages", count: 50 }]), 0);
    assert.equal(creditsFor("site_audit.run", 0, [{ key: "lighthouse_checks", count: 20 }]), 40);
    assert.equal(creditsFor("site_audit.run", 0, [{ key: "rendered_pages", count: 50 }]), 100);
    assert.equal(
      creditsFor("site_audit.run", 0, [
        { key: "lighthouse_checks", count: 20 },
        { key: "rendered_pages", count: 50 },
      ]),
      140,
    );
  });

  it("AC-07: rank_tracking.check.run = checks x (queued 1, live 2)", () => {
    assert.equal(
      creditsFor("rank_tracking.check.run", 0, [{ key: "checks", count: 10 }], { method: "queued" }),
      10,
    );
    assert.equal(
      creditsFor("rank_tracking.check.run", 0, [{ key: "checks", count: 10 }], { method: "live" }),
      20,
    );
    assert.equal(creditsFor("rank_tracking.check.run", 0, [{ key: "checks", count: 10 }], {}), 20);
    assert.equal(creditsFor("rank_tracking.config.save", 10), 0);
    assert.equal(creditsFor("rank_tracking.suggestions.run", 0.001), 10);
    assert.equal(creditsFor("rank_tracking.suggestions.run", 0.05), 20);
    assert.equal(creditsFor("rank_tracking.metrics.run", 0.001), 1);
    assert.equal(creditsFor("rank_tracking.metrics.run", 0.01), 4);
  });

  it("AC-07: explorer model rates and the reused-answer formula", () => {
    assert.deepEqual(EXPLORE_MODEL_CREDITS, { chatgpt: 40, gemini: 50, perplexity: 20 });
    assert.deepEqual(Object.keys(EXPLORE_MODEL_CREDITS).sort(), [...EXPLORE_MODELS].sort());

    const one = (model: string) =>
      creditsFor(
        "ai_visibility.explore.run",
        0.09,
        [
          { key: "models", count: 1 },
          { key: "reused", count: 0 },
        ],
        { models: [model] },
      );
    assert.equal(one("chatgpt"), 40);
    assert.equal(one("gemini"), 50);
    assert.equal(one("perplexity"), 20);

    // models=2 (chatgpt+perplexity = 60), reused=0 -> ceil(60 * 2 / 2) = 60
    assert.equal(
      creditsFor(
        "ai_visibility.explore.run",
        0.27,
        [
          { key: "models", count: 2 },
          { key: "reused", count: 0 },
        ],
        { models: ["chatgpt", "perplexity"] },
      ),
      60,
    );
    // reused=1 -> ceil(60 * 1 / 2) = 30
    assert.equal(
      creditsFor(
        "ai_visibility.explore.run",
        0.18,
        [
          { key: "models", count: 2 },
          { key: "reused", count: 1 },
        ],
        { models: ["chatgpt", "perplexity"] },
      ),
      30,
    );
    // models=3 (40+50+20=110), reused=1 -> ceil(110 * 2 / 3) = ceil(73.33) = 74
    assert.equal(
      creditsFor(
        "ai_visibility.explore.run",
        0.27,
        [
          { key: "models", count: 3 },
          { key: "reused", count: 1 },
        ],
        { models: ["chatgpt", "gemini", "perplexity"] },
      ),
      74,
    );
    // All reused -> 0; no models -> 0.
    assert.equal(
      creditsFor(
        "ai_visibility.explore.run",
        0,
        [
          { key: "models", count: 2 },
          { key: "reused", count: 2 },
        ],
        { models: ["chatgpt", "gemini"] },
      ),
      0,
    );
    assert.equal(
      creditsFor(
        "ai_visibility.explore.run",
        0,
        [
          { key: "models", count: 0 },
          { key: "reused", count: 0 },
        ],
        { models: [] },
      ),
      0,
    );
  });

  it("AC-07: content.draft.run is 60 credits", () => {
    assert.equal(creditsFor("content.draft.run", 0), 60);
    assert.equal(creditsFor("content.draft.run", 5), 60);
  });

  it("rateCardRows lists action, label, group and display for the billing page", () => {
    const rows = rateCardRows();
    assert.equal(rows.length, Object.keys(RATE_CARD).length);
    for (const row of rows) {
      const entry = RATE_CARD[row.action];
      assert.ok(entry, row.action);
      assert.deepEqual(row, {
        action: entry.action,
        label: entry.label,
        group: entry.group,
        display: entry.display,
      });
    }
    const groups = new Set(rows.map((row) => row.group));
    assert.deepEqual(
      [...groups].sort(),
      ["audits", "content", "explorer", "local", "questions", "ranks", "research", "scans"],
    );
    assert.equal(rows.find((row) => row.action === "content.draft.run")?.display, "60 credits");
    assert.equal(rows.find((row) => row.action === "site_audit.run")?.group, "audits");
  });

  it("explorer charges only the models the quote will ask (skipped and reused cost 0)", () => {
    const entry = RATE_CARD["ai_visibility.explore.run"];
    const charge = (billableModels: string[], models: string[]) =>
      entry.credits({
        quote: {
          totalUsd: 0.13,
          units: [
            { key: "models", count: models.length },
            { key: "reused", count: 0 },
          ],
          billableModels,
        },
        input: { models },
      });
    // Gemini skipped for Canada: ChatGPT 40 + Perplexity 20, not 110 (qa08-2).
    assert.equal(charge(["chatgpt", "perplexity"], ["chatgpt", "gemini", "perplexity"]), 60);
    // Gemini reused: exactly the other two models, not a pro-rated average.
    assert.equal(charge(["chatgpt", "perplexity"], ["chatgpt", "gemini", "perplexity"]), 60);
    assert.equal(charge([], ["chatgpt"]), 0);
    assert.equal(exploreModelsCredits(["gemini", "gemini"]), 50);
  });

  it("formats credit counts with a singular for 1", () => {
    assert.equal(formatCredits(0), "0 credits");
    assert.equal(formatCredits(1), "1 credit");
    assert.equal(formatCredits(1200), "1,200 credits");
  });
});
