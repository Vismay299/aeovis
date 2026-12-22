"use client";

import { useState } from "react";
import Link from "next/link";
import { AlertTriangle, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CardShell } from "@/components/app/CardShell";
import { ErrorState } from "@/components/app/ErrorState";
import {
  CostReviewDialog,
  CreditsAvailableLine,
  GoToBillingLink,
  creditsPriceSentence,
  quoteCreditsOf,
} from "@/components/app/cost/CostReviewDialog";
import { MonthlyProjection } from "@/components/app/cost/MonthlyProjection";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import { usePortal } from "@/components/portal/PortalShell";
import { isApiError } from "@/shared/query/fetchJson";
import { creditsRefusalView, isCreditsRefusal } from "@/shared/query/errors";
import { formatUsd, type PriceQuote } from "@/shared/pricing";
import {
  formatNextRun,
  localScheduleTimeFrom,
  randomScheduleDate,
  withBrowserTimeZone,
  type ScheduleInterval,
  type ScheduleTime,
} from "@/shared/schedule";
import { useSchedule, useSaveSchedule } from "./hooks/useSchedule";
import { ScheduleField, type ScheduleFieldValue } from "./ScheduleField";
import { ScheduleSummary } from "./ScheduleSummary";
import { ScheduleHistory } from "./ScheduleHistory";

// F30 — skip-reason copy for the three billing refusals a scheduled scan can hit.
const BILLING_SKIP_COPY: Record<string, string> = {
  subscription_required:
    "Your plan is not active. Choose a plan in Settings → Billing to resume scheduled scans.",
  brand_slot_required:
    "This workspace is not covered by your plan. Add a brand to your plan or choose it as an active brand in Settings → Billing.",
  insufficient_credits:
    "There weren't enough credits for this scan. Buy more credits or raise your monthly credits in Settings → Billing.",
};

export function ScheduleSettings() {
  const { brandKey, isOwner, features } = usePortal();
  const scheduleQuery = useSchedule(brandKey);
  const saveSchedule = useSaveSchedule(brandKey);

  const schedule = scheduleQuery.data;
  const status = schedule?.status ?? "off";

  // The default slot shown in the picker is the slot that is saved: without
  // it the picker described a random local time while the PUT sent none and
  // the server chose a different one.
  const [defaultTime] = useState<ScheduleTime>(() =>
    withBrowserTimeZone(localScheduleTimeFrom(randomScheduleDate())),
  );
  // null = untouched: seed from the stored schedule (a paused schedule resumes
  // with its own interval and time) or the default slot.
  const [draft, setFieldValue] = useState<ScheduleFieldValue | null>(null);
  const storedTime: ScheduleTime | undefined = schedule?.scheduleTime
    ? {
        weekday: schedule.scheduleTime.weekday,
        hour: schedule.scheduleTime.hour,
        minute: schedule.scheduleTime.minute,
        timeZone: schedule.scheduleTime.timeZone,
      }
    : undefined;
  const fieldValue: ScheduleFieldValue = draft ?? {
    interval: schedule?.interval ?? "weekly",
    scheduleTime: storedTime ?? defaultTime,
  };
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [priceChangedState, setPriceChangedState] = useState<{
    approvedMaxUsd: number;
    quote: PriceQuote;
  } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [dialogErrorCredits, setDialogErrorCredits] = useState(false);

  const selectedInterval: ScheduleInterval =
    fieldValue.interval === "manual" ? "weekly" : fieldValue.interval;

  // Active interval for quote and saving
  const quoteInterval =
    status === "on" && !editingSchedule
      ? schedule?.interval ?? "weekly"
      : selectedInterval;

  const quote = usePriceQuote({
    brandKey,
    action: "ai_visibility.schedule.save",
    input: { scheduleInterval: quoteInterval },
  });

  const isPanelBlocked = quote.data?.blocked?.code === "panel_not_approved";
  const quoteCredits = quoteCreditsOf(quote.data);
  const creditsBlock = quoteCredits?.blocked ?? null;
  const isCollectionPaused = quote.data?.warnings?.some(
    (w) => w.code === "collection_paused",
  );

  const hasRecentSkip = Boolean(
    schedule?.lastSkip &&
      (!schedule.lastRunAt ||
        new Date(schedule.lastSkip.at).getTime() >
          new Date(schedule.lastRunAt).getTime()),
  );

  async function handleConfirmSave(approvedMaxUsd: number) {
    setDialogError(null);
    setDialogErrorCredits(false);
    try {
      const result = await saveSchedule.mutateAsync({
        brand_key: brandKey,
        enabled: true,
        interval: quoteInterval,
        // Re-approving the price of an unchanged schedule ("Review price")
        // must keep its slot; sending no time would clear it.
        scheduleTime: status === "on" && !editingSchedule ? storedTime : fieldValue.scheduleTime,
        maxUsd: approvedMaxUsd,
      });
      setDialogOpen(false);
      setEditingSchedule(false);
      setPriceChangedState(null);
      const nextRunStr = result.nextRunAt ? formatNextRun(result.nextRunAt) : "";
      toast.success(
        `Scheduled scans are on. Next scan ${nextRunStr}.`,
      );
    } catch (err: unknown) {
      if (isApiError(err) && err.code === "price_changed" && err.details?.quote) {
        setPriceChangedState({
          approvedMaxUsd,
          quote: err.details.quote as PriceQuote,
        });
      } else if (isCreditsRefusal(err)) {
        setDialogError(creditsRefusalView(err).text);
        setDialogErrorCredits(true);
      } else if (err instanceof Error) {
        setDialogError(err.message);
      } else {
        setDialogError("The schedule could not be saved. Please retry.");
      }
    }
  }

  async function handlePause() {
    try {
      await saveSchedule.mutateAsync({
        brand_key: brandKey,
        enabled: false,
      });
      toast.success("Scheduled scans are paused.");
    } catch {
      toast.error("Failed to pause scheduled scans.");
    }
  }

  return (
    <div className="space-y-6">
      <CardShell title="Scheduled scans">
        <p className="mb-4 text-sm text-muted-foreground">
          Scan your approved questions automatically. Each scan asks exactly the questions you approved.
        </p>
        {scheduleQuery.isLoading ? (
          <div className="space-y-3 py-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : scheduleQuery.isError ? (
          <ErrorState
            message="The schedule could not be loaded."
            action={
              <Button
                variant="outline"
                size="sm"
                onClick={() => scheduleQuery.refetch()}
              >
                Retry
              </Button>
            }
          />
        ) : (
          <div className="space-y-4">
            {/* Operator managed alert */}
            {status === "operator" && (
              <Alert>
                <Info className="size-4" />
                <AlertDescription>
                  {`Perceev support manages this workspace's schedule. Next scan ${
                    schedule?.nextRunAt ? formatNextRun(schedule.nextRunAt) : "—"
                  }.`}
                </AlertDescription>
              </Alert>
            )}

            {/* Recent skip alert */}
            {hasRecentSkip && schedule?.lastSkip && (
              <Alert variant="warning">
                <AlertTriangle className="size-4" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {`The scheduled scan on ${formatNextRun(
                      schedule.lastSkip.at,
                    )} did not run. ${
                      BILLING_SKIP_COPY[schedule.lastSkip.reason] ??
                      schedule.lastSkip.message
                    }`}
                  </span>
                  <div className="flex flex-wrap gap-2">
                    {BILLING_SKIP_COPY[schedule.lastSkip.reason] && (
                      <Link
                        href="/portal/settings/billing"
                        className={buttonVariants({ variant: "outline", size: "sm" })}
                      >
                        Go to billing
                      </Link>
                    )}
                    {schedule.lastSkip.reason === "price_changed" && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setPriceChangedState(null);
                          setDialogOpen(true);
                        }}
                      >
                        Review price
                      </Button>
                    )}
                    {schedule.lastSkip.reason === "panel_not_approved" && (
                      <Button
                        variant="outline"
                        size="sm"
                        nativeButton={false}
                        render={<Link href="/portal/measurement" />}
                      >
                        Review questions
                      </Button>
                    )}
                    {(schedule.lastSkip.reason === "daily_cap" ||
                      schedule.lastSkip.reason === "workspace_cap") &&
                      features?.usage_page && (
                        <Button
                          variant="outline"
                          size="sm"
                          nativeButton={false}
                          render={<Link href="/portal/usage" />}
                        >
                          View usage
                        </Button>
                      )}
                  </div>
                </AlertDescription>
              </Alert>
            )}

            {/* No approved panel warning */}
            {isPanelBlocked && status !== "operator" && (
              <Alert variant="warning">
                <AlertTriangle className="size-4" />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                  <span>Approve your questions before scheduling scans.</span>
                  <Button
                    variant="outline"
                    size="sm"
                    nativeButton={false}
                    render={<Link href="/portal/measurement" />}
                  >
                    Review questions
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {/* ON state (when not editing) */}
            {status === "on" && !editingSchedule && (
              <ScheduleSummary
                interval={schedule?.interval ?? "weekly"}
                nextRunAt={schedule?.nextRunAt ?? null}
                isOwner={isOwner}
                onPause={handlePause}
                pausePending={saveSchedule.isPending}
                onChangeSchedule={() => {
                  setFieldValue(null);
                  setEditingSchedule(true);
                }}
              />
            )}

            {/* OFF, PAUSED, or ON in edit mode */}
            {(status === "off" ||
              status === "paused" ||
              (status === "on" && editingSchedule)) && (
                <div className="space-y-4">
                  <ScheduleField
                    value={fieldValue}
                    onChange={setFieldValue}
                    disabled={!isOwner || isPanelBlocked || saveSchedule.isPending}
                  />

                  {/* Price block */}
                  <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
                    {quote.isLoading ? (
                      <Skeleton className="h-4 w-40" />
                    ) : quote.isPlaceholderData ? (
                      // A new interval is being priced: never show the
                      // previous interval's price as this one's (qa20-6).
                      <p
                        className="inline-flex items-center gap-1.5 text-muted-foreground"
                        aria-live="polite"
                      >
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                        Updating price…
                      </p>
                    ) : quote.isError ? (
                      <div className="flex items-center justify-between gap-2 text-destructive">
                        <span>The price could not be calculated.</span>
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => quote.refetch()}
                        >
                          Retry
                        </Button>
                      </div>
                    ) : (
                      <>
                        {isCollectionPaused && (
                          <Alert variant="warning">
                            <AlertDescription>
                              Answer collection is paused for maintenance.
                              Scheduled scans will be skipped until it resumes.
                            </AlertDescription>
                          </Alert>
                        )}
                        {creditsBlock && (
                          <Alert variant="destructive">
                            <AlertDescription className="space-y-2">
                              <p>{creditsBlock.message}</p>
                              {creditsBlock.recovery ? (
                                <p>{creditsBlock.recovery}</p>
                              ) : null}
                              <GoToBillingLink />
                            </AlertDescription>
                          </Alert>
                        )}
                        {quote.data && !isPanelBlocked && !creditsBlock && (
                          quoteCredits ? (
                            <div className="space-y-1">
                              <p className="font-medium">
                                {creditsPriceSentence(quote.data, quoteCredits)}
                              </p>
                              <CreditsAvailableLine credits={quoteCredits} />
                            </div>
                          ) : (
                            <div className="space-y-1">
                              <p>
                                Up to <strong>{formatUsd(quote.data.totalUsd)}</strong>{" "}
                                per scan
                              </p>
                              <MonthlyProjection monthly={quote.data.monthly} />
                              {quote.data.expectedUsd !== null &&
                                quote.data.expectedUsd !== undefined && (
                                  <p className="text-xs text-muted-foreground">
                                    Typically about{" "}
                                    {formatUsd(quote.data.expectedUsd)} per scan,
                                    based on recent answers.
                                  </p>
                                )}
                            </div>
                          )
                        )}
                      </>
                    )}
                  </div>

                  {/* Action buttons or permission hint */}
                  {isOwner ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        disabled={
                          isPanelBlocked ||
                          Boolean(creditsBlock) ||
                          saveSchedule.isPending ||
                          quote.isLoading ||
                          quote.isPlaceholderData ||
                          quote.isError
                        }
                        onClick={() => {
                          setPriceChangedState(null);
                          setDialogError(null);
                          setDialogErrorCredits(false);
                          setDialogOpen(true);
                        }}
                      >
                        {saveSchedule.isPending ? (
                          <>
                            <Loader2 className="mr-1.5 size-4 animate-spin" />
                            Saving…
                          </>
                        ) : status === "on" ? (
                          "Save schedule"
                        ) : status === "paused" ? (
                          "Resume scheduled scans"
                        ) : (
                          "Turn on scheduled scans"
                        )}
                      </Button>
                      {editingSchedule && (
                        <Button
                          type="button"
                          variant="ghost"
                          disabled={saveSchedule.isPending}
                          onClick={() => {
                            setEditingSchedule(false);
                            setFieldValue(null);
                          }}
                        >
                          Cancel
                        </Button>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      Only the workspace owner can schedule scans.
                    </p>
                  )}
                </div>
              )}
          </div>
        )}
      </CardShell>

      {/* History card below */}
      <ScheduleHistory windows={schedule?.windows ?? []} />

      {/* Cost review confirm dialog */}
      <CostReviewDialog
        open={dialogOpen}
        title="Schedule scans"
        confirmLabel="Approve and schedule"
        pendingLabel="Saving…"
        quote={{
          data: quote.data,
          isPending: quote.isPending,
          isFetching: quote.isFetching,
          isError: quote.isError,
          error: quote.error,
          refetch: () => quote.refetch(),
        }}
        pending={saveSchedule.isPending}
        priceChanged={priceChangedState}
        error={dialogError}
        errorAction={dialogErrorCredits ? <GoToBillingLink /> : undefined}
        onConfirm={handleConfirmSave}
        onClose={() => {
          setDialogOpen(false);
          setPriceChangedState(null);
          setDialogError(null);
          setDialogErrorCredits(false);
        }}
        detail={(q) => {
          // The dialog body already states each scheduled scan's credits and
          // the credits available; repeating them here showed both twice
          // (qa20-5).
          if (quoteCreditsOf(q)) return null;
          return (
            <div className="space-y-2 pt-2">
              <MonthlyProjection monthly={q.monthly} />
              <p className="text-xs text-muted-foreground">
                Each scheduled scan can reserve up to the approved amount. If the
                price rises above it, scheduled scans are skipped until you approve
                again.
              </p>
            </div>
          );
        }}
      />
    </div>
  );
}
