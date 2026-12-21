import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../../shared/http/appError.ts";
import type { Currency } from "../../../shared/billing/plans.ts";
import type { RazorpayClient } from "./client.ts";

export function providerPlanKey(currency: string, unitAmountMinor: number): string {
  return `monthly:${currency}:${unitAmountMinor}`;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "23505"
  );
}

function billingUnavailable(cause?: unknown): AppError {
  return new AppError(
    503,
    "billing_unavailable",
    "Billing is temporarily unavailable. Please try again.",
    { cause }
  );
}

/**
 * Returns the Razorpay plan id for one monthly plan unit in a currency. The
 * mapping is persisted in billing_provider_plans, so the provider plan is
 * created once per (currency, unit amount) and reused by every subscription.
 */
export async function ensureProviderPlan(
  admin: SupabaseClient,
  client: RazorpayClient,
  i: { currency: Currency; unitAmountMinor: number }
): Promise<string> {
  const planKey = providerPlanKey(i.currency, i.unitAmountMinor);

  const existing = await admin
    .from("billing_provider_plans")
    .select("provider_plan_id")
    .eq("plan_key", planKey)
    .maybeSingle();
  if (existing.error) throw billingUnavailable(existing.error);
  const found = existing.data as { provider_plan_id?: string } | null;
  if (found?.provider_plan_id) return found.provider_plan_id;

  const created = await client.createPlan({
    period: "monthly",
    interval: 1,
    item: {
      name: "Perceev plan unit",
      amount: i.unitAmountMinor,
      currency: i.currency,
      description: "One $10 plan unit per month",
    },
  });
  if (!created || typeof created.id !== "string" || created.id.length === 0) {
    throw new AppError(
      502,
      "payment_provider_error",
      "The payment provider did not respond. Please try again later."
    );
  }

  const inserted = await admin.from("billing_provider_plans").insert({
    plan_key: planKey,
    provider: "razorpay",
    provider_plan_id: created.id,
    currency: i.currency,
    period: "monthly",
    unit_amount_minor: i.unitAmountMinor,
  });
  if (inserted.error) {
    if (isUniqueViolation(inserted.error)) {
      const raced = await admin
        .from("billing_provider_plans")
        .select("provider_plan_id")
        .eq("plan_key", planKey)
        .maybeSingle();
      if (raced.error) throw billingUnavailable(raced.error);
      const racedId = (raced.data as { provider_plan_id?: string } | null)?.provider_plan_id;
      if (racedId) return racedId;
    }
    throw billingUnavailable(inserted.error);
  }
  return created.id;
}
