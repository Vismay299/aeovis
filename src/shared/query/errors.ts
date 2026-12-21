// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/lib/error-messages.ts
//   src/client/lib/error-messages.test.ts
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.
//
// F05 §6.2 — error helpers and the spend-refusal view. Our routes send human
// messages, so the message wins; the code drives the spend card.

import { isApiError, type ApiError } from "./fetchJson.ts";

export const SPEND_REFUSAL_CODES = [
  "feature_disabled",
  "daily_cap",
  "workspace_cap",
  "over_approved_max",
] as const;

export type SpendRefusalCode = (typeof SPEND_REFUSAL_CODES)[number];

const DEFAULT_ERROR_MESSAGE = "Something went wrong. Please try again.";

export function isSpendRefused(
  e: unknown,
): e is ApiError & { code: SpendRefusalCode } {
  return (
    isApiError(e) && (SPEND_REFUSAL_CODES as readonly string[]).includes(e.code)
  );
}

/**
 * ApiError -> its message; Error with a message -> message; anything else
 * (including thrown strings) -> `fallback`.
 */
export function describeError(e: unknown, fallback?: string): string {
  if (e instanceof Error && e.message) return e.message;
  return fallback ?? DEFAULT_ERROR_MESSAGE;
}

const SPEND_TITLES: Record<
  SpendRefusalCode,
  { title: string; showUsageLink: boolean }
> = {
  feature_disabled: {
    title: "Not available for this workspace",
    showUsageLink: false,
  },
  daily_cap: { title: "Daily spend limit reached", showUsageLink: true },
  workspace_cap: { title: "Monthly spend limit reached", showUsageLink: true },
  over_approved_max: { title: "The price changed", showUsageLink: false },
};

export function spendRefusedView(e: ApiError & { code: SpendRefusalCode }): {
  title: string;
  message: string;
  recovery: string | null;
  /** The message and the recovery sentence, as the card and the toast show them. */
  text: string;
  showUsageLink: boolean;
} {
  const row = SPEND_TITLES[e.code];
  const recovery = e.recovery ?? null;
  return {
    title: row.title,
    message: e.message,
    recovery,
    text: [e.message, recovery].filter(Boolean).join(" "),
    showUsageLink: row.showUsageLink,
  };
}

// F30 — credit and plan refusals from a run (402). The server sends the
// customer-facing message and recovery; the CTA is always Settings → Billing.
export const CREDITS_REFUSAL_CODES = [
  "insufficient_credits",
  "subscription_required",
  "brand_slot_required",
] as const;

export type CreditsRefusalCode = (typeof CREDITS_REFUSAL_CODES)[number];

export const BILLING_SETTINGS_HREF = "/portal/settings/billing";

export function isCreditsRefusal(
  e: unknown,
): e is ApiError & { code: CreditsRefusalCode } {
  return (
    isApiError(e) &&
    (CREDITS_REFUSAL_CODES as readonly string[]).includes(e.code)
  );
}

const CREDITS_REFUSAL_TITLES: Record<CreditsRefusalCode, string> = {
  insufficient_credits: "Not enough credits",
  subscription_required: "Your plan is not active",
  brand_slot_required: "This workspace is not covered",
};

export function creditsRefusalView(
  e: ApiError & { code: CreditsRefusalCode },
): {
  title: string;
  message: string;
  recovery: string | null;
  text: string;
  href: string;
} {
  const recovery = e.recovery ?? null;
  return {
    title: CREDITS_REFUSAL_TITLES[e.code],
    message: e.message,
    recovery,
    text: [e.message, recovery].filter(Boolean).join(" "),
    href: BILLING_SETTINGS_HREF,
  };
}

/**
 * `useScanTracker` keeps only the refusal's message, so a scan-start refusal
 * that has already lost its code can still show the Settings → Billing button.
 */
export function isCreditsRefusalMessage(
  message: string | null | undefined,
): boolean {
  if (!message) return false;
  return (
    /^You need \d[\d,]* credits for this\. You have \d[\d,]*\.$/.test(message) ||
    message === "Your plan is not active." ||
    message === "Your free scan has been used." ||
    message === "This workspace is not covered by your plan."
  );
}
