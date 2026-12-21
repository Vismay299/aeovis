export type RazorpayMode = "test" | "live";

export type RazorpayConfig = {
  keyId: string;
  keySecret: string;
  webhookSecret: string;
  mode: RazorpayMode;
};

function envString(env: Record<string, string | undefined>, name: string): string {
  const raw = env?.[name];
  return typeof raw === "string" ? raw.trim() : "";
}

/**
 * Razorpay is configured only when every secret it needs to create a payment
 * AND verify a webhook is present. Without all three, billing refuses purchases
 * with 503 billing_not_configured instead of half-working.
 */
export function razorpayConfig(
  env: Record<string, string | undefined> = process.env
): RazorpayConfig | null {
  const keyId = envString(env, "RAZORPAY_KEY_ID");
  const keySecret = envString(env, "RAZORPAY_KEY_SECRET");
  const webhookSecret = envString(env, "RAZORPAY_WEBHOOK_SECRET");
  if (!keyId || !keySecret || !webhookSecret) return null;
  return {
    keyId,
    keySecret,
    webhookSecret,
    mode: keyId.startsWith("rzp_live_") ? "live" : "test",
  };
}
