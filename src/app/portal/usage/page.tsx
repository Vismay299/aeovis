"use client";

import { EmptyState } from "@/components/app/EmptyState";
import { usePortal } from "@/components/portal/PortalShell";
import { useBillingOverview } from "@/components/portal/billing/hooks/useBilling";
import { UsagePage, UsageSkeleton } from "@/components/portal/usage/UsagePage";

const UNAVAILABLE_TITLE = "Usage is not available for this workspace yet.";

function UsageRouteLoading() {
  return (
    <div className="overflow-x-hidden px-4 py-4 pb-24 md:px-6 md:py-6 md:pb-8">
      <div className="mx-auto max-w-7xl space-y-4" aria-busy="true">
        <UsageSkeleton />
      </div>
    </div>
  );
}

export default function UsageRoutePage() {
  const { brandKey, features } = usePortal();
  const usageDisabled = features?.usage_page === false;
  const billingEnabled = features?.billing === true;
  const confirmManaged = usageDisabled && billingEnabled;
  const billingQuery = useBillingOverview(brandKey || "", {
    enabled: confirmManaged && Boolean(brandKey),
  });

  if (usageDisabled) {
    if (!billingEnabled) {
      return <EmptyState title={UNAVAILABLE_TITLE} />;
    }
    if (billingQuery.isPending || (!billingQuery.data && !billingQuery.isError)) {
      return <UsageRouteLoading />;
    }
    if (billingQuery.data?.managed !== true) {
      return <EmptyState title={UNAVAILABLE_TITLE} />;
    }
  }

  return <UsagePage brandKey={brandKey || ""} />;
}
