"use client";

import * as React from "react";
import { usePortal } from "./PortalShell";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import { CostReviewDialog, GoToBillingLink } from "@/components/app/cost/CostReviewDialog";
import { Button } from "@/components/ui/button";
import { isCreditsRefusalMessage } from "@/shared/query/errors";

export function ScanCostReview() {
  const { brandKey, scan } = usePortal();
  if (!scan?.review?.open) return null;
  return <OpenScanReview key={brandKey} />;
}

function OpenScanReview() {
  const [aioOnly, setAioOnly] = React.useState(false);
  return <ScanQuote key={String(aioOnly)} aioOnly={aioOnly} selectAio={() => setAioOnly(true)} />;
}

function ScanQuote({ aioOnly, selectAio }: { aioOnly: boolean; selectAio: () => void }) {
  const { brandKey, scan } = usePortal();
  const quote = usePriceQuote(
    {
      brandKey,
      action: "ai_visibility.scan.run",
      input: { panelKey: "default", ...(aioOnly ? { aioOnly: true } : {}) },
    },
    { enabled: Boolean(brandKey && scan?.review?.open) },
  );

  if (!scan?.review) return null;

  return (
    <CostReviewDialog
      open={Boolean(scan.review.open)}
      title={aioOnly ? "Run scan with Google AI Overview only" : "Run scan"}
      confirmLabel="Run scan"
      pendingLabel="Starting…"
      quote={quote}
      pending={Boolean(scan.starting)}
      priceChanged={scan.review.priceChanged}
      error={scan.review.error}
      errorAction={isCreditsRefusalMessage(scan.review.error) ? <GoToBillingLink /> : undefined}
      blockedAction={!aioOnly && quote.data?.canRunAioOnly === true ? (
        <Button type="button" variant="outline" size="sm" onClick={selectAio}>
          Review Google AI Overview only
        </Button>
      ) : undefined}
      onConfirm={(maxUsd) => scan.confirmStart(maxUsd, aioOnly)}
      onClose={scan.cancelReview}
    />
  );
}
