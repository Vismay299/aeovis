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
      ["@/shared/billing/rateCard", await import("../../../shared/billing/rateCard.ts")],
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
const allowance = { questions: 30, credits: 420 };

test("F30: a credits quote replaces USD copy with the exact credits sentence and available balance", async () => {
  const { CostReviewDialog } = await loadDialog();
  const included = render(CostReviewDialog, {
    quote: { data: withCredits(quote("ai_visibility.schedule.save", scanQuote(30).units), activeCredits) },
  });
  assert.equal(included.confirmDisabled, false);
  assert.match(included.text, /Included in your plan: one scan a week, up to 30 questions\. Extra scans that week use credits\./);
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
  assert.doesNotMatch(view.text, /uses 0 credits/);
  assert.equal(creditsIncluded(credits), false);
  assert.equal(creditsAmountLabel(credits), "110 credits");
  assert.equal(
    creditsPriceSentence(withCredits(weeklyExtra, credits), credits),
    "Your weekly scan covers 30 questions. The 10 extra questions use 110 credits.",
  );
});

test("F30: only a 0-credit quote is included, and its label still names 0 credits", async () => {
  const { creditsAmountLabel, creditsIncluded } = await loadDialog();
  assert.equal(creditsIncluded(activeCredits), true);
  assert.equal(creditsAmountLabel(activeCredits), "0 credits");
  assert.equal(
    creditsIncluded({ ...activeCredits, required: 1, included: true }),
    false,
  );
  assert.equal(
    creditsAmountLabel({ ...activeCredits, required: 1, included: true }),
    "1 credit",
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

test("every included credits sentence names the credit count and the reason", async () => {
  const { creditsPriceSentence } = await loadDialog();
  const run = withCredits(scanQuote(30), activeCredits);
  assert.equal(
    creditsPriceSentence(run, activeCredits),
    "This scan uses 0 credits. Included in your plan: one scan a week, up to 30 questions. Extra scans that week use credits.",
  );
  const valued = { ...activeCredits, weeklyAllowance: allowance };
  assert.equal(
    creditsPriceSentence(withCredits(scanQuote(30), valued), valued),
    "This scan uses 0 credits. Included in your plan: one scan a week, up to 30 questions (worth 420 credits). Extra scans that week use credits.",
  );
  const trial = { ...activeCredits, includedReason: "trial_scan", status: "trial" };
  assert.equal(
    creditsPriceSentence(withCredits(scanQuote(30), trial), trial),
    "This scan uses 0 credits. Your trial includes this scan.",
  );
  const setup = { ...activeCredits, includedReason: "first_setup" };
  assert.equal(
    creditsPriceSentence(withCredits(domainQuote, setup), setup),
    "This uses 0 credits. Your first question setup is included in your plan.",
  );
  const noReason = { ...activeCredits, includedReason: null };
  assert.equal(
    creditsPriceSentence(withCredits(domainQuote, noReason), noReason),
    "This uses 0 credits. It's included in your plan.",
  );
  const one = { ...activeCredits, required: 1, included: false, includedReason: null };
  assert.equal(creditsPriceSentence(withCredits(domainQuote, one), one), "This uses 1 credit.");
});

test("a schedule quote names the credits each scheduled scan uses", async () => {
  const { creditsPriceSentence } = await loadDialog();
  const schedule = (questions, interval, scheduledScan) => {
    const q = withCredits(
      {
        ...quote("ai_visibility.schedule.save", [
          { key: "questions", label: "questions", count: questions },
          { key: "engines", label: "engines", count: 2 },
          { key: "answers", label: "answers", count: questions * 2 },
        ]),
        monthly: { interval, runsPerMonth: 4, totalUsd: 1 },
      },
      { ...activeCredits, included: false, includedReason: null, scheduledScan, weeklyAllowance: allowance },
    );
    return creditsPriceSentence(q, q.credits);
  };
  assert.equal(
    schedule(30, "weekly", { full: 420, includedWeekly: 0 }),
    "Included in your plan: one scan a week, up to 30 questions (worth 420 credits). Extra scans that week use credits.",
  );
  assert.equal(
    schedule(40, "weekly", { full: 560, includedWeekly: 140 }),
    "Included in your plan: one scan a week, up to 30 questions (worth 420 credits). The 10 extra questions use 140 credits each scan. Extra scans that week use credits.",
  );
  assert.equal(
    schedule(30, "daily", { full: 330, includedWeekly: 0 }),
    "Each daily scan uses 330 credits. One scan a week is covered by your plan and uses 0 credits.",
  );
});

test("a free tracker save names the credits each scheduled run uses (qa13-2)", async () => {
  const { creditsPriceSentence, CostReviewDialog } = await loadDialog();
  const free = { ...activeCredits, included: false, includedReason: null };
  const snapshots = withCredits(
    { ...quote("backlinks.snapshots.track", []), monthly: { interval: "weekly", runsPerMonth: 4, totalUsd: 0.1 } },
    { ...free, scheduledRun: { credits: 10, interval: "weekly", runsPerMonth: 4 } },
  );
  assert.equal(
    creditsPriceSentence(snapshots, snapshots.credits),
    "Starting tracking uses 0 credits. Each weekly snapshot uses 10 credits (about 40 credits a month).",
  );
  const ranks = withCredits(
    { ...quote("rank_tracking.config.save", []), monthly: { interval: "daily", runsPerMonth: 30, totalUsd: 1 } },
    { ...free, scheduledRun: { credits: 25, interval: "daily", runsPerMonth: 30 } },
  );
  assert.equal(
    creditsPriceSentence(ranks, ranks.credits),
    "Saving tracking uses 0 credits. Each daily check of these keywords uses 25 credits (about 750 credits a month).",
  );
  const view = render(CostReviewDialog, { quote: { data: snapshots } });
  assert.doesNotMatch(view.text, /It's included in your plan/);
  assert.match(view.text, /Each weekly snapshot uses 10 credits/);
});

test("credits mode hides notes about a provider dollar amount; USD mode keeps them", async () => {
  const { visibleQuoteWarnings, CostReviewDialog } = await loadDialog();
  const warnings = [
    { code: "cost_note", message: "You pay only the provider's charge for each answer, up to this amount." },
    { code: "schedule_note", message: "Each scheduled scan reserves up to this amount and is charged only for answers collected." },
    { code: "typical_cost", message: "Typical cost for this scan is about $0.03, based on recent answers." },
    { code: "retry_note", message: "Each question is asked once per engine. A failed answer may be retried within this amount." },
    { code: "cache_note", message: "Searching the same keyword again within 24 hours is free." },
  ];
  assert.deepEqual(visibleQuoteWarnings(warnings, true).map((w) => w.code), ["cache_note"]);
  assert.equal(visibleQuoteWarnings(warnings, false).length, warnings.length);

  const view = render(CostReviewDialog, {
    quote: {
      data: withCredits(
        { ...domainQuote, warnings },
        { ...activeCredits, required: 15, included: false, includedReason: null },
      ),
    },
  });
  assert.doesNotMatch(view.text, /this amount|\$0/);
  assert.match(view.text, /within 24 hours is free/);
});

test("a lookup that also loads its first page shows the whole click's credits (qa13-1)", async () => {
  const { creditsPriceSentence, creditsAmountLabel, creditsIncluded } = await loadDialog();
  const credits = {
    ...activeCredits, required: 35, included: false, includedReason: null,
    alsoCharged: [{ label: "the first 50 backlinks", credits: 11 }],
  };
  const q = withCredits(quote("backlinks.lookup.run", []), credits);
  assert.equal(creditsAmountLabel(credits), "46 credits");
  assert.equal(
    creditsPriceSentence(q, credits),
    "This uses 46 credits (35 credits, plus 11 credits to load the first 50 backlinks).",
  );
  // A cached lookup whose page still costs credits is not "included".
  const cached = { ...credits, required: 0 };
  assert.equal(creditsIncluded(cached), false);
  assert.equal(creditsAmountLabel(cached), "11 credits");
});
