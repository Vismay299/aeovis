"use client";

// The price of one more page of Top Keywords / Top Pages rows, and the card
// shown when the rows for this view are not loaded yet. Both read the live
// quote for the page action, so a billing-managed workspace (its quote carries
// credits) sees credits and any other workspace sees the USD ceiling.

import { PricedActionButton } from "@/components/app/cost/PricedActionButton";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import {
  creditsAmountLabel,
  quoteCreditsOf,
} from "@/components/app/cost/CostReviewDialog";
import { formatUsd, type PriceQuote } from "@/shared/pricing";
import type { ResearchScope } from "@/shared/researchScope";

export type DomainPageAction = "domain.keywords.page" | "domain.pages.page";

export type DomainPageInput = {
  domain: string;
  scope: ResearchScope;
  locationCode: number;
  pageSize: number;
};

/** "Each new page, sort or filter uses 3 credits." (or the USD ceiling). */
export function domainPageCostText(quote: PriceQuote | null | undefined): string {
  const credits = quoteCreditsOf(quote);
  if (credits) {
    return `Each new page, sort or filter uses ${creditsAmountLabel(credits)}.`;
  }
  if (quote) {
    return `Each new page, sort or filter costs up to ${formatUsd(Math.ceil(quote.totalUsd * 100) / 100)}.`;
  }
  return "Each new page, sort or filter costs …";
}

export function DomainPageCostHint({
  brandKey,
  action,
  input,
}: {
  brandKey: string;
  action: DomainPageAction;
  input: DomainPageInput;
}) {
  const quote = usePriceQuote(
    { brandKey, action, input },
    { enabled: Boolean(brandKey && input.domain) },
  );
  return (
    <>
      {domainPageCostText(quote.isError ? null : quote.data)} Pages are reused for
      12 hours.
    </>
  );
}

/**
 * The rows for this view are not in the cache. An empty table here would read
 * as "this domain has no pages", so say they are not loaded and offer the
 * priced load instead.
 */
export function DomainRowsNotLoaded({
  brandKey,
  action,
  input,
  what,
  displayTarget,
  pending,
  onRun,
}: {
  brandKey: string;
  action: DomainPageAction;
  input: DomainPageInput;
  /** "Top pages" / "Top keywords". */
  what: string;
  displayTarget: string;
  pending: boolean;
  onRun: (maxUsd: number) => void;
}) {
  return (
    <div className="space-y-3 px-4 py-6">
      <div className="space-y-1">
        <p className="text-sm font-medium">
          {what} for {displayTarget} are not loaded.
        </p>
        <p className="text-sm text-muted-foreground">
          Loading them buys this page of results. Pages are reused for 12 hours.
        </p>
      </div>
      <PricedActionButton
        label={`Load ${what.toLowerCase()}`}
        pendingLabel="Loading…"
        brandKey={brandKey}
        action={action}
        input={input}
        pending={pending}
        onRun={onRun}
        dialogTitle={`Load ${what.toLowerCase()}`}
        confirmLabel="Load"
      />
    </div>
  );
}
