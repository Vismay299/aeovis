"use client";

// F30 — for price notes that have no quote of their own (a hint beside a
// toggle, a per-page or per-check estimate): is this workspace billed in
// credits, and what does a USD estimate come to in credits? The rate card is
// the same one the server charges by, so the figure matches the charge.

import { usePortal } from "@/components/portal/PortalShell";
import { useBillingOverview } from "@/components/portal/billing/hooks/useBilling";
import { rateFor } from "@/shared/billing/rateCard";

/**
 * How the workspace is billed: `true` credits, `false` USD, `null` not known
 * yet (the billing overview is still loading). While it is `null` a caller
 * shows no price text at all: guessing USD would flash dollars in a credits
 * workspace (rq08-3), and guessing credits would do the reverse.
 */
export type CreditsBilling = boolean | null;

/** The pure rule behind `useCreditsBilling`, exported for tests. */
export function creditsBillingState({
  billingEnabled,
  pending,
  managed,
}: {
  billingEnabled: boolean;
  pending: boolean;
  managed: boolean | undefined;
}): CreditsBilling {
  // Without the billing feature the workspace is never credits-billed.
  if (!billingEnabled) return false;
  if (managed === true) return true;
  // Loading: unknown. An overview that failed to load keeps the USD copy,
  // as before; the paid dialogs read credits from their own quote.
  return pending ? null : false;
}

/** True/false when known, null while the billing overview loads. */
export function useCreditsBilling(): CreditsBilling {
  let brandKey = "";
  let billingEnabled = false;
  try {
    const portal = usePortal();
    brandKey = portal.brandKey ?? "";
    billingEnabled = Boolean(portal.features?.billing);
  } catch {
    // Rendered outside PortalShell (isolated tests): USD copy.
  }
  const overview = useBillingOverview(brandKey, { enabled: billingEnabled });
  return creditsBillingState({
    billingEnabled: billingEnabled && Boolean(brandKey),
    pending: overview.isPending,
    managed: overview.data?.managed,
  });
}

/**
 * Credits an action would charge for a USD quote total, by the rate card.
 * Null when the action has no rate entry.
 */
export function estimateCredits(
  action: string,
  totalUsd: number,
  opts: { units?: Array<{ key: string; count: number }>; input?: unknown } = {},
): number | null {
  const entry = rateFor(action);
  if (!entry) return null;
  const credits = entry.credits({
    quote: { totalUsd, units: opts.units ?? [] },
    input: opts.input,
  });
  return Number.isFinite(credits) ? Math.max(0, Math.ceil(credits)) : null;
}

/** Live rank checks cost 2 credits per keyword per device; queued ones 1. */
export const RANK_CHECK_MAX_CREDITS = 2;
