// F30 R3-F11 — the billing page prices with the server's INR unit from
// `overview.checkout.inrUnitPaise` instead of the built-in 88,000 default.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const children = ({ children }) => React.createElement(React.Fragment, null, children);
const passthrough =
  (tag) =>
  ({ children, ...props }) =>
    React.createElement(tag, props, children);

async function loadComponents() {
  const modules = new Map([
    ["react", React],
    ["@/components/ui/alert", { Alert: passthrough("div"), AlertDescription: passthrough("div") }],
    ["@/components/ui/badge", { Badge: passthrough("span") }],
    ["@/components/ui/button", { Button: ({ children }) => React.createElement("button", null, children) }],
    [
      "@/components/ui/card",
      {
        Card: passthrough("div"),
        CardContent: passthrough("div"),
        CardDescription: passthrough("div"),
        CardHeader: passthrough("div"),
        CardTitle: passthrough("h2"),
      },
    ],
    ["@/shared/billing/plans", await import("../../../shared/billing/plans.ts")],
    ["./format", await import("./format.ts")],
  ]);
  const chooser = await compileJsx(path.join(here, "PlanChooser.tsx"), {
    typescript: true,
    modules,
  });
  const topup = await compileJsx(path.join(here, "TopupCard.tsx"), {
    typescript: true,
    modules,
  });
  return { PlanChooser: chooser.PlanChooser, TopupCard: topup.TopupCard };
}

const trialOverview = {
  brandKey: "acme",
  managed: true,
  role: "owner",
  isAccountOwner: true,
  accountOwnerEmail: "owner@acme.example",
  status: "trial",
  billingMode: null,
  currency: null,
  interval: null,
  plan: { brands: 1, credits: 0, priceMinor: 0, taxMinor: 0, display: "Free trial" },
  period: { start: null, end: null },
  pending: null,
  cancelAtPeriodEnd: false,
  credits: { available: 0, held: 0, planRemaining: 0, topupRemaining: 0, nextExpiry: null },
  trial: { scanAvailable: true },
  workspaces: [{ brandKey: "acme", displayName: "Acme", slotState: "active" }],
  payments: [],
  checkout: { available: true, reason: null, keyId: "rzp_test_EXAMPLE", mode: "test", inrUnitPaise: 90000 },
  reauthorizeUrl: null,
};

test("F30: PlanChooser prices INR with the overview's inrUnitPaise", async () => {
  const { PlanChooser } = await loadComponents();
  const html = renderToHtml(PlanChooser, {
    overview: trialOverview,
    billingCountry: null,
    onSubscribe() {},
    onUpgrade() {},
    onDowngrade() {},
  });
  // 5 units x round(90,000 x 1.18) = 5 x 106,200 = 531,000 paise.
  assert.match(html, /\u20b95,310 a month incl\. 18% GST/);
  assert.doesNotMatch(html, /\u20b95,192/);
});

test("F30: TopupCard prices INR with the overview's inrUnitPaise", async () => {
  const { TopupCard } = await loadComponents();
  const html = renderToHtml(TopupCard, {
    currency: "INR",
    inrUnitPaise: 90000,
    onTopup() {},
  });
  const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  assert.match(text, /1 \u00d7 1,000 credits \u00b7 \u20b91,062, valid 12 months/);
  assert.doesNotMatch(text, /\u20b91,038\.40/);
});
