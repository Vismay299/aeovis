// qa19-7 / qa19-13 / qa19-14 — a complimentary (comped) plan reads as
// complimentary, never as a free trial or "Comped", and is never offered
// "Cancel plan"; the cancel dialog never shows a placeholder date; the billing
// details country field uses the shared Select with labelled items.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
function passthrough(tag) {
  function Passthrough({ children, ...props }) {
    return React.createElement(tag, props, children);
  }
  return Passthrough;
}

const formatModule = await import("./format.ts");

async function loadPlanCard() {
  const mod = await compileJsx(path.join(here, "PlanCard.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/cost/CostReviewDialog", { formatCredits: (n) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}` }],
      ["@/components/ui/alert", { Alert: passthrough("div"), AlertDescription: passthrough("div") }],
      ["@/components/ui/badge", { Badge: passthrough("span") }],
      [
        "@/components/ui/button",
        {
          Button: ({ children }) => React.createElement("button", null, children),
          buttonVariants: () => "",
        },
      ],
      [
        "@/components/ui/card",
        {
          Card: passthrough("div"),
          CardContent: passthrough("div"),
          CardHeader: passthrough("div"),
          CardTitle: passthrough("h2"),
        },
      ],
      ["./format", formatModule],
    ]),
  });
  return mod;
}

async function loadCancelDialog() {
  return compileJsx(path.join(here, "CancelPlanDialog.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/components/app/cost/CostReviewDialog", { formatCredits: (n) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? "credit" : "credits"}` }],
      ["@/components/ui/alert", { Alert: passthrough("div"), AlertDescription: passthrough("div") }],
      ["@/components/ui/button", { Button: ({ children }) => React.createElement("button", null, children) }],
      [
        "@/components/ui/dialog",
        {
          Dialog: ({ children }) => React.createElement("div", null, children),
          DialogContent: ({ children }) => React.createElement("div", null, children),
          DialogFooter: passthrough("div"),
          DialogHeader: passthrough("div"),
          DialogTitle: passthrough("h2"),
        },
      ],
      ["./format", formatModule],
    ]),
  });
}

const baseOverview = {
  brandKey: "acme",
  managed: true,
  role: "owner",
  isAccountOwner: true,
  accountOwnerEmail: "o***@acme.example",
  status: "active",
  billingMode: "subscription",
  currency: "INR",
  interval: "month",
  plan: { brands: 1, credits: 1000, priceMinor: 519200, taxMinor: 79200, display: "\u20b95,192 a month" },
  period: { start: "2026-12-01T00:00:00.000Z", end: "2027-01-01T00:00:00.000Z" },
  pending: null,
  cancelAtPeriodEnd: false,
  credits: { available: 900, held: 0, planRemaining: 900, topupRemaining: 0, nextExpiry: null },
  trial: { scanAvailable: false },
  workspaces: [{ brandKey: "acme", displayName: "Acme", slotState: "active" }],
  payments: [],
  checkout: { available: true, reason: null, keyId: "rzp_test_EXAMPLE", mode: "test", inrUnitPaise: 88000 },
  reauthorizeUrl: null,
};

const compedOverview = {
  ...baseOverview,
  status: "comped",
  billingMode: null,
  currency: null,
  interval: null,
  // What the server sent before the fix: a comped plan priced as a trial.
  plan: { brands: 1, credits: 1000, priceMinor: 0, taxMinor: 0, display: "Free trial" },
  period: { start: null, end: null },
};

test("qa19-7: a comped plan shows Complimentary and No charge, never Free trial or Comped", async () => {
  const { PlanCard } = await loadPlanCard();
  const text = textOf(renderToHtml(PlanCard, { overview: compedOverview, onCancel() {} }));
  assert.match(text, /Complimentary/);
  assert.match(text, /1 brand · 1,000 credits a month · No charge/);
  assert.doesNotMatch(text, /Free trial/);
  assert.doesNotMatch(text, /Comped/);
});

test("qa19-14: an account owner is not offered Cancel plan on a comped plan", async () => {
  const { PlanCard } = await loadPlanCard();
  const comped = textOf(renderToHtml(PlanCard, { overview: compedOverview, onCancel() {} }));
  assert.doesNotMatch(comped, /Cancel plan/);
  const active = textOf(renderToHtml(PlanCard, { overview: baseOverview, onCancel() {} }));
  assert.match(active, /Cancel plan/);
  assert.match(active, /\u20b95,192 a month/);
  assert.match(active, /Renews 1 Jan 2027/);
});

test("qa19-14: the cancel dialog never renders a placeholder date", async () => {
  const { CancelPlanDialog, cancelSummary } = await loadCancelDialog();
  assert.equal(
    cancelSummary("2027-01-01T00:00:00.000Z"),
    "Your plan stays active until 1 Jan 2027. Credits expire then.",
  );
  for (const missing of [null, undefined, "", "not a date"]) {
    const sentence = cancelSummary(missing);
    assert.doesNotMatch(sentence, /—/);
    assert.match(sentence, /until the end of the current billing period/);
  }
  const text = textOf(
    renderToHtml(CancelPlanDialog, { open: true, endDate: null, onConfirm() {}, onClose() {} }),
  );
  assert.doesNotMatch(text, /—/);
  assert.match(text, /end of the current billing period/);
});

test("qa19-13: the billing country field is the shared Select with labelled items", async () => {
  const selectProps = [];
  const mod = await compileJsx(path.join(here, "BillingDetailsDialog.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", { ...React, useEffect() {} }],
      ["@/components/ui/alert", { Alert: passthrough("div"), AlertDescription: passthrough("div") }],
      ["@/components/ui/button", { Button: ({ children }) => React.createElement("button", null, children) }],
      [
        "@/components/ui/dialog",
        {
          Dialog: ({ children }) => React.createElement("div", null, children),
          DialogContent: ({ children }) => React.createElement("div", null, children),
          DialogDescription: passthrough("p"),
          DialogFooter: passthrough("div"),
          DialogHeader: passthrough("div"),
          DialogTitle: passthrough("h2"),
        },
      ],
      ["@/components/ui/input", { Input: (props) => React.createElement("input", props) }],
      ["@/components/ui/label", { Label: passthrough("label") }],
      [
        "@/components/ui/select",
        {
          Select: (props) => {
            selectProps.push(props);
            return React.createElement("div", { "data-slot": "select" }, props.children);
          },
          SelectContent: passthrough("div"),
          SelectItem: ({ children, value }) =>
            React.createElement("div", { "data-value": value }, children),
          SelectTrigger: passthrough("button"),
          SelectValue: () => null,
        },
      ],
    ]),
  });
  const html = renderToHtml(mod.BillingDetailsDialog, {
    open: true,
    currency: "INR",
    onSubmit() {},
    onCancel() {},
  });
  assert.doesNotMatch(html, /<select/);
  assert.match(html, /id="billing-country"/);
  assert.equal(selectProps.length, 1);
  const items = selectProps[0].items;
  assert.ok(Array.isArray(items) && items.length > 0);
  assert.deepEqual(
    items.find((item) => item.value === "IN"),
    { value: "IN", label: "India" },
  );
  assert.ok(items.every((item) => typeof item.label === "string" && item.label !== item.value));
});
