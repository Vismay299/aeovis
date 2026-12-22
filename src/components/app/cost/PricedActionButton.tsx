"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import {
  CostReviewDialog,
  CreditsAvailableLine,
  GoToBillingLink,
  creditsAmountLabel,
  creditsPriceSentence,
  quoteCreditsOf,
} from "@/components/app/cost/CostReviewDialog";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import { stableStringify } from "@/shared/query/keys";
import { formatUsd, type PriceQuote } from "@/shared/pricing";

/** A quote error caused by input that is not ready yet (HTTP 400). */
export function isInputNotReadyError(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 400;
}

/**
 * The button text for a priced action. The price shows only when it prices
 * the current input; a stale or missing quote shows the plain label. The
 * credit figure includes follow-up requests the same click charges
 * (`quote.credits.alsoCharged`, e.g. a lookup's first rows page).
 */
export function pricedButtonText(i: {
  label: string;
  pendingLabel: string;
  pending: boolean;
  quote: PriceQuote | null | undefined;
  fresh: boolean;
}): string {
  if (i.pending) return i.pendingLabel;
  const q = i.quote;
  if (!q || !i.fresh) return i.label;
  const credits = quoteCreditsOf(q);
  if (credits?.blocked || q.blocked) return i.label;
  if (credits) return `${i.label} · ${creditsAmountLabel(credits)}`;
  return `${i.label} · up to ${formatUsd(q.totalUsd)}`;
}

export type PricedActionButtonProps = {
  label: string;
  pendingLabel: string;
  brandKey: string;
  action: string;
  input: unknown;
  enabled?: boolean;
  pending: boolean;
  onRun(maxUsd: number): void;
  dialogThresholdUsd?: number; // default 0.25
  alwaysConfirm?: boolean; // default false; true forces CostReviewDialog (actions with requireApproval)
  dialogTitle: string;
  confirmLabel: string;
  variant?: "default" | "outline";
  className?: string;
  priceChanged?: { approvedMaxUsd: number; quote: PriceQuote } | null;
  error?: string | null;
  detail?: (q: PriceQuote) => React.ReactNode;
  onClose?: () => void;
};

export function PricedActionButton({
  label,
  pendingLabel,
  brandKey,
  action,
  input,
  enabled = true,
  pending,
  onRun,
  dialogThresholdUsd = 0.25,
  alwaysConfirm = false,
  dialogTitle,
  confirmLabel,
  variant = "default",
  className,
  priceChanged = null,
  error = null,
  detail,
  onClose,
}: PricedActionButtonProps): React.JSX.Element {
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [debouncedInput, setDebouncedInput] = React.useState(input);

  const inputKey = stableStringify(input);
  React.useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedInput(input);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [inputKey]);

  const inputReady = Boolean(enabled && brandKey && action);
  // During the debounce the quote still prices the previous input; never run
  // directly on it (the dialog shows the refreshed quote instead).
  const isStale = inputKey !== stableStringify(debouncedInput);
  // Only request a quote for the input the user settled on: a button that
  // turns enabled mid-debounce would otherwise price the previous (often
  // empty) input and get a 400 (qa11-5).
  const quote = usePriceQuote(
    { brandKey, action, input: debouncedInput },
    { enabled: inputReady && !isStale },
  );

  // A disabled query stays "pending" forever; only an enabled one loads.
  const quoteData = inputReady ? quote.data : undefined;
  // A quote that prices this exact input: not mid-debounce and not the
  // previous input's placeholder. Only a fresh quote may become an approval.
  const isFresh = !isStale && !quote.isPlaceholderData;
  // Input the server rejects (an empty or malformed target) is "not ready",
  // not a failed price: the button stays disabled without an error.
  const inputNotReady = quote.isError && isInputNotReadyError(quote.error);
  const isError = inputReady && quote.isError && !inputNotReady;
  const isFirstLoading =
    inputReady && !quoteData && !quote.isError && (quote.isPending || isStale);
  const credits = quoteCreditsOf(quoteData);
  const creditsBlock = credits?.blocked ?? null;
  const isBlocked = Boolean(quoteData?.blocked || creditsBlock);

  const hasBlockingWarnings = Boolean(
    quoteData?.warnings?.some(
      (w) => w.code !== "cache_note" && w.code !== "recent_research",
    ),
  );

  const canDirectRun =
    !alwaysConfirm &&
    isFresh &&
    quoteData != null &&
    quoteData.totalUsd <= dialogThresholdUsd &&
    !hasBlockingWarnings &&
    !isBlocked;

  const handleClick = () => {
    if (pending || isFirstLoading || isBlocked || isError || inputNotReady) return;
    if (quoteData != null && canDirectRun) {
      onRun(quoteData.totalUsd);
    } else {
      setDialogOpen(true);
    }
  };

  const isDialogOpen = dialogOpen || Boolean(priceChanged);

  const buttonText = pricedButtonText({
    label,
    pendingLabel,
    pending,
    quote: quoteData,
    fresh: isFresh,
  });

  const isButtonDisabled =
    !enabled || pending || isFirstLoading || isBlocked || isError || inputNotReady;

  return (
    <div className="inline-flex flex-col gap-1">
      <Button
        type="button"
        variant={variant}
        className={className}
        disabled={isButtonDisabled}
        pending={pending || isFirstLoading}
        onClick={handleClick}
      >
        {buttonText}
      </Button>

      {/* Accessible price announcement */}
      {quoteData != null && isFresh ? (
        <span className="sr-only" aria-live="polite">
          {isBlocked
            ? (creditsBlock?.message ?? quoteData.blocked?.message ?? "")
            : credits
              ? `Price: ${creditsPriceSentence(quoteData, credits)}`
              : `Price: up to ${formatUsd(quoteData.totalUsd)}`}
        </span>
      ) : null}

      {/* Blocked message */}
      {isBlocked && creditsBlock ? (
        <div className="space-y-1 text-destructive text-xs">
          <p>{creditsBlock.message}</p>
          {creditsBlock.recovery ? <p>{creditsBlock.recovery}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <GoToBillingLink />
            {credits ? <CreditsAvailableLine credits={credits} /> : null}
          </div>
        </div>
      ) : isBlocked && quoteData?.blocked ? (
        <p className="text-destructive text-xs">{quoteData.blocked.message}</p>
      ) : null}

      {/* Quote error retry link */}
      {isError ? (
        <p className="text-destructive text-xs">
          Price unavailable.{" "}
          <button
            type="button"
            onClick={() => quote.refetch()}
            className="underline hover:no-underline cursor-pointer"
          >
            Retry
          </button>
        </p>
      ) : null}

      {/* Review Dialog */}
      <CostReviewDialog
        open={isDialogOpen}
        title={dialogTitle}
        confirmLabel={confirmLabel}
        pendingLabel={pendingLabel}
        // Until the quote prices the current input the dialog shows it as
        // loading, so Confirm cannot approve the previous input's price.
        quote={
          isFresh
            ? quote
            : { ...quote, data: undefined, isPending: true, isError: false }
        }
        pending={pending}
        priceChanged={priceChanged}
        error={error}
        detail={detail}
        slideToConfirm
        onConfirm={(maxUsd) => {
          if (!isFresh && !priceChanged) return;
          onRun(maxUsd);
        }}
        onClose={() => {
          setDialogOpen(false);
          onClose?.();
        }}
      />
    </div>
  );
}
