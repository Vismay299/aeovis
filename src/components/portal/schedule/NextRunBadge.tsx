"use client";

import Link from "next/link";
import { CalendarClock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { usePortal } from "@/components/portal/PortalShell";
import { useBillingOverview } from "@/components/portal/billing/hooks/useBilling";
import { formatUsd } from "@/shared/pricing";
import { formatCredits } from "@/components/app/cost/CostReviewDialog";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import { formatNextRun, scheduleLabel } from "@/shared/schedule";
import type { CustomerScheduleView } from "@/server/schedules/schedule.contract";
import { useSchedule } from "./hooks/useSchedule";

// F30 — a skipped scheduled scan whose reason is a billing refusal links the
// owner straight to Settings → Billing instead of the schedule picker.
const BILLING_SKIP_REASONS = new Set([
  "subscription_required",
  "brand_slot_required",
  "insufficient_credits",
]);

export type NextRunBadgeProps = {
  schedule?: CustomerScheduleView | null;
  isOwner?: boolean;
  enabled?: boolean;
  isLoading?: boolean;
};

export function NextRunBadge(props?: NextRunBadgeProps) {
  let portalBrandKey = "";
  let portalIsOwner = false;
  let portalFeatureEnabled = false;
  let portalBillingEnabled = false;

  try {
    const portal = usePortal();
    portalBrandKey = portal.brandKey ?? "";
    portalIsOwner = Boolean(portal.isOwner);
    portalFeatureEnabled = Boolean(portal.features?.customer_scheduling);
    portalBillingEnabled = Boolean(portal.features?.billing);
  } catch {
    // Rendered outside PortalShell in isolated tests
  }

  const isFeatureEnabled = props?.enabled ?? portalFeatureEnabled;
  const isOwner = props?.isOwner ?? portalIsOwner;

  // No request when the badge will not render (flag off, or a schedule passed in).
  const query = useSchedule(props?.schedule !== undefined || !isFeatureEnabled ? "" : portalBrandKey);
  const isLoading = props?.isLoading ?? (props?.schedule === undefined && query.isLoading);
  const schedule = props?.schedule !== undefined ? props.schedule : query.data;
  const billingQuery = useBillingOverview(portalBrandKey, {
    enabled:
      Boolean(portalBrandKey) &&
      portalBillingEnabled &&
      schedule?.status === "on",
  });
  const billingManaged = billingQuery.data?.managed === true;
  // Same quote the schedule panel reads (shared cache), for the credits each
  // scheduled scan uses.
  const creditsQuote = usePriceQuote(
    {
      brandKey: portalBrandKey,
      action: "ai_visibility.schedule.save",
      input: { scheduleInterval: schedule?.interval ?? "weekly" },
    },
    { enabled: billingManaged && schedule?.status === "on" },
  );
  const scheduledScan = creditsQuote.data?.credits?.scheduledScan ?? null;

  // Rendered only when customer_scheduling is true
  if (!isFeatureEnabled) return null;

  // loading -> nothing
  if (isLoading || !schedule) return null;

  const status = schedule.status;

  if (status === "on") {
    const hasRecentSkip = Boolean(
      schedule.lastSkip &&
        (!schedule.lastRunAt ||
          new Date(schedule.lastSkip.at).getTime() >
            new Date(schedule.lastRunAt).getTime()),
    );

    const nextRunFormatted = schedule.nextRunAt
      ? formatNextRun(schedule.nextRunAt)
      : "—";

    if (hasRecentSkip) {
      const href = BILLING_SKIP_REASONS.has(schedule.lastSkip?.reason ?? "")
        ? "/portal/settings/billing"
        : "/portal/settings/schedule";
      return (
        <Link
          href={href}
          className="inline-flex no-underline"
        >
          <Badge variant="warning" className="cursor-pointer gap-1.5">
            <CalendarClock className="size-3.5" />
            {`Next scan ${nextRunFormatted} · last one skipped`}
          </Badge>
        </Link>
      );
    }

    const intervalText = scheduleLabel(schedule.interval ?? "weekly");
    const maxUsdText = formatUsd(schedule.approvedMaxUsd ?? 0);
    // Daily schedules pay the full scan on most days; one scan a week takes
    // the plan's allowance.
    const creditsPerScan = scheduledScan
      ? schedule.interval === "daily"
        ? scheduledScan.full
        : scheduledScan.includedWeekly
      : null;
    const tooltipText = billingManaged
      ? creditsPerScan !== null
        ? creditsPerScan > 0
          ? `${intervalText} · ${formatCredits(creditsPerScan)} per scan`
          : `${intervalText} · one scan a week included in your plan`
        : `${intervalText} · billed in credits`
      : `${intervalText} · up to ${maxUsdText} per scan`;

    return (
      <Tooltip>
        <TooltipTrigger delay={150} render={<span />}>
          <Badge variant="secondary" className="gap-1.5">
            <CalendarClock className="size-3.5" />
            {`Next scan ${nextRunFormatted}`}
          </Badge>
        </TooltipTrigger>
        <TooltipContent>{tooltipText}</TooltipContent>
      </Tooltip>
    );
  }

  if (status === "operator") {
    const nextRunFormatted = schedule.nextRunAt
      ? formatNextRun(schedule.nextRunAt)
      : "—";
    return (
      <Badge variant="secondary" className="gap-1.5">
        <CalendarClock className="size-3.5" />
        {`Next scan ${nextRunFormatted}`}
      </Badge>
    );
  }

  // off or paused
  if (status === "off" || status === "paused") {
    if (isOwner) {
      return (
        <Link
          href="/portal/settings/schedule"
          className="text-xs text-muted-foreground underline-offset-4 hover:underline"
        >
          Scheduled scans off
        </Link>
      );
    }
    return (
      <span className="text-xs text-muted-foreground">
        Scheduled scans off
      </span>
    );
  }

  return null;
}
