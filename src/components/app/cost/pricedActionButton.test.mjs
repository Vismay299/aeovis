// The priced button's label and quote-error rules (qa11-2, qa11-6, qa13-1,
// qa13-3): a price shows only when it prices the current input, it includes
// every charge the click starts, and a 400 for unready input is not an error.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, anyNamedExport } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadButton() {
  const rateCard = await import("../../../shared/billing/rateCard.ts");
  return compileJsx(path.join(here, "PricedActionButton.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/ui/button", anyNamedExport],
      ["@/components/app/cost/usePriceQuote", { usePriceQuote: () => ({}) }],
      ["@/components/app/cost/CostReviewDialog", {
        CostReviewDialog: () => null,
        CreditsAvailableLine: () => null,
        GoToBillingLink: () => null,
        creditsAmountLabel: (c) => rateCard.formatCredits(
          Math.max(0, c.required) + (c.alsoCharged ?? []).reduce((n, x) => n + x.credits, 0),
        ),
        creditsPriceSentence: () => "",
        quoteCreditsOf: (q) => q?.credits ?? null,
      }],
      ["@/shared/query/keys", { stableStringify: JSON.stringify }],
      ["@/shared/pricing", await import("../../../shared/pricing.ts")],
    ]),
  });
}

const credits = (required) => ({
  required, included: false, includedReason: null, available: 900,
  sufficient: true, status: "active", blocked: null,
});
const quote = (extra = {}) => ({
  action: "backlinks.lookup.run", totalUsd: 0.087, units: [], lines: [], warnings: [], blocked: null, ...extra,
});
const base = { label: "Search", pendingLabel: "Searching…", pending: false };

test("the label names the credits of every charge the click starts", async () => {
  const { pricedButtonText } = await loadButton();
  const lookup = { ...credits(35), alsoCharged: [{ label: "the first 50 backlinks", credits: 11 }] };
  assert.equal(
    pricedButtonText({ ...base, quote: quote({ credits: lookup }), fresh: true }),
    "Search · 46 credits",
  );
  assert.equal(
    pricedButtonText({ ...base, quote: quote({ credits: credits(35) }), fresh: true }),
    "Search · 35 credits",
  );
  assert.equal(pricedButtonText({ ...base, quote: quote(), fresh: true }), "Search · up to $0.087");
});

test("a stale, missing or blocked quote shows the plain label, never an old price", async () => {
  const { pricedButtonText } = await loadButton();
  assert.equal(pricedButtonText({ ...base, quote: quote({ credits: credits(5) }), fresh: false }), "Search");
  assert.equal(pricedButtonText({ ...base, quote: undefined, fresh: true }), "Search");
  assert.equal(
    pricedButtonText({ ...base, quote: quote({ blocked: { code: "invalid_target", message: "x" } }), fresh: true }),
    "Search",
  );
  assert.equal(pricedButtonText({ ...base, pending: true, quote: quote(), fresh: true }), "Searching…");
});

test("only a 400 counts as input that is not ready yet", async () => {
  const { isInputNotReadyError } = await loadButton();
  assert.equal(isInputNotReadyError({ status: 400 }), true);
  assert.equal(isInputNotReadyError({ status: 500 }), false);
  assert.equal(isInputNotReadyError(null), false);
});
