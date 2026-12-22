// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/ai-visibility/TrackerSetupReview.tsx:100-110
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import * as React from "react";
import { formatUsd } from "@/shared/pricing";
import { formatCredits } from "./CostReviewDialog";
import type { PriceQuote } from "@/shared/pricing";

export type MonthlyProjectionProps = {
  monthly: PriceQuote["monthly"] | null | undefined;
  className?: string;
  /**
   * F30: for a billing-managed quote, the credits sentence that replaces the
   * USD monthly estimate ("Included in your plan." / "This extra scan …").
   */
  creditsText?: string | null;
  /**
   * F30: credits each scheduled run uses, for a billing-managed quote. With
   * `monthly`, the line reads in credits per month instead of USD.
   */
  creditsPerRun?: number | null;
};

export function MonthlyProjection({ monthly, className, creditsText, creditsPerRun }: MonthlyProjectionProps) {
  if (creditsText) {
    return <p className={className}>{creditsText}</p>;
  }
  if (!monthly) return null;
  if (creditsPerRun != null) {
    return (
      <p className={className}>
        {`${formatCredits(creditsPerRun)} per ${monthly.interval === "daily" ? "day" : monthly.interval === "weekly" ? "week" : "month"} · about `}
        <strong>{formatCredits(creditsPerRun * monthly.runsPerMonth)}</strong> per month if it runs {monthly.interval}.
      </p>
    );
  }

  return (
    <p className={className}>
      <strong>{formatUsd(monthly.totalUsd)}</strong> estimated per month if it runs {monthly.interval}.
    </p>
  );
}
