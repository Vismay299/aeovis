"use client";

// F30 §6.6 — the three client billing events. The literal event names live
// here so `src/shared/telemetry/wiring.test.ts` can prove the emitter.

import { trackEvent } from "@/shared/telemetry/client";

export type BillingCheckoutFlowKind =
  | "subscription"
  | "order"
  | "topup"
  | "upgrade";

export type BillingViewedStatus =
  | "trial"
  | "active"
  | "past_due"
  | "halted"
  | "cancelled"
  | "comped";

export type BillingEventCurrency = "INR" | "USD";

export function trackBillingPageViewed(status: BillingViewedStatus): void {
  trackEvent("billing:page_viewed", { status });
}

export function trackBillingCheckoutStarted(
  kind: BillingCheckoutFlowKind,
  currency: BillingEventCurrency,
): void {
  trackEvent("billing:checkout_started", { kind, currency });
}

export function trackBillingCheckoutCompleted(
  kind: BillingCheckoutFlowKind,
  currency: BillingEventCurrency,
): void {
  trackEvent("billing:checkout_completed", { kind, currency });
}
