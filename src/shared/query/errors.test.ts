// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/lib/error-messages.ts
//   src/client/lib/error-messages.test.ts
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.
//
// F05-AC-03 (unit half) — spend-refusal classification and view, and
// `describeError`. Browser case F05-B06 is Phase 3.
import test from "node:test";
import assert from "node:assert/strict";
import {
  BILLING_SETTINGS_HREF,
  CREDITS_REFUSAL_CODES,
  SPEND_REFUSAL_CODES,
  creditsRefusalView,
  describeError,
  isCreditsRefusal,
  isCreditsRefusalMessage,
  isSpendRefused,
  spendRefusedView,
} from "./errors.ts";
import { ApiError } from "./fetchJson.ts";

test("describeError returns an ApiError's message", () => {
  assert.equal(
    describeError(new ApiError(400, "validation_error", "Name is required.")),
    "Name is required.",
  );
});

test("describeError returns a plain Error's message (custom, non-code)", () => {
  assert.equal(
    describeError(new Error("Something failed: try again")),
    "Something failed: try again",
  );
});

test("describeError uses the fallback for an Error with an empty message", () => {
  assert.equal(describeError(new Error(""), "Custom fallback"), "Custom fallback");
  assert.equal(
    describeError(new Error("")),
    "Something went wrong. Please try again.",
  );
});

test("describeError uses the fallback for non-Errors, including thrown strings", () => {
  assert.equal(describeError("boom", "Custom fallback"), "Custom fallback");
  assert.equal(describeError(undefined, "Custom fallback"), "Custom fallback");
  assert.equal(describeError(null, "Custom fallback"), "Custom fallback");
  assert.equal(describeError({ message: "x" }, "Custom fallback"), "Custom fallback");
});

test("describeError default fallback is the spec text", () => {
  assert.equal(describeError("boom"), "Something went wrong. Please try again.");
  assert.equal(describeError(undefined), "Something went wrong. Please try again.");
});

test("SPEND_REFUSAL_CODES is exactly the four spec codes", () => {
  assert.deepEqual(
    [...SPEND_REFUSAL_CODES],
    ["feature_disabled", "daily_cap", "workspace_cap", "over_approved_max"],
  );
});

test("isSpendRefused is true only for an ApiError with a spend-refusal code", () => {
  for (const code of SPEND_REFUSAL_CODES) {
    assert.equal(isSpendRefused(new ApiError(403, code, "m")), true, code);
  }
  assert.equal(isSpendRefused(new ApiError(400, "validation_error", "m")), false);
  assert.equal(isSpendRefused(new ApiError(401, "unauthenticated", "m")), false);
  // A plain Error or lookalike object with a spend code is not an ApiError.
  assert.equal(isSpendRefused(Object.assign(new Error("m"), { code: "daily_cap" })), false);
  assert.equal(isSpendRefused({ code: "daily_cap", status: 403 }), false);
  assert.equal(isSpendRefused(null), false);
  assert.equal(isSpendRefused("daily_cap"), false);
});

test("spendRefusedView: titles, usage link and message per code", () => {
  const expected = {
    feature_disabled: ["Not available for this workspace", false],
    daily_cap: ["Daily spend limit reached", true],
    workspace_cap: ["Monthly spend limit reached", true],
    over_approved_max: ["The price changed", false],
  } as const;
  for (const code of SPEND_REFUSAL_CODES) {
    const err = new ApiError(403, code, `API says ${code}.`);
    if (!isSpendRefused(err)) throw new Error("expected spend refusal");
    const view = spendRefusedView(err);
    assert.equal(view.title, expected[code][0], code);
    assert.equal(view.showUsageLink, expected[code][1], code);
    assert.equal(view.message, `API says ${code}.`, code);
    assert.equal(view.recovery, null, code);
    assert.equal(view.text, `API says ${code}.`, code);
  }
});

test("spendRefusedView passes the API recovery through, or null", () => {
  const withRecovery = new ApiError(403, "daily_cap", "Limit hit.", {
    recovery: "Try again tomorrow.",
  });
  if (!isSpendRefused(withRecovery)) throw new Error("expected spend refusal");
  assert.deepEqual(spendRefusedView(withRecovery), {
    title: "Daily spend limit reached",
    message: "Limit hit.",
    recovery: "Try again tomorrow.",
    text: "Limit hit. Try again tomorrow.",
    showUsageLink: true,
  });
});

test("isCreditsRefusal matches only the three F30 codes on an ApiError", () => {
  assert.deepEqual([...CREDITS_REFUSAL_CODES], [
    "insufficient_credits",
    "subscription_required",
    "brand_slot_required",
  ]);
  for (const code of CREDITS_REFUSAL_CODES) {
    assert.equal(isCreditsRefusal(new ApiError(402, code, "m")), true, code);
  }
  assert.equal(isCreditsRefusal(new ApiError(403, "daily_cap", "m")), false);
  assert.equal(isCreditsRefusal(new ApiError(400, "validation_error", "m")), false);
  assert.equal(isCreditsRefusal(Object.assign(new Error("m"), { code: "insufficient_credits" })), false);
  assert.equal(isCreditsRefusal(null), false);
});

test("creditsRefusalView keeps the server copy and points at Settings → Billing", () => {
  const err = new ApiError(
    402,
    "insufficient_credits",
    "You need 40 credits for this. You have 10.",
    { recovery: "Buy more credits or raise your monthly credits in Settings → Billing." },
  );
  if (!isCreditsRefusal(err)) throw new Error("expected credits refusal");
  assert.deepEqual(creditsRefusalView(err), {
    title: "Not enough credits",
    message: "You need 40 credits for this. You have 10.",
    recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
    text: "You need 40 credits for this. You have 10. Buy more credits or raise your monthly credits in Settings → Billing.",
    href: BILLING_SETTINGS_HREF,
  });
  assert.equal(BILLING_SETTINGS_HREF, "/portal/settings/billing");
  const notActive = new ApiError(402, "subscription_required", "Your plan is not active.");
  assert.equal(
    isCreditsRefusal(notActive) ? creditsRefusalView(notActive).recovery : "missing",
    null,
  );
});

test("isCreditsRefusalMessage recognises the three refusal copies", () => {
  assert.equal(isCreditsRefusalMessage("You need 1,200 credits for this. You have 940."), true);
  assert.equal(isCreditsRefusalMessage("Your plan is not active."), true);
  assert.equal(isCreditsRefusalMessage("Your free scan has been used."), true);
  assert.equal(isCreditsRefusalMessage("This workspace is not covered by your plan."), true);
  assert.equal(isCreditsRefusalMessage("Could not start the scan."), false);
  assert.equal(isCreditsRefusalMessage(null), false);
});
