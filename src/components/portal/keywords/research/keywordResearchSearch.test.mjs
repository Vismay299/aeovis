// qa09: the Keyword Research search bar.
// - qa09-2: in a billing-managed workspace the local-volume note names
//   credits, never dollars; other workspaces keep the USD note.
// - qa09-3/-5: the options dialog's selects show labels, and the clickstream
//   note says what doubles.
// - qa09-1: with no keyword the Search button is idle (no spinner), because a
//   disabled quote stays "pending" forever.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, anyNamedExport, passThroughExports } from "../../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pricing = await import("../../../../shared/pricing.ts");
const rateCard = await import("../../../../shared/billing/rateCard.ts");

async function loadAreaField() {
  return compileJsx(path.join(here, "KeywordAreaField.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/shared/pricing", pricing],
      ["@/shared/billing/rateCard", rateCard],
      ["@/shared/keyword-locations", { getIsoCountryCode: () => "US" }],
      ["./SerpLocationCombobox", anyNamedExport],
      ["./usePrewarmSerpLocations", { usePrewarmSerpLocations() {} }],
    ]),
  });
}

async function loadOptions() {
  return compileJsx(path.join(here, "KeywordSearchOptions.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/ui/button", passThroughExports],
      ["@/components/ui/checkbox", passThroughExports],
      ["@/components/ui/dialog", passThroughExports],
      ["@/components/ui/label", passThroughExports],
      ["@/components/ui/select", passThroughExports],
    ]),
  });
}

test("local volume note: credits when the quote carries credits, else USD", async () => {
  const { localVolumeNoteText } = await loadAreaField();
  // $0.09 of Google Ads lookups at the rate card's floor (400 credits per USD).
  assert.equal(localVolumeNoteText(0.09, true), "Local volume adds up to 36 credits per search.");
  assert.doesNotMatch(localVolumeNoteText(0.09, true), /\$/);
  assert.match(localVolumeNoteText(0.09, false), /^Local volume adds up to \$0\.09 per search\.$/);
});

test("search options: every select value has a human label", async () => {
  const { RESULT_LIMIT_OPTIONS, KEYWORD_SOURCE_OPTIONS } = await loadOptions();
  assert.deepEqual(RESULT_LIMIT_OPTIONS.map((o) => o.value), ["150", "300", "500"]);
  for (const option of RESULT_LIMIT_OPTIONS) assert.match(option.label, /^\d+ keywords$/);
  const source = Object.fromEntries(KEYWORD_SOURCE_OPTIONS.map((o) => [o.value, o.label]));
  assert.equal(source.auto, "Auto");
  assert.equal(source.related, "Phrase match");
  assert.equal(source.ideas, "Category ideas");
  assert.equal(source.suggestions, "People also search for");
});

test("clickstream note names what doubles, in the workspace's unit", async () => {
  const { clickstreamCostNote } = await loadOptions();
  assert.match(clickstreamCostNote(true), /credits/);
  assert.doesNotMatch(clickstreamCostNote(false), /credits/);
  assert.notEqual(clickstreamCostNote(true), "Costs 2x.");
});

async function loadSearchBar(quoteState) {
  const buttons = [];
  const mod = await compileJsx(path.join(here, "KeywordResearchSearchBar.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/LocationSelect", anyNamedExport],
      ["@/components/app/cost/CostReviewDialog", {
        CostReviewDialog: () => null,
        GoToBillingLink: () => null,
        quoteCreditsOf: (quote) => quote?.credits ?? null,
        quotePriceText: (_quote, usd) => usd,
      }],
      ["@/components/app/cost/usePriceQuote", { usePriceQuote: () => quoteState }],
      ["@/components/ui/alert", passThroughExports],
      ["@/components/ui/button", {
        Button: ({ children, disabled, pending }) => {
          buttons.push({ disabled: Boolean(disabled), pending: Boolean(pending) });
          return React.createElement("button", { disabled: Boolean(disabled), "data-pending": String(Boolean(pending)) }, children);
        },
      }],
      ["@/components/ui/textarea", anyNamedExport],
      ["@/shared/keyword-locations", { LOCATION_OPTIONS: [], getKeywordDataProvider: () => "labs" }],
      ["@/shared/keywords", { MAX_KEYWORDS_PER_SUBMIT: 10 }],
      ["@/shared/query/keys", { stableStringify: (value) => JSON.stringify(value) }],
      ["./KeywordSearchOptions", anyNamedExport],
      ["./KeywordAreaField", anyNamedExport],
    ]),
  });
  return { mod, buttons };
}

const pendingQuote = { data: undefined, isPending: true, isFetching: false, isPlaceholderData: false, isError: false, refetch() {} };

test("no keyword: Search is disabled and idle, not spinning", async () => {
  const { mod, buttons } = await loadSearchBar(pendingQuote);
  renderToHtml(mod.KeywordPricedButton, {
    label: "Search", pendingLabel: "Searching…", brandKey: "acme", action: "keywords.research.run",
    input: { keyword: "keyword" }, pending: false, enabled: false, onRun() {}, dialogTitle: "t", confirmLabel: "c",
  });
  assert.deepEqual(buttons.at(-1), { disabled: true, pending: false });
});

test("a keyword whose price is loading: Search shows the spinner", async () => {
  const { mod, buttons } = await loadSearchBar(pendingQuote);
  renderToHtml(mod.KeywordPricedButton, {
    label: "Search", pendingLabel: "Searching…", brandKey: "acme", action: "keywords.research.run",
    input: { keyword: "blinds" }, pending: false, enabled: true, onRun() {}, dialogTitle: "t", confirmLabel: "c",
  });
  assert.deepEqual(buttons.at(-1), { disabled: true, pending: true });
});
