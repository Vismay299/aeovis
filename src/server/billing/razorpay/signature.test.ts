import test from "node:test";
import assert from "node:assert/strict";
import {
  hmacHex,
  safeEqualHex,
  verifyOrderPayment,
  verifySubscriptionPayment,
  verifyWebhookSignature,
} from "./signature.ts";

const WEBHOOK_SECRET = "whsec_EXAMPLE_NOT_A_REAL_SECRET";
const KEY_SECRET = "rzp_test_EXAMPLE_SECRET";
const RAW_BODY = '{"event":"order.paid"}';
const WEBHOOK_SIGNATURE = "0fee4a68ca61b72d4f6b824f8af656697c11e578d12c9308ef87aa32ad959634";

test("hmacHex matches a known SHA-256 HMAC vector", () => {
  assert.equal(
    hmacHex("key", "The quick brown fox jumps over the lazy dog"),
    "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
  );
});

test("safeEqualHex compares equal digests and rejects different ones", () => {
  assert.equal(safeEqualHex(WEBHOOK_SIGNATURE, WEBHOOK_SIGNATURE), true);
  assert.equal(safeEqualHex(WEBHOOK_SIGNATURE, WEBHOOK_SIGNATURE.slice(0, -1) + "0"), false);
  assert.equal(safeEqualHex(WEBHOOK_SIGNATURE, WEBHOOK_SIGNATURE.slice(0, -1)), false);
  assert.equal(safeEqualHex("", ""), true);
  assert.equal(safeEqualHex("", "a"), false);
});

test("verifyWebhookSignature accepts the HMAC of the exact raw body", () => {
  assert.equal(verifyWebhookSignature(RAW_BODY, WEBHOOK_SIGNATURE, WEBHOOK_SECRET), true);
  // Re-serialising JSON changes the bytes, so the signature must not verify.
  const reserialised = JSON.stringify(JSON.parse(RAW_BODY), null, 2);
  assert.equal(verifyWebhookSignature(reserialised, WEBHOOK_SIGNATURE, WEBHOOK_SECRET), false);
});

test("verifyWebhookSignature rejects tampered bodies, bad signatures, and missing secrets", () => {
  assert.equal(verifyWebhookSignature('{"event":"order.failed"}', WEBHOOK_SIGNATURE, WEBHOOK_SECRET), false);
  assert.equal(verifyWebhookSignature(RAW_BODY, "0".repeat(64), WEBHOOK_SECRET), false);
  assert.equal(verifyWebhookSignature(RAW_BODY, null, WEBHOOK_SECRET), false);
  assert.equal(verifyWebhookSignature(RAW_BODY, "", WEBHOOK_SECRET), false);
  assert.equal(verifyWebhookSignature(RAW_BODY, WEBHOOK_SIGNATURE, ""), false);
  assert.equal(verifyWebhookSignature(RAW_BODY, "not-hex", WEBHOOK_SECRET), false);
});

test("verifySubscriptionPayment checks HMAC(payment_id|subscription_id, key_secret)", () => {
  const signature = "f805934fb8fe02a7f86aafbe8486dde7641d8d005311a299503e2588ddf9541d";
  assert.equal(
    verifySubscriptionPayment({
      paymentId: "pay_00000000000001",
      subscriptionId: "sub_00000000000001",
      signature,
      keySecret: KEY_SECRET,
    }),
    true
  );
  assert.equal(
    verifySubscriptionPayment({
      paymentId: "pay_00000000000002",
      subscriptionId: "sub_00000000000001",
      signature,
      keySecret: KEY_SECRET,
    }),
    false
  );
  assert.equal(
    verifySubscriptionPayment({
      paymentId: "pay_00000000000001",
      subscriptionId: "sub_00000000000002",
      signature,
      keySecret: KEY_SECRET,
    }),
    false
  );
  assert.equal(
    verifySubscriptionPayment({
      paymentId: "pay_00000000000001",
      subscriptionId: "sub_00000000000001",
      signature,
      keySecret: "wrong-secret",
    }),
    false
  );
});

test("verifyOrderPayment checks HMAC(order_id|payment_id, key_secret)", () => {
  const signature = "d31d2784f9cd19746b75f09d129077a9ec6ce0d12ed74cbb27431e041651a2ab";
  assert.equal(
    verifyOrderPayment({
      orderId: "order_00000000000001",
      paymentId: "pay_00000000000001",
      signature,
      keySecret: KEY_SECRET,
    }),
    true
  );
  assert.equal(
    verifyOrderPayment({
      orderId: "order_00000000000002",
      paymentId: "pay_00000000000001",
      signature,
      keySecret: KEY_SECRET,
    }),
    false
  );
  assert.equal(
    verifyOrderPayment({
      orderId: "order_00000000000001",
      paymentId: "pay_00000000000001",
      signature: "",
      keySecret: KEY_SECRET,
    }),
    false
  );
});
