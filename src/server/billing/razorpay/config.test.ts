import test from "node:test";
import assert from "node:assert/strict";
import { razorpayConfig } from "./config.ts";

const COMPLETE = {
  RAZORPAY_KEY_ID: "rzp_test_EXAMPLE_KEY",
  RAZORPAY_KEY_SECRET: "rzp_test_EXAMPLE_SECRET",
  RAZORPAY_WEBHOOK_SECRET: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
};

test("razorpayConfig returns null unless all three secrets are set", () => {
  assert.equal(razorpayConfig({}), null);
  assert.equal(razorpayConfig({ RAZORPAY_KEY_ID: COMPLETE.RAZORPAY_KEY_ID }), null);
  assert.equal(razorpayConfig({ ...COMPLETE, RAZORPAY_KEY_SECRET: "" }), null);
  assert.equal(razorpayConfig({ ...COMPLETE, RAZORPAY_WEBHOOK_SECRET: "   " }), null);
  assert.equal(razorpayConfig({ ...COMPLETE, RAZORPAY_KEY_ID: undefined }), null);
});

test("razorpayConfig reports test mode for non-live key ids", () => {
  assert.deepEqual(razorpayConfig(COMPLETE), {
    keyId: "rzp_test_EXAMPLE_KEY",
    keySecret: "rzp_test_EXAMPLE_SECRET",
    webhookSecret: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
    mode: "test",
  });
  assert.equal(razorpayConfig({ ...COMPLETE, RAZORPAY_KEY_ID: "EXAMPLE_KEY" })?.mode, "test");
});

test("razorpayConfig detects live mode from the rzp_live_ prefix", () => {
  const cfg = razorpayConfig({
    ...COMPLETE,
    RAZORPAY_KEY_ID: "rzp_live_EXAMPLE_KEY",
  });
  assert.equal(cfg?.mode, "live");
  assert.equal(cfg?.keyId, "rzp_live_EXAMPLE_KEY");
});

test("razorpayConfig trims surrounding whitespace from env values", () => {
  const cfg = razorpayConfig({
    RAZORPAY_KEY_ID: "  rzp_test_EXAMPLE_KEY  ",
    RAZORPAY_KEY_SECRET: " rzp_test_EXAMPLE_SECRET\n",
    RAZORPAY_WEBHOOK_SECRET: "\twhsec_EXAMPLE_NOT_A_REAL_SECRET ",
  });
  assert.deepEqual(cfg, {
    keyId: "rzp_test_EXAMPLE_KEY",
    keySecret: "rzp_test_EXAMPLE_SECRET",
    webhookSecret: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
    mode: "test",
  });
});
