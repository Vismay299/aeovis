// The shared price dialog's scan-only rules (zero-answer guard, answers ×
// engines breakdown, scan copy) apply only to quotes that count answers.
// Before this, every non-scan action (keywords, SERP, domain, backlinks,
// local, site audit) opened a dialog whose Confirm was always disabled.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, anyNamedExport, textOf } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const children = ({ children }) => React.createElement(React.Fragment, null, children);

async function loadDialog() {
  return compileJsx(path.join(here, "CostReviewDialog.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["lucide-react", anyNamedExport],
      ["@/components/ui/dialog", { Dialog: children, DialogContent: children, DialogFooter: children, DialogHeader: children, DialogTitle: children }],
      ["next/link", { __esModule: true, default: ({ href, children: c, ...rest }) => React.createElement("a", { href, ...rest }, c) }],
      ["@/components/ui/button", { Button: ({ children: c, disabled, render }) => render ? React.cloneElement(render, {}, c) : React.createElement("button", { type: "button", disabled: Boolean(disabled) }, c), buttonVariants: () => "" }],
      ["@/components/ui/alert", { Alert: children, AlertDescription: children, AlertTitle: children }],
      ["@/components/ui/skeleton", anyNamedExport],
      ["@/shared/pricing", await import("../../../shared/pricing.ts")],
      ["@/shared/query/errors", await import("../../../shared/query/errors.ts")],
      ["@/shared/telemetry/client", { trackEvent() {} }],
      // The slider is opt-in (`slideToConfirm`), and every proof here leaves it
      // off, so this stub is never rendered; the button path is what is proven.
      ["@/components/kokonutui/slide-to-confirm", { default: () => null }],
    ]),
  });
}

function quote(action, units, totalUsd = 0.6) {
  return { action, currency: "USD", totalUsd, expectedUsd: null, units, lines: [{ label: "line", quantity: 1, unitUsd: totalUsd, totalUsd }], monthly: null, warnings: [], blocked: null };
}
const scanQuote = (answers) => quote("ai_visibility.scan", [
  { key: "questions", label: "questions", count: answers ? 10 : 0 },
  { key: "engines", label: "engines", count: 3 },
  { key: "answers", label: "answers", count: answers },
]);
const domainQuote = quote("domain.lookup.run", [
  { key: "overview", label: "overview", count: 1 },
  { key: "keywords", label: "keywords", count: 100 },
]);

function render(Dialog, props) {
  const html = renderToHtml(Dialog, {
    open: true, title: "Review", confirmLabel: "Run", pendingLabel: "Running…", pending: false,
    priceChanged: null, error: null, onConfirm() {}, onClose() {}, ...props,
  });
  const buttons = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)];
  const confirm = buttons.find(([, , inner]) => textOf(inner).trim() === "Run");
  assert.ok(confirm, "the Confirm button rendered");
  return { text: textOf(html), confirmDisabled: /disabled=""/.test(confirm[1]) };
}

test("a scan quote with zero answers still blocks Confirm", async () => {
  const { CostReviewDialog } = await loadDialog();
  const view = render(CostReviewDialog, { quote: { data: scanQuote(0) } });
  assert.equal(view.confirmDisabled, true);
  assert.match(view.text, /This scan has no answers to collect\./);
});

test("a scan quote with answers can be confirmed and shows the answers breakdown", async () => {
  const { CostReviewDialog } = await loadDialog();
  const view = render(CostReviewDialog, { quote: { data: scanQuote(30) } });
  assert.equal(view.confirmDisabled, false);
  assert.match(view.text, /30 answers \(10 questions × 3 engines\)/);
  assert.match(view.text, /provider cost of answers collected/);
});

test("a non-scan quote (no answers unit) can be confirmed and shows its own units", async () => {
  const { CostReviewDialog } = await loadDialog();
  const view = render(CostReviewDialog, { quote: { data: domainQuote } });
  assert.equal(view.confirmDisabled, false);
  assert.doesNotMatch(view.text, /no answers to collect|answers \(/);
  assert.match(view.text, /1 overview · 100 keywords/);
  assert.match(view.text, /You are charged only what the provider bills, up to this amount\./);
});

test("a changed non-scan price can be accepted, with action-neutral copy", async () => {
  const { CostReviewDialog } = await loadDialog();
  const view = render(CostReviewDialog, { quote: { data: domainQuote }, priceChanged: { approvedMaxUsd: 0.3, quote: domainQuote } });
  assert.equal(view.confirmDisabled, false);
  assert.match(view.text, /The price changed/);
  assert.match(view.text, /This now costs up to \$0\.60\. You approved \$0\.30\./);
  assert.doesNotMatch(view.text, /This scan now costs/);
});

test("a changed scan price keeps the scan copy", async () => {
  const { CostReviewDialog } = await loadDialog();
  const view = render(CostReviewDialog, { quote: { data: scanQuote(30) }, priceChanged: { approvedMaxUsd: 0.3, quote: scanQuote(30) } });
  assert.match(view.text, /This scan now costs up to/);
  assert.equal(view.confirmDisabled, false);
});

function withCredits(quote, credits) {
  return { ...quote, credits };
}
const activeCredits = {
  required: 0, included: true, includedReason: "weekly_scan", available: 940,
  sufficient: true, status: "active", blocked: null,
};

test("F30: a credits quote replaces USD copy with the exact credits sentence and available balance", async () => {
  const { CostReviewDialog } = await loadDialog();
  const included = render(CostReviewDialog, {
    quote: { data: withCredits(quote("ai_visibility.schedule.save", scanQuote(30).units), activeCredits) },
  });
  assert.equal(included.confirmDisabled, false);
  assert.match(included.text, /Included in your plan\./);
  assert.match(included.text, /940 credits available/);
  assert.doesNotMatch(included.text, /Up to \$|Cost/);

  const extraScan = render(CostReviewDialog, {
    quote: {
      data: withCredits(scanQuote(30), {
        ...activeCredits, required: 40, included: false, includedReason: null,
      }),
    },
  });
  assert.match(extraScan.text, /This extra scan of 10 questions on 3 engines uses 40 credits\./);
  assert.match(extraScan.text, /940 credits available/);
  assert.doesNotMatch(extraScan.text, /Up to \$/);

  const other = render(CostReviewDialog, {
    quote: {
      data: withCredits(domainQuote, {
        ...activeCredits, required: 15, included: false, includedReason: null,
      }),
    },
  });
  assert.match(other.text, /This uses 15 credits\./);
  assert.doesNotMatch(other.text, /Up to \$/);
});

test("F30: a weekly included scan with extra questions shows the extra-question charge", async () => {
  const { CostReviewDialog, creditsAmountLabel, creditsIncluded, creditsPriceSentence } =
    await loadDialog();
  const weeklyExtra = quote("ai_visibility.scan.run", [
    { key: "questions", label: "questions", count: 40 },
    { key: "engines", label: "engines", count: 2 },
    { key: "answers", label: "answers", count: 80 },
  ]);
  const credits = {
    required: 110,
    included: true,
    includedReason: "weekly_scan",
    available: 200,
    sufficient: true,
    status: "active",
    blocked: null,
  };
  const view = render(CostReviewDialog, {
    quote: { data: withCredits(weeklyExtra, credits) },
  });
  assert.equal(view.confirmDisabled, false);
  assert.match(
    view.text,
    /Your weekly scan covers 30 questions\. The 10 extra questions use 110 credits\./,
  );
  assert.doesNotMatch(view.text, /Included in your plan\./);
  assert.equal(creditsIncluded(credits), false);
  assert.equal(creditsAmountLabel(credits), "110 credits");
  assert.equal(
    creditsPriceSentence(withCredits(weeklyExtra, credits), credits),
    "Your weekly scan covers 30 questions. The 10 extra questions use 110 credits.",
  );
});

test("F30: only a 0-credit quote is labelled Included", async () => {
  const { creditsAmountLabel, creditsIncluded } = await loadDialog();
  assert.equal(creditsIncluded(activeCredits), true);
  assert.equal(creditsAmountLabel(activeCredits), "Included");
  assert.equal(
    creditsIncluded({ ...activeCredits, required: 1, included: true }),
    false,
  );
  assert.equal(
    creditsAmountLabel({ ...activeCredits, required: 1, included: true }),
    "1 credits",
  );
});

test("F30: a blocked credits quote disables Confirm and shows Go to billing", async () => {
  const { CostReviewDialog } = await loadDialog();
  const blocked = withCredits(scanQuote(30), {
    required: 40, included: false, includedReason: null, available: 5,
    sufficient: false, status: "active",
    blocked: {
      code: "insufficient_credits",
      message: "You need 40 credits for this. You have 5.",
      recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
    },
  });
  const view = render(CostReviewDialog, { quote: { data: blocked } });
  assert.equal(view.confirmDisabled, true);
  assert.match(view.text, /You need 40 credits for this\. You have 5\./);
  assert.match(view.text, /Buy more credits or raise your monthly credits in Settings → Billing\./);
  assert.match(view.text, /Go to billing/);
  const html = renderToHtml(CostReviewDialog, {
    open: true, title: "Review", confirmLabel: "Run", pendingLabel: "Running…", pending: false,
    priceChanged: null, error: null, onConfirm() {}, onClose() {}, quote: { data: blocked },
  });
  assert.match(html, /href="\/portal\/settings\/billing"/);
});
