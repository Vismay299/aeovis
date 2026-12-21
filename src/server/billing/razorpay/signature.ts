import { createHmac, timingSafeEqual } from "node:crypto";

/** HMAC-SHA256, lowercase hex. Used by both webhook and Checkout verification. */
export function hmacHex(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

/**
 * Constant-time comparison of two hex digests. A length mismatch is answered
 * before timingSafeEqual (which throws on different lengths) — the digest
 * length is fixed and public, so that leaks nothing about the secret.
 */
export function safeEqualHex(a: string, b: string): boolean {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Razorpay webhook: x-razorpay-signature = HMAC_SHA256(rawBody, webhookSecret). */
export function verifyWebhookSignature(
  rawBody: string,
  signature: string | null,
  secret: string
): boolean {
  if (!secret || typeof signature !== "string" || signature.length === 0) return false;
  const expected = hmacHex(secret, rawBody);
  return safeEqualHex(expected, signature.trim());
}

/** Razorpay Checkout subscription handler: HMAC_SHA256(`${payment_id}|${subscription_id}`, key_secret). */
export function verifySubscriptionPayment(i: {
  paymentId: string;
  subscriptionId: string;
  signature: string;
  keySecret: string;
}): boolean {
  if (!i.keySecret || !i.paymentId || !i.subscriptionId || typeof i.signature !== "string") {
    return false;
  }
  const expected = hmacHex(i.keySecret, `${i.paymentId}|${i.subscriptionId}`);
  return safeEqualHex(expected, i.signature.trim());
}

/** Razorpay Checkout order handler: HMAC_SHA256(`${order_id}|${payment_id}`, key_secret). */
export function verifyOrderPayment(i: {
  orderId: string;
  paymentId: string;
  signature: string;
  keySecret: string;
}): boolean {
  if (!i.keySecret || !i.orderId || !i.paymentId || typeof i.signature !== "string") {
    return false;
  }
  const expected = hmacHex(i.keySecret, `${i.orderId}|${i.paymentId}`);
  return safeEqualHex(expected, i.signature.trim());
}
