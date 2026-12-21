"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import {
  EmptyState,
} from "@/components/app/EmptyState";
import { ErrorState } from "@/components/app/ErrorState";
import { NotFound } from "@/components/app/NotFound";
import { usePortal } from "@/components/portal/PortalShell";
import type {
  BillingInterval,
  Currency,
  PlanSelection,
} from "@/shared/billing/plans";
import {
  creditsRefusalView,
  describeError,
  isCreditsRefusal,
  isSpendRefused,
  spendRefusedView,
} from "@/shared/query/errors";
import { BillingDetailsDialog } from "./BillingDetailsDialog";
import { BillingHistoryCard } from "./BillingHistoryCard";
import { BillingSkeleton } from "./BillingSkeleton";
import { BrandSlotsCard } from "./BrandSlotsCard";
import { CancelPlanDialog } from "./CancelPlanDialog";
import { CreditsCard } from "./CreditsCard";
import { PlanCard } from "./PlanCard";
import { PlanChooser } from "./PlanChooser";
import { TopupCard } from "./TopupCard";
import { formatBillingDate, newIdempotencyKey } from "./format";
import {
  useBillingOverview,
  useBillingUsage,
  useCancelPlan,
  useChangePlan,
  useChooseBrands,
  useConfirmCheckout,
  useStartCheckout,
  useTopup,
} from "./hooks/useBilling";
import { openRazorpayCheckout } from "./razorpay";
import {
  trackBillingCheckoutCompleted,
  trackBillingCheckoutStarted,
  trackBillingPageViewed,
  type BillingCheckoutFlowKind,
  type BillingEventCurrency,
} from "./telemetry";
import type {
  BillingDetails,
  CheckoutOptions,
  ManagedBillingOverview,
} from "./types";

type SubscribeChoice = {
  selection: PlanSelection;
  interval: BillingInterval;
  currency: Currency;
};

function eventCurrency(currency: Currency | null | undefined): BillingEventCurrency {
  return currency === "USD" ? "USD" : "INR";
}

function errorMessage(error: unknown, fallback: string): string {
  if (isCreditsRefusal(error)) return creditsRefusalView(error).text;
  if (isSpendRefused(error)) return spendRefusedView(error).text;
  return describeError(error, fallback);
}

function toastFailure(error: unknown, fallback: string): void {
  if (isCreditsRefusal(error)) {
    const view = creditsRefusalView(error);
    toast.error(view.title, { description: view.text });
    return;
  }
  if (isSpendRefused(error)) {
    const view = spendRefusedView(error);
    toast.error(view.title, { description: view.text });
    return;
  }
  toast.error(describeError(error, fallback));
}

export function BillingPage() {
  const { brandKey, features } = usePortal();
  const billingEnabled = features?.billing === true;

  const overviewQuery = useBillingOverview(brandKey, {
    enabled: billingEnabled && Boolean(brandKey),
  });
  const overviewData = overviewQuery.data;
  const managedOverview: ManagedBillingOverview | null =
    overviewData && overviewData.managed ? overviewData : null;

  const usageQuery = useBillingUsage(brandKey, "period", {
    enabled: Boolean(managedOverview),
  });

  const startCheckout = useStartCheckout(brandKey);
  const confirmCheckout = useConfirmCheckout(brandKey);
  const changePlan = useChangePlan(brandKey);
  const cancelPlan = useCancelPlan(brandKey);
  const topup = useTopup(brandKey);
  const chooseBrands = useChooseBrands(brandKey);

  const [details, setDetails] = useState<BillingDetails | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [pendingSubscribe, setPendingSubscribe] =
    useState<SubscribeChoice | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);

  const pageTracked = useRef<string | null>(null);
  useEffect(() => {
    if (!managedOverview) return;
    if (managedOverview.status === "exempt") return;
    const key = `${brandKey}:${managedOverview.status}`;
    if (pageTracked.current === key) return;
    pageTracked.current = key;
    trackBillingPageViewed(managedOverview.status);
  }, [managedOverview, brandKey]);

  async function handleCheckout(
    checkout: CheckoutOptions,
    flowKind: BillingCheckoutFlowKind,
    fallbackCurrency: BillingEventCurrency,
  ): Promise<void> {
    if (checkout.kind === "none") {
      trackBillingCheckoutCompleted(flowKind, fallbackCurrency);
      await overviewQuery.refetch();
      toast.success("Your plan is updated.");
      return;
    }
    const currency = eventCurrency(checkout.currency);
    trackBillingCheckoutStarted(flowKind, currency);
    try {
      await openRazorpayCheckout({
        checkout,
        onPayment: ({ paymentId, signature }) => {
          void (async () => {
            try {
              const confirmed =
                checkout.kind === "subscription"
                  ? await confirmCheckout.mutateAsync({
                      kind: "subscription",
                      subscriptionId: checkout.subscriptionId,
                      paymentId,
                      signature,
                    })
                  : await confirmCheckout.mutateAsync({
                      kind: "order",
                      orderId: checkout.orderId,
                      paymentId,
                      signature,
                    });
              void confirmed;
              trackBillingCheckoutCompleted(flowKind, currency);
              toast.success("Payment received. Your plan is active.");
            } catch (error) {
              toastFailure(
                error,
                "We couldn't confirm your payment. If you were charged, it will be applied automatically.",
              );
            }
          })();
        },
        onDismiss: () => {
          toast("Payment cancelled");
        },
        onFailure: (message) => {
          toast.error(message);
        },
      });
    } catch {
      toast.error("Could not open the payment window. Please try again.");
    }
  }

  async function subscribeWith(
    billingDetails: BillingDetails,
    choice: SubscribeChoice,
  ): Promise<void> {
    const currency: Currency =
      billingDetails.billingCountry === "IN" ? "INR" : choice.currency;
    const result = await startCheckout.mutateAsync({
      brands: choice.selection.brands,
      credits: choice.selection.credits,
      interval: choice.interval,
      currency,
      billingName: billingDetails.billingName || null,
      billingCountry: billingDetails.billingCountry,
      gstin: billingDetails.gstin || null,
      idempotencyKey: newIdempotencyKey(),
    });
    const flowKind: BillingCheckoutFlowKind =
      result.checkout.kind === "subscription" ? "subscription" : "order";
    await handleCheckout(result.checkout, flowKind, eventCurrency(currency));
  }

  async function handleSubscribe(choice: SubscribeChoice): Promise<void> {
    setDetailsError(null);
    if (!details) {
      setPendingSubscribe(choice);
      setDetailsOpen(true);
      return;
    }
    try {
      await subscribeWith(details, choice);
    } catch (error) {
      toastFailure(error, "We couldn't start checkout. Please try again.");
    }
  }

  async function submitDetails(input: BillingDetails): Promise<void> {
    const choice = pendingSubscribe;
    if (!choice) return;
    setDetailsError(null);
    try {
      await subscribeWith(input, choice);
      setDetails(input);
      setDetailsOpen(false);
      setPendingSubscribe(null);
    } catch (error) {
      setDetailsError(
        errorMessage(error, "We couldn't start checkout. Please try again."),
      );
    }
  }

  async function handleUpgrade(selection: PlanSelection): Promise<void> {
    const fallbackCurrency = eventCurrency(managedOverview?.currency);
    try {
      const result = await changePlan.mutateAsync({
        brands: selection.brands,
        credits: selection.credits,
        idempotencyKey: newIdempotencyKey(),
      });
      if (result.checkout) {
        await handleCheckout(
          result.checkout,
          "upgrade",
          result.checkout.kind === "none"
            ? fallbackCurrency
            : eventCurrency(result.checkout.currency),
        );
      } else if (result.scheduled) {
        toast.success(
          `Change scheduled for ${formatBillingDate(result.scheduled.effectiveAt)}.`,
        );
      } else {
        trackBillingCheckoutCompleted("upgrade", fallbackCurrency);
        toast.success("Your plan is updated.");
        await overviewQuery.refetch();
      }
    } catch (error) {
      toastFailure(error, "We couldn't change your plan. Please try again.");
    }
  }

  async function handleDowngrade(selection: PlanSelection): Promise<void> {
    try {
      const result = await changePlan.mutateAsync({
        brands: selection.brands,
        credits: selection.credits,
        idempotencyKey: newIdempotencyKey(),
      });
      if (result.checkout) {
        await handleCheckout(
          result.checkout,
          "upgrade",
          eventCurrency(managedOverview?.currency),
        );
      } else if (result.scheduled) {
        toast.success(
          `Change scheduled for ${formatBillingDate(result.scheduled.effectiveAt)}.`,
        );
      } else {
        toast.success("Your plan change was saved.");
      }
    } catch (error) {
      toastFailure(error, "We couldn't schedule this change. Please try again.");
    }
  }

  async function handleTopup(blocks: number): Promise<void> {
    try {
      const result = await topup.mutateAsync({
        blocks,
        idempotencyKey: newIdempotencyKey(),
      });
      await handleCheckout(
        result.checkout,
        "topup",
        eventCurrency(managedOverview?.currency),
      );
    } catch (error) {
      toastFailure(error, "We couldn't start the top-up. Please try again.");
    }
  }

  async function handleChooseBrands(activeBrandKeys: string[]): Promise<void> {
    try {
      await chooseBrands.mutateAsync({ activeBrandKeys });
      toast.success("Active brands updated.");
    } catch (error) {
      toastFailure(error, "We couldn't update active brands. Please try again.");
    }
  }

  async function confirmCancel(): Promise<void> {
    setCancelError(null);
    try {
      await cancelPlan.mutateAsync();
      setCancelOpen(false);
      toast.success("Your plan will cancel at the end of the billing period.");
    } catch (error) {
      setCancelError(
        errorMessage(error, "We couldn't cancel your plan. Please try again."),
      );
    }
  }

  if (features === null) {
    return <BillingSkeleton />;
  }

  if (!billingEnabled) {
    return <NotFound />;
  }

  if (overviewQuery.isPending) {
    return <BillingSkeleton />;
  }

  if (overviewQuery.isError && !overviewData) {
    return (
      <ErrorState
        variant="card"
        title="Billing could not be loaded"
        message={describeError(
          overviewQuery.error,
          "We couldn't load your billing details.",
        )}
        onRetry={() => void overviewQuery.refetch()}
        isRetrying={overviewQuery.isFetching}
      />
    );
  }

  if (!overviewData || !overviewData.managed) {
    return (
      <EmptyState
        title="Billing is not turned on for this workspace."
        description="This workspace uses standard spend limits instead of a plan."
      />
    );
  }

  const overview = overviewData;
  const canManage = overview.isAccountOwner;
  const busy =
    startCheckout.isPending ||
    changePlan.isPending ||
    cancelPlan.isPending ||
    topup.isPending ||
    chooseBrands.isPending;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <PlanCard
          overview={overview}
          cancelling={cancelPlan.isPending}
          onCancel={() => {
            setCancelError(null);
            setCancelOpen(true);
          }}
        />
        <CreditsCard
          credits={overview.credits}
          usage={usageQuery.data}
          usageLoading={usageQuery.isPending}
          usageError={usageQuery.isError && !usageQuery.data}
        />
      </div>

      {canManage ? (
        <>
          <PlanChooser
            overview={overview}
            billingCountry={details?.billingCountry ?? null}
            busy={busy}
            onSubscribe={(choice) => void handleSubscribe(choice)}
            onUpgrade={(selection) => void handleUpgrade(selection)}
            onDowngrade={(selection) => void handleDowngrade(selection)}
          />
          <div className="grid gap-6 lg:grid-cols-2">
            <TopupCard
              currency={overview.currency ?? "INR"}
              inrUnitPaise={overview.checkout.inrUnitPaise}
              busy={topup.isPending}
              disabled={!overview.checkout.available}
              onTopup={(blocks) => void handleTopup(blocks)}
            />
            <BrandSlotsCard
              workspaces={overview.workspaces}
              planBrands={overview.plan?.brands ?? 1}
              canManage
              saving={chooseBrands.isPending}
              onSave={(keys) => void handleChooseBrands(keys)}
            />
          </div>
        </>
      ) : (
        <BrandSlotsCard
          workspaces={overview.workspaces}
          planBrands={overview.plan?.brands ?? 1}
          canManage={false}
          onSave={() => undefined}
        />
      )}

      {overview.payments ? (
        <BillingHistoryCard payments={overview.payments} />
      ) : null}

      <BillingDetailsDialog
        open={detailsOpen}
        initial={details}
        currency={pendingSubscribe?.currency ?? "INR"}
        pending={startCheckout.isPending}
        error={detailsError}
        onSubmit={(input) => void submitDetails(input)}
        onCancel={() => {
          if (startCheckout.isPending) return;
          setDetailsOpen(false);
          setPendingSubscribe(null);
          setDetailsError(null);
        }}
      />

      <CancelPlanDialog
        open={cancelOpen}
        endDate={overview.period?.end ?? null}
        pending={cancelPlan.isPending}
        error={cancelError}
        onConfirm={() => void confirmCancel()}
        onClose={() => {
          if (cancelPlan.isPending) return;
          setCancelOpen(false);
          setCancelError(null);
        }}
      />
    </div>
  );
}
