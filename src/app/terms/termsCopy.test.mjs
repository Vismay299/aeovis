// Launch QA qa02-4 / qa02-5: the terms describe the F30 billing model as built,
// with numbers read from the billing constants, and both legal pages print a
// readable revision date.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import React from "react";
import { compileJsx, renderToHtml, textOf } from "../../server/renderHarness.mjs";
import * as plans from "../../shared/billing/plans.ts";
import * as legal from "../../server/legal.js";

const here = import.meta.dirname;
const link = { __esModule: true, default: ({ children, ...props }) => React.createElement("a", props, children) };

async function termsText() {
  const page = await compileJsx(path.join(here, "page.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/link", link],
      ["@/shared/billing/plans", plans],
      ["@/components/legal/LegalPage", { __esModule: true,
        default: ({ title, children }) => React.createElement("main", null, React.createElement("h1", null, title), children),
        LegalContact: () => React.createElement("a", { href: `mailto:${legal.LEGAL_CONTACT_EMAIL}` }, legal.LEGAL_CONTACT_EMAIL),
      }],
    ]),
  });
  return textOf(renderToHtml(page.default));
}

test("terms cover plans, credits, Razorpay, renewals, cancellation and refunds", async () => {
  const text = await termsText();
  for (const heading of ["Plans, credits and payments", "Renewals, changes and cancellation", "Credits", "Refunds"]) {
    assert.match(text, new RegExp(heading), heading);
  }
  assert.match(text, /processed by Razorpay by card, UPI or bank mandate \(e-mandate\)/);
  assert.match(text, /Razorpay issues GST invoices/);
  assert.match(text, /Card details are handled by Razorpay and are not stored by Perceev/);
  assert.match(text, /If you cancel, your plan stays active until the end of the current billing period/);
  assert.match(text, /We review refund requests case by case/);
  assert.doesNotMatch(text, /money-back|full refund|refund within/i, "no refund promise beyond case by case");
});

test("the numbers in the terms come from the billing constants", async () => {
  const text = await termsText();
  const { BILLING } = plans;
  assert.match(text, new RegExp(`up to ${BILLING.questionsPerBrand} questions`));
  assert.match(text, new RegExp(`include ${Math.round(BILLING.gstRate * 100)}% GST`));
  assert.match(text, /above ₹15,000 a month/);
  assert.equal(BILLING.rbiAutoDebitLimitPaise, 1_500_000);
  assert.match(text, new RegExp(`unpaid ${BILLING.invoiceGraceDays} days after the period ends`));
  assert.match(text, new RegExp(`expire ${BILLING.topupExpiryMonths} months after purchase`));
});

test("legal pages print the revision date the same readable way", async () => {
  const mod = await compileJsx(path.join(here, "../../components/legal/LegalPage.jsx"), {
    modules: new Map([
      ["react", React],
      ["next/link", link],
      ["@/components/landing/SiteNav", { SiteNav: () => null }],
      ["@/components/landing/SiteFooter", { SiteFooter: () => null }],
      ["@/server/legal", legal],
    ]),
  });
  assert.equal(mod.formatLegalDate("2026-10-22"), "October 22, 2026");
  assert.equal(mod.formatLegalDate("2026-01-01"), "January 1, 2026");
  assert.equal(mod.formatLegalDate(legal.LEGAL_LAST_UPDATED), legal.LEGAL_LAST_UPDATED);
  const html = renderToHtml(mod.default, { eyebrow: "PRIVACY", title: "Privacy Policy", updated: "2026-10-22", children: null });
  assert.match(textOf(html), /Last updated: October 22, 2026/);
  assert.doesNotMatch(html, /2026-10-22/);
});
