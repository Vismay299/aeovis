import test from "node:test";
import assert from "node:assert/strict";
import { rateFor } from "../../../shared/billing/rateCard.ts";
import { isSpendFeature } from "../../../shared/spend-features.ts";
import {
  friendlyResearchSummary,
  isLookupId,
  researchLogAction,
  truncateSummary,
  researchLogDeleteLabels,
} from "./researchLogView.ts";

test("a failed profile lookup by internal id reads in plain words", () => {
  const text = friendlyResearchSummary("No Google Business Profile matched 1000000000000000001.");
  assert.equal(text, "Business profile lookup found no matching Google Business Profile.");
  assert.doesNotMatch(text, /\d/);
  for (const id of ["ChIJN1t_tDeuEmsRUsoyG83frY4", "0x3bae1670c9b44e6d:0x9e0ed9a4c5d0b2f1", "the lookup"]) {
    assert.equal(
      friendlyResearchSummary(`No Google Business Profile matched ${id}.`),
      "Business profile lookup found no matching Google Business Profile.",
      id,
    );
  }
});

test("a failed profile lookup by name keeps the name", () => {
  assert.equal(
    friendlyResearchSummary("No Google Business Profile matched Viento Blinds."),
    "No Google Business Profile matched “Viento Blinds”.",
  );
});

test("other summaries are unchanged unless they carry a lookup id", () => {
  const plain = "Google Business Profile for Viento Blinds: Blinds shop, 4.1★ from 15 reviews.";
  assert.equal(friendlyResearchSummary(plain), plain);
  assert.equal(
    friendlyResearchSummary("Domain overview for example.com in US: 285 organic keywords, about 3841 visits a month."),
    "Domain overview for example.com in US: 285 organic keywords, about 3841 visits a month.",
  );
  assert.equal(
    friendlyResearchSummary("Reviews for 1000000000000000001: collected 5 of 5."),
    "Reviews for this business: collected 5 of 5.",
  );
});

test("isLookupId separates ids from names", () => {
  assert.equal(isLookupId("1000000000000000001"), true);
  assert.equal(isLookupId("Acme 24"), false);
});

test("truncateSummary keeps short text and shortens long text", () => {
  assert.equal(truncateSummary("Short entry"), "Short entry");
  const long = "Completed AI question setup research (45 candidate questions) for the whole workspace";
  const cut = truncateSummary(long, 40);
  assert.equal(cut.length <= 40, true);
  assert.match(cut, /…$/);
});

test("research-log kinds map only to real rate-card actions", () => {
  assert.equal(researchLogAction("questions.setup"), "questions.setup.run");
  // One feature behind several actions: no single honest credit figure.
  assert.equal(researchLogAction("domain.research"), null);
  assert.equal(researchLogAction("local.business"), null);
  assert.equal(researchLogAction("backlinks.research"), null);
  assert.equal(researchLogAction("note"), null);
  assert.equal(researchLogAction("constructor"), null);
  for (const kind of [
    "keywords.research",
    "keywords.metrics_refresh",
    "keywords.clustering",
    "domain.competitors",
    "local.reviews",
    "local.serp",
    "local.grid",
    "questions.setup",
    "questions.generate",
    "questions.research",
    "rank_tracking.suggestions",
    "rank_tracking.metrics",
    "content.draft",
  ]) {
    assert.equal(isSpendFeature(kind), true, kind);
    const action = researchLogAction(kind);
    assert.ok(action && rateFor(action), `${kind} -> ${action}`);
  }
});

test("qa18-5: repeated log entries get unique delete-button names", () => {
  const twin = { entryDate: "2026-12-17", summary: "Google Business Profile for Viento Blinds: Blinds shop" };
  const labels = researchLogDeleteLabels([
    twin,
    { entryDate: "2026-12-21", summary: "Backlinks for example.com" },
    twin,
  ]);
  assert.equal(labels[1], "Delete log entry from 2026-12-21: Backlinks for example.com");
  assert.match(labels[0], /^Delete log entry from 2026-12-17: Google Business Profile .* \(1 of 2\)$/);
  assert.match(labels[2], /\(2 of 2\)$/);
  assert.equal(new Set(labels).size, labels.length);
});
