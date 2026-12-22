// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/ai-visibility/TrackingCostReview.tsx:86-239
//   src/client/features/ai-visibility/TrackerSetupReview.tsx:100-110
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import * as React from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import SlideToConfirm from "@/components/kokonutui/slide-to-confirm";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import { formatUsd } from "@/shared/pricing";
import type { PriceQuote } from "@/shared/pricing";
import { formatCredits } from "@/shared/billing/rateCard";
import { BILLING_SETTINGS_HREF } from "@/shared/query/errors";
import { trackEvent } from "@/shared/telemetry/client";

// F30 §6.6 / F30-AC-28 — credit pricing helpers. When `quote.credits` is
// absent (every unmanaged workspace), all callers keep the USD copy verbatim.
export type QuoteCredits = NonNullable<PriceQuote["credits"]>;

export function quoteCreditsOf(
  quote: PriceQuote | null | undefined,
): QuoteCredits | null {
  return quote?.credits ?? null;
}

// An action is "included" only when it owes 0 credits. The server also sets
// `included: true` for a weekly scan whose allowance covers the first 30
// questions per engine but still charges credits for extra questions; those
// quotes keep `required > 0` and must show the extra-question sentence.
export function creditsIncluded(credits: QuoteCredits): boolean {
  return clickCredits(credits) <= 0;
}

export { formatCredits };

// Every billing-managed price names a credit count, including 0 for an action
// the plan covers: "Included" alone does not tell the customer what an action
// costs, and the owner asked that every paid action show its credits.
export function creditsAmountLabel(credits: QuoteCredits): string {
  return formatCredits(clickCredits(credits));
}

/** Credits this action plus every follow-up request the same click charges. */
export function clickCredits(credits: QuoteCredits): number {
  return (
    Math.max(0, credits.required) +
    (credits.alsoCharged ?? []).reduce((sum, item) => sum + Math.max(0, item.credits), 0)
  );
}

/**
 * Inline price for a button label or a note beside it: the credit count when
 * the workspace is billing-managed, otherwise the caller's USD text unchanged.
 */
export function quotePriceText(
  quote: PriceQuote | null | undefined,
  usdText: string,
): string {
  const credits = quoteCreditsOf(quote);
  return credits ? creditsAmountLabel(credits) : usdText;
}

const WEEKLY_INCLUDED_QUESTIONS = 30;

const INCLUDED_REASON_TEXT: Record<
  Exclude<NonNullable<QuoteCredits["includedReason"]>, "weekly_scan">,
  string
> = {
  trial_scan: "Your trial includes this scan.",
  first_setup: "Your first question setup is included in your plan.",
};

// The allowance goes to the first scan that runs in the week, by hand or on
// schedule, so this never promises that every scheduled scan uses 0 credits.
function weeklyAllowanceSentence(credits: QuoteCredits, extra = ""): string {
  const allowance = credits.weeklyAllowance;
  const questions = allowance?.questions ?? WEEKLY_INCLUDED_QUESTIONS;
  const worth =
    allowance && allowance.credits > 0
      ? ` (worth ${formatCredits(allowance.credits)})`
      : "";
  return `Included in your plan: one scan a week, up to ${questions} questions${worth}. ${extra}Extra scans that week use credits.`;
}

export function creditsPriceSentence(
  quote: PriceQuote,
  credits: QuoteCredits | null = quoteCreditsOf(quote),
): string {
  if (!credits) return "";
  const isScan =
    quote.action === "ai_visibility.scan.run" ||
    quote.action === "ai_visibility.schedule.save" ||
    quote.units.some((unit) => unit.key === "answers");
  if (quote.action === "ai_visibility.schedule.save" && credits.scheduledScan) {
    return scheduledScanSentence(quote, credits, credits.scheduledScan);
  }
  if (credits.scheduledRun && creditsIncluded(credits)) {
    return scheduledRunSentence(quote, credits.scheduledRun);
  }
  if (creditsIncluded(credits)) {
    if (quote.action === "ai_visibility.schedule.save") {
      return weeklyAllowanceSentence(credits);
    }
    const subject = isScan ? "This scan" : "This";
    if (credits.includedReason === "weekly_scan") {
      return `${subject} uses 0 credits. ${weeklyAllowanceSentence(credits)}`;
    }
    const reason =
      (credits.includedReason && INCLUDED_REASON_TEXT[credits.includedReason]) ??
      "It's included in your plan.";
    return `${subject} uses 0 credits. ${reason}`;
  }
  if (isScan) {
    const questions =
      quote.units.find((unit) => unit.key === "questions")?.count ?? 0;
    if (credits.included && credits.required > 0) {
      const extraQuestions = Math.max(0, questions - WEEKLY_INCLUDED_QUESTIONS);
      return `Your weekly scan covers ${WEEKLY_INCLUDED_QUESTIONS} questions. The ${extraQuestions} extra questions use ${formatCredits(credits.required)}.`;
    }
    const engines =
      quote.units.find((unit) => unit.key === "engines")?.count ?? 0;
    return `This extra scan of ${questions} questions on ${engines} engines uses ${formatCredits(credits.required)}.`;
  }
  const followUps = (credits.alsoCharged ?? []).filter((item) => item.credits > 0);
  if (followUps.length > 0) {
    const parts = followUps
      .map((item) => `${formatCredits(item.credits)} to load ${item.label}`)
      .join(" and ");
    return `This uses ${formatCredits(clickCredits(credits))} (${formatCredits(Math.max(0, credits.required))}, plus ${parts}).`;
  }
  return `This uses ${formatCredits(credits.required)}.`;
}

// Saving a schedule charges nothing; each scheduled scan is charged when it
// runs. One scan a week takes the plan's allowance (the first 30 questions on
// every engine); any other scan that week pays in full.
function scheduledScanSentence(
  quote: PriceQuote,
  credits: QuoteCredits,
  scan: { full: number; includedWeekly: number },
): string {
  const interval = quote.monthly?.interval ?? "weekly";
  if (interval === "daily") {
    return `Each daily scan uses ${formatCredits(scan.full)}. One scan a week is covered by your plan and uses ${formatCredits(scan.includedWeekly)}.`;
  }
  if (scan.includedWeekly <= 0) return weeklyAllowanceSentence(credits);
  const questions =
    quote.units.find((unit) => unit.key === "questions")?.count ?? 0;
  const extraQuestions = Math.max(0, questions - WEEKLY_INCLUDED_QUESTIONS);
  return weeklyAllowanceSentence(
    credits,
    `The ${extraQuestions} extra ${extraQuestions === 1 ? "question uses" : "questions use"} ${formatCredits(scan.includedWeekly)} each scan. `,
  );
}

const SCHEDULED_RUN_COPY: Record<string, { start: string; run: string }> = {
  "backlinks.snapshots.track": { start: "Starting tracking", run: "snapshot" },
  "rank_tracking.config.save": { start: "Saving tracking", run: "check of these keywords" },
};

// Trackers are free to save but charge each scheduled run: say both, so
// "0 credits" never reads as "tracking is free" (qa13-2).
function scheduledRunSentence(
  quote: PriceQuote,
  run: NonNullable<QuoteCredits["scheduledRun"]>,
): string {
  const copy = SCHEDULED_RUN_COPY[quote.action] ?? { start: "Saving", run: "run" };
  const perMonth = run.credits * run.runsPerMonth;
  return `${copy.start} uses 0 credits. Each ${run.interval} ${copy.run} uses ${formatCredits(run.credits)} (about ${formatCredits(perMonth)} a month).`;
}

export function CreditsAvailableLine({ credits }: { credits: QuoteCredits }) {
  return (
    <p className="text-xs text-muted-foreground">
      {`${formatCredits(credits.available)} available`}
    </p>
  );
}

export function GoToBillingLink({ className }: { className?: string }) {
  return (
    <Link
      href={BILLING_SETTINGS_HREF}
      className={buttonVariants({
        variant: "outline",
        size: "sm",
        className: className ? `text-foreground ${className}` : "text-foreground",
      })}
    >
      Go to billing
    </Link>
  );
}

export type CostReviewDialogProps = {
  open: boolean;
  title: string;
  confirmLabel: string;
  pendingLabel: string;
  quote: {
    data?: PriceQuote;
    isPending?: boolean;
    isFetching?: boolean;
    isError?: boolean;
    error?: unknown;
    refetch?: () => unknown;
  };
  pending: boolean;
  priceChanged: { approvedMaxUsd: number; quote: PriceQuote } | null;
  error: string | null;
  /** Shown with `error`, e.g. the Settings → Billing link for a credits refusal. */
  errorAction?: React.ReactNode;
  blockedAction?: React.ReactNode;
  onConfirm(maxUsd: number): void;
  onClose(): void;
  detail?: (q: PriceQuote) => React.ReactNode;
  /**
   * Spend actions can make the final approval a slide instead of a click. The
   * price review, the blocked/zero-answer guards and the spend-refusal path are
   * unchanged; only the last click becomes a deliberate gesture. Off by
   * default so existing callers and tests keep the button.
   */
  slideToConfirm?: boolean;
};

const ALERT_WARNING_CODES = new Set([
  "collection_paused",
  "daily_capacity_low",
  "workspace_limit_low",
]);

// Notes that describe the provider's dollar charge ("up to this amount", a
// typical USD cost, a reservation). A billing-managed workspace pays the
// credits shown instead, so these notes would contradict the credits line.
const USD_ONLY_WARNING_CODES = new Set([
  "cost_note",
  "schedule_note",
  "typical_cost",
  "cap_note",
]);

/** Quote notes to show; in credits mode, never one about a dollar amount. */
export function visibleQuoteWarnings(
  warnings: PriceQuote["warnings"] | undefined,
  creditsMode: boolean,
): PriceQuote["warnings"] {
  return (warnings ?? []).filter(
    (w) =>
      !creditsMode ||
      !(
        USD_ONLY_WARNING_CODES.has(w.code) ||
        /\bthis amount\b|\$\d|reservation/i.test(w.message)
      ),
  );
}

const CLOSE_FALLBACK_MS = 1000;

export function CostReviewDialog({
  open,
  title,
  confirmLabel,
  pendingLabel,
  quote,
  pending,
  priceChanged,
  error,
  errorAction,
  blockedAction,
  onConfirm,
  onClose,
  detail,
  slideToConfirm = false,
}: CostReviewDialogProps) {
  const currentQuote = priceChanged ? priceChanged.quote : quote.data;
  const isLoading = Boolean(quote.isPending && !currentQuote);
  const isError = Boolean(quote.isError && !currentQuote);
  const isRefreshing = Boolean(currentQuote && quote.isFetching && !pending);
  const credits = quoteCreditsOf(currentQuote);
  const creditsBlock = credits?.blocked ?? null;
  const isBlocked = Boolean(currentQuote?.blocked || creditsBlock);
  const priceChangedCredits = quoteCreditsOf(priceChanged?.quote);

  // Only scan-shaped quotes (ai_visibility.scan, ai_visibility.schedule.save)
  // count answers. Every other priced action (keywords, SERP, domain,
  // backlinks, local, site audit) prices other units, so the zero-answer
  // guard and the answers × engines breakdown apply to scan quotes only;
  // applying them to all quotes disabled Confirm for every non-scan action.
  const answersUnit = currentQuote?.units?.find((u) => u.key === "answers");
  const isScanQuote = Boolean(answersUnit);
  const visibleLines = isScanQuote ? currentQuote?.lines : currentQuote?.lines?.slice(0, 1);
  const answers = answersUnit?.count ?? 0;
  const questions =
    currentQuote?.units?.find((u) => u.key === "questions")?.count ?? 0;
  const engines =
    currentQuote?.units?.find((u) => u.key === "engines")?.count ?? 0;
  const isZeroAnswers = Boolean(currentQuote && isScanQuote && !isBlocked && answers === 0);
  const unitSummary = (currentQuote?.units ?? [])
    .filter((u) => u.count > 0)
    .map((u) => `${u.count.toLocaleString("en-US")} ${u.label}`)
    .join(" · ");

  const confirmDisabled =
    isLoading ||
    isRefreshing ||
    pending ||
    isBlocked ||
    isZeroAnswers ||
    !currentQuote;

  const shownWarnings = visibleQuoteWarnings(currentQuote?.warnings, Boolean(credits));
  const alertWarnings = shownWarnings.filter((w) => ALERT_WARNING_CODES.has(w.code));
  const bulletWarnings = shownWarnings.filter((w) => !ALERT_WARNING_CODES.has(w.code));

  // `price:quote_shown` once per open, the first time a quote is ready.
  const quoteShownForOpen = React.useRef(false);
  React.useEffect(() => {
    if (!open) {
      quoteShownForOpen.current = false;
      return;
    }
    if (!currentQuote || quoteShownForOpen.current) return;
    quoteShownForOpen.current = true;
    trackEvent("price:quote_shown", {
      action: currentQuote.action,
      total_usd: currentQuote.totalUsd,
      blocked_code: currentQuote.blocked?.code ?? null,
    });
  }, [open, currentQuote]);

  // `price:changed` once per distinct changed quote.
  const priceChangedKey = priceChanged
    ? `${priceChanged.quote.action}|${priceChanged.approvedMaxUsd}|${priceChanged.quote.priceVersion}`
    : null;
  const priceChangedEmitted = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!open || !priceChanged || !priceChangedKey) {
      priceChangedEmitted.current = null;
      return;
    }
    if (priceChangedEmitted.current === priceChangedKey) return;
    priceChangedEmitted.current = priceChangedKey;
    trackEvent("price:changed", {
      action: priceChanged.quote.action,
      old_usd: priceChanged.approvedMaxUsd,
      new_usd: priceChanged.quote.totalUsd,
    });
  }, [open, priceChanged, priceChangedKey]);

  // Base UI removes the closed dialog (and its full-screen overlay) only after
  // it sees the exit transition finish, which needs animation frames. A tab
  // that gets no frames (backgrounded, or throttled by the browser) keeps an
  // invisible overlay over the page that swallows every click (QA qa19-3). If
  // the exit has not completed shortly after closing, remount the root closed:
  // a closed root renders nothing, and the next open still animates.
  const [rootKey, setRootKey] = React.useState(0);
  const exitDone = React.useRef(true);
  React.useEffect(() => {
    if (open) {
      exitDone.current = false;
      return;
    }
    if (exitDone.current) return;
    const timer = window.setTimeout(() => {
      if (!exitDone.current) {
        exitDone.current = true;
        setRootKey((key) => key + 1);
      }
    }, CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  }, [open]);

  return (
    <Dialog
      key={rootKey}
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
      onOpenChangeComplete={(next) => {
        if (!next) exitDone.current = true;
      }}
    >
      <DialogContent
        fullScreenOnMobile
        showCloseButton={!pending}
      >
        <DialogHeader>
          <DialogTitle autoFocus tabIndex={-1}>
            {title}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-1">
          {isLoading ? (
            <div aria-busy="true" className="space-y-3 py-2">
              <Skeleton className="h-8 w-32" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ) : isError ? (
            <Alert variant="destructive">
              <AlertDescription className="flex items-center justify-between gap-2">
                <span>The price could not be calculated.</span>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={() => quote.refetch?.()}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : currentQuote ? (
            <>
              {priceChanged && (
                <Alert variant="warning">
                  <AlertTitle>The price changed</AlertTitle>
                  <AlertDescription>
                    {priceChangedCredits
                      ? `${creditsPriceSentence(priceChanged.quote, priceChangedCredits)} Review the new price and run again.`
                      : `${isScanQuote ? "This scan now costs" : "This now costs"} up to ${formatUsd(
                          priceChanged.quote.totalUsd,
                        )}. You approved ${formatUsd(
                          priceChanged.approvedMaxUsd,
                        )}. Review the new price and run again.`}
                  </AlertDescription>
                </Alert>
              )}

              {error && (
                <Alert variant="destructive">
                  <AlertDescription className="space-y-2">
                    <p>{error}</p>
                    {errorAction ?? null}
                  </AlertDescription>
                </Alert>
              )}

              {isBlocked && (
                <Alert variant="destructive">
                  <AlertDescription className="space-y-2">
                    {creditsBlock ? (
                      <>
                        <p>{creditsBlock.message}</p>
                        {creditsBlock.recovery ? (
                          <p>{creditsBlock.recovery}</p>
                        ) : null}
                        <div className="flex flex-wrap gap-2">
                          <GoToBillingLink />
                          {blockedAction}
                        </div>
                      </>
                    ) : (
                      <>
                        <p>{currentQuote.blocked?.message}</p>
                        {blockedAction ?? (currentQuote.blocked?.code === "panel_not_approved" && (
                          <Button
                            variant="outline"
                            size="sm"
                            nativeButton={false}
                            render={<Link href="/portal/measurement" />}
                          >
                            Review questions
                          </Button>
                        ))}
                      </>
                    )}
                  </AlertDescription>
                </Alert>
              )}

              {alertWarnings.map((w) => (
                <Alert key={w.code} variant="warning">
                  <AlertDescription>{w.message}</AlertDescription>
                </Alert>
              ))}

              {isZeroAnswers ? (
                <p className="text-sm text-muted-foreground">
                  This scan has no answers to collect.
                </p>
              ) : (
                !isBlocked && (
                  <div className="space-y-1">
                    <div className="text-xs font-medium text-muted-foreground">
                      {credits ? "Credits" : "Cost"}
                    </div>
                    {credits ? (
                      <>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <p
                            className="min-w-0 text-base font-medium"
                            aria-live="polite"
                            data-slot="quote-credits"
                          >
                            {creditsPriceSentence(currentQuote, credits)}
                          </p>
                          {isRefreshing && (
                            <span
                              className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                              aria-live="polite"
                            >
                              <Loader2 className="size-3.5 animate-spin" />
                              Updating price…
                            </span>
                          )}
                        </div>
                        <CreditsAvailableLine credits={credits} />
                      </>
                    ) : (
                      <>
                    <div className="flex items-center gap-2">
                      <span
                        className="text-2xl font-semibold tabular-nums"
                        aria-live="polite"
                      >
                        {`Up to ${formatUsd(currentQuote.totalUsd)}`}
                      </span>
                      {isRefreshing && (
                        <span
                          className="inline-flex items-center gap-1 text-xs text-muted-foreground"
                          aria-live="polite"
                        >
                          <Loader2 className="size-3.5 animate-spin" />
                          Updating price…
                        </span>
                      )}
                    </div>
                    {isScanQuote ? (
                      <p className="text-xs text-muted-foreground">
                        {`${answers} ${
                          answers === 1 ? "answer" : "answers"
                        } (${questions} ${
                          questions === 1 ? "question" : "questions"
                        } × ${engines} ${
                          engines === 1 ? "engine" : "engines"
                        })`}
                      </p>
                    ) : unitSummary ? (
                      <p className="text-xs text-muted-foreground">{unitSummary}</p>
                    ) : null}
                    {visibleLines?.map((line) => line.label && (
                      <p key={line.label} className="text-xs text-muted-foreground">
                        {line.label}
                      </p>
                    ))}
                    <p className="text-xs text-muted-foreground pt-1">
                      {isScanQuote
                        ? "You are only charged the provider cost of answers collected. Unused reservation is released when the scan finishes."
                        : "This is the most it can cost. You are charged only what the provider bills, up to this amount."}
                    </p>
                      </>
                    )}
                  </div>
                )
              )}

              {bulletWarnings.length > 0 && (
                <ul className="list-disc list-inside space-y-1 text-xs text-muted-foreground">
                  {bulletWarnings.map((w) => (
                    <li key={w.code}>{w.message}</li>
                  ))}
                </ul>
              )}

              {detail?.(currentQuote)}
            </>
          ) : null}
        </div>

        <DialogFooter className="flex flex-col sm:flex-row gap-2 sm:justify-end">
          {slideToConfirm && currentQuote && !isLoading && !isError ? (
            <SlideToConfirm
              className="order-1 w-full sm:order-2 sm:w-72"
              disabled={confirmDisabled}
              label={`${confirmLabel} · ${
                credits ? creditsAmountLabel(credits) : formatUsd(currentQuote.totalUsd)
              }`}
              confirmingLabel={pendingLabel}
              doneLabel="Approved"
              onConfirm={() => {
                if (confirmDisabled) return;
                trackEvent("price:approved", {
                  action: currentQuote.action,
                  approved_usd: currentQuote.totalUsd,
                  source: "dialog",
                });
                onConfirm(currentQuote.totalUsd);
              }}
            />
          ) : (
          <Button
            type="button"
            className="order-1 sm:order-2"
            disabled={confirmDisabled}
            onClick={() => {
              if (currentQuote && !confirmDisabled) {
                trackEvent("price:approved", {
                  action: currentQuote.action,
                  approved_usd: currentQuote.totalUsd,
                  source: "dialog",
                });
                onConfirm(currentQuote.totalUsd);
              }
            }}
          >
            {pending && <Loader2 className="size-4 animate-spin mr-1.5" />}
            {pending ? pendingLabel : confirmLabel}
          </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            className="order-2 sm:order-1"
            disabled={pending}
            onClick={() => {
              if (!pending) onClose();
            }}
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
