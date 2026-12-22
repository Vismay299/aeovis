// qa12 — Domain Overview.
// - qa12-1: switching Top Keywords / Top Pages / Competitors (or reloading a
//   `tab=` URL, or re-sorting) must reuse the lookup's search tab, not open
//   another identical "example.com" tab.
// - qa12-3: the per-page price note follows the page quote: credits in a
//   billing-managed workspace, the USD ceiling otherwise, never a hard-coded
//   "$0.02".
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tabsState = await import("../../../shared/query/searchTabsState.ts");
const pricing = await import("../../../shared/pricing.ts");
const rateCard = await import("../../../shared/billing/rateCard.ts");

async function loadTabs() {
  return compileJsx(path.join(here, "hooks", "useDomainSearchTabs.ts"), {
    typescript: true,
    modules: new Map([
      ["@/components/app/search-tabs/useSearchTabs", { useSearchTabs: () => ({}) }],
      ["@/shared/keyword-locations", { LOCATIONS: { 2826: "United Kingdom" } }],
    ]),
  });
}

test("inner tab, sort and order are not part of a search tab's identity", async () => {
  const { domainTabIdentity } = await loadTabs();
  const keywordsView = domainTabIdentity({ domain: "example.com", scope: "domain", loc: undefined });
  const pagesView = domainTabIdentity({ domain: "example.com ", scope: "domain", loc: undefined, tab: "pages", sort: "traffic", order: "desc" });
  assert.equal(tabsState.tabInputKey(pagesView), tabsState.tabInputKey(keywordsView));
  assert.deepEqual(Object.keys(pagesView).sort(), ["domain", "scope"]);
  // Another market is another lookup.
  const uk = domainTabIdentity({ domain: "example.com", scope: "domain", loc: 2826 });
  assert.notEqual(tabsState.tabInputKey(uk), tabsState.tabInputKey(keywordsView));
});

test("visiting three inner tabs and reloading leaves one search tab", async () => {
  const { domainTabIdentity, parseDomainTabInput } = await loadTabs();
  let state = tabsState.EMPTY_TABS;
  let id = 0;
  for (const view of ["keywords", "pages", "competitors", "pages"]) {
    const input = domainTabIdentity({ domain: "example.com", scope: "domain", tab: view });
    state = tabsState.openTabState(state, { label: "example.com", input, id: `t${id++}`, now: id });
  }
  assert.equal(state.tabs.length, 1);
  // A reload parses the stored tabs back; an older stored tab that still has
  // its inner tab and sort collapses onto the same identity.
  const stored = JSON.parse(JSON.stringify({
    tabs: [...state.tabs, { id: "old", label: "example.com", createdAt: 1, viewedAt: null, input: { domain: "example.com", scope: "domain", tab: "pages", sort: "traffic", order: "desc" } }],
    activeTabId: state.activeTabId,
  }));
  const reloaded = tabsState.parseStoredState(stored, parseDomainTabInput);
  const reopened = tabsState.openTabState(reloaded, {
    label: "example.com",
    input: domainTabIdentity({ domain: "example.com", scope: "domain" }),
    id: "new",
    now: 99,
  });
  assert.ok(reopened.tabs.every((tab) => tab.id !== "new"), "no new tab opened on reload");
  assert.equal(tabsState.tabInputKey(reloaded.tabs[1].input), tabsState.tabInputKey(reloaded.tabs[0].input));
});

async function loadCost() {
  return compileJsx(path.join(here, "DomainPageCost.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/cost/PricedActionButton", { PricedActionButton: () => null }],
      ["@/components/app/cost/usePriceQuote", { usePriceQuote: () => ({ data: undefined, isError: false }) }],
      ["@/components/app/cost/CostReviewDialog", {
        quoteCreditsOf: (quote) => quote?.credits ?? null,
        creditsAmountLabel: (credits) => rateCard.formatCredits(Math.max(0, credits.required)),
      }],
      ["@/shared/pricing", pricing],
    ]),
  });
}

const quote = (credits) => ({ action: "domain.keywords.page", currency: "USD", totalUsd: 0.0113, expectedUsd: null, units: [], lines: [], monthly: null, warnings: [], blocked: null, ...(credits ? { credits } : {}) });

test("page price note: credits from the quote in a billing-managed workspace", async () => {
  const { domainPageCostText } = await loadCost();
  const text = domainPageCostText(quote({ required: 5, available: 900, included: false, blocked: null }));
  assert.equal(text, "Each new page, sort or filter uses 5 credits.");
  assert.doesNotMatch(text, /\$/);
});

test("page price note: the quote's USD ceiling otherwise, never a fixed $0.02", async () => {
  const { domainPageCostText } = await loadCost();
  assert.equal(domainPageCostText(quote(null)), "Each new page, sort or filter costs up to $0.02.");
  assert.equal(domainPageCostText({ ...quote(null), totalUsd: 0.0412 }), "Each new page, sort or filter costs up to $0.05.");
  assert.equal(domainPageCostText(undefined), "Each new page, sort or filter costs …");
});
