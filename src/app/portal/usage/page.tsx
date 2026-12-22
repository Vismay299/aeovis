"use client";

import { EmptyState } from "@/components/app/EmptyState";
import { usePortal } from "@/components/portal/PortalShell";
import { useBillingOverview } from "@/components/portal/billing/hooks/useBilling";
import { UsagePage, UsageSkeleton } from "@/components/portal/usage/UsagePage";

const UNAVAILABLE_TITLE = "Usage is not available for this workspace yet.";

// The portal shell's PageFrame already supplies the padding and max width.
function UsageRouteLoading() {
  return (
    <div className="space-y-4" aria-busy="true">
      <UsageSkeleton />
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
