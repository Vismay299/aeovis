// Prompt Explorer's Ask dialog: one price-breakdown row per selected model.

import { exploreModelCredits, formatCredits } from "../../../shared/billing/rateCard.ts";
import { formatUsd, type PriceQuote } from "../../../shared/pricing.ts";

type QuoteLine = PriceQuote["lines"][number];

/**
 * One row of the Ask dialog's price breakdown. A billing-managed workspace
 * sees each model's credits (0 for a skipped or reused model) and no dollar
 * amounts; other workspaces keep the provider USD line.
 */
export function exploreBreakdownRow(
  q: PriceQuote,
  line: QuoteLine,
): { label: string; price: string } {
  if (!q.credits) {
    return { label: line.label, price: formatUsd(line.totalUsd) };
  }
  // "ChatGPT · up to $0.09" → "ChatGPT"; skipped/reused notes stay.
  const label = line.label.replace(/\s*·\s*up to \$[\d.,]+\s*$/, "");
  const model = typeof line.model === "string" ? line.model : null;
  const billable = (q as { billableModels?: unknown }).billableModels;
  const asked = Array.isArray(billable)
    ? model !== null && billable.includes(model)
    : line.totalUsd > 0;
  const credits = asked && model !== null ? exploreModelCredits(model) : 0;
  return { label, price: formatCredits(credits) };
}
