"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  BILLING,
  formatMinor,
  topupPrice,
  type Currency,
} from "@/shared/billing/plans";

/** F30 §6.6 — top-up blocks, priced live, one-time order checkout. */
export function TopupCard({
  currency,
  inrUnitPaise,
  busy = false,
  disabled = false,
  onTopup,
}: {
  currency: Currency;
  /** The server's configured INR unit price, from `overview.checkout`. */
  inrUnitPaise: number;
  busy?: boolean;
  disabled?: boolean;
  onTopup(blocks: number): void;
}) {
  const [blocks, setBlocks] = useState(1);
  const price = topupPrice(blocks, currency, {
    BILLING_INR_UNIT_PAISE: String(inrUnitPaise),
  });
  const priceText = `${blocks} × ${BILLING.topupBlockCredits.toLocaleString("en-US")} credits · ${formatMinor(
    price.totalMinor,
    currency,
  )}, valid ${BILLING.topupExpiryMonths} months`;
  const valueText = `${blocks} × ${BILLING.topupBlockCredits.toLocaleString("en-US")} credits`;

  return (
    <Card data-slot="billing-topup-card">
      <CardHeader>
        <CardTitle>Top up</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="billing-topup-blocks" className="text-sm font-medium">
              Top-up blocks
            </label>
            <span className="text-sm tabular-nums text-muted-foreground">
              {valueText}
            </span>
          </div>
          <input
            id="billing-topup-blocks"
            type="range"
            min={1}
            max={BILLING.maxTopupBlocks}
            step={1}
            value={blocks}
            disabled={busy || disabled}
            aria-valuetext={valueText}
            onChange={(event) => setBlocks(Number(event.target.value))}
            className="h-2 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
          />
          <p className="text-sm font-medium">{priceText}</p>
          {currency === "INR" ? (
            <p className="text-xs text-muted-foreground">
              Price includes 18% GST. Top-up credits are valid for 12 months.
            </p>
          ) : null}
        </div>
        <Button
          type="button"
          disabled={busy || disabled}
          pending={busy}
          onClick={() => onTopup(blocks)}
        >
          Buy top-up
        </Button>
      </CardContent>
    </Card>
  );
}
