"use client";

import { useEffect, useRef } from "react";
import { Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PageHeader } from "@/components/app/PageHeader";
import { ErrorState } from "@/components/app/ErrorState";
import { useWorkspace } from "@/components/app/workspace/WorkspaceContext";
import { useUrlSearchState } from "@/components/app/hooks/useUrlSearchState";
import { useBillingOverview } from "@/components/portal/billing/hooks/useBilling";
import { formatUsd } from "@/shared/money";
import type { WorkspaceUsage } from "@/shared/costs";
import { trackEvent } from "@/shared/telemetry/client";
import {
  useUsage,
  viewerTimeZone,
  type UsageRange,
} from "./hooks/useUsage";
import LiquidGauge from "@/components/kokonutui/liquid-gauge";
import { CreditsUsage } from "./CreditsUsage";
import { UsageLimits } from "./UsageLimits";
import { UsageChart } from "./UsageChart";
import { UsageByFeature } from "./UsageByFeature";
import { UsageRecent } from "./UsageRecent";
import { UsageSection } from "./UsageSection";

const RANGE_LABELS: Record<UsageRange, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
};

const RANGE_OPTIONS: { value: UsageRange; label: string }[] = [
  { value: "7d", label: RANGE_LABELS["7d"] },
  { value: "30d", label: RANGE_LABELS["30d"] },
  { value: "90d", label: RANGE_LABELS["90d"] },
];

type UsageSearchState = { range: UsageRange };

const DEFAULT_USAGE_SEARCH: UsageSearchState = { range: "30d" };

/** `?range=` is one of the three ranges; anything else falls back to 30 days. */
const usageSearchSchema = {
  safeParse(value: unknown) {
    const candidate =
      typeof value === "object" && value !== null
        ? (value as Record<string, unknown>).range
        : undefined;
    const range: UsageRange =
      candidate === "7d" || candidate === "30d" || candidate === "90d"
        ? candidate
        : "30d";
    return { success: true as const, data: { range } };
  },
};

/** The range the credits view fetches; the subtitle says "the last 30 days" to match. */
const CREDITS_RANGE = "30d" as const;

/** Two limit cards, the chart, four feature rows, then five table rows. */
export function UsageSkeleton() {
  return (
    <div className="space-y-4" data-slot="usage-skeleton">
      <div className="grid gap-4 md:grid-cols-2">
        <Skeleton className="h-28 w-full rounded-xl" />
        <Skeleton className="h-28 w-full rounded-xl" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-40 w-full rounded-xl" />
        <div className="space-y-2">
          {[0, 1, 2, 3].map((row) => (
            <Skeleton key={row} className="h-4 w-full" />
          ))}
        </div>
      </div>
      <div className="space-y-2">
        {[0, 1, 2, 3, 4].map((row) => (
          <Skeleton key={row} className="h-5 w-full" />
        ))}
      </div>
    </div>
  );
}

function UsageContent({
  usage,
  range,
}: {
  usage: WorkspaceUsage;
  range: UsageRange;
}) {
  const partial = usage.totals.unknownUsd > 0;

  // The gauge is read-only and only exists when a monthly cap is stored. A
  // missing cap is not a zero budget, so nothing is drawn at all.
  const monthlyCap = usage.position.monthlyCapUsd;
  const monthSpend = usage.position.monthUsd;
  const hasBudget =
    typeof monthlyCap === "number" &&
    Number.isFinite(monthlyCap) &&
    monthlyCap > 0 &&
    typeof monthSpend === "number" &&
    Number.isFinite(monthSpend);
  const budgetUsedPct = hasBudget
    ? Math.min(100, Math.max(0, (monthSpend / monthlyCap) * 100))
    : 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2">
        <UsageLimits position={usage.position} timeZone={usage.timeZone} />
        {hasBudget ? (
          <Card className="md:col-span-2">
            <CardContent className="flex flex-wrap items-center justify-between gap-6 py-6">
              <div className="min-w-0 space-y-1">
                <div className="text-sm font-medium">Monthly budget</div>
                <p className="text-2xl font-semibold tabular-nums">
                  {formatUsd(monthSpend)}
                  <span className="text-sm font-normal text-muted-foreground">
                    {` of ${formatUsd(monthlyCap)}`}
                  </span>
                </p>
                <p className="text-xs text-muted-foreground">
                  Resets at the start of the month. Spend is the provider cost already accounted for.
                </p>
              </div>
              <LiquidGauge
                readOnly
                label="Monthly budget"
                value={budgetUsedPct}
                total={monthlyCap}
                unit="$"
                warnAt={85}
              />
            </CardContent>
          </Card>
        ) : null}
        <p className="text-xs text-muted-foreground md:col-span-2">
          Limits reset at 00:00 UTC.
        </p>

        <Card className="md:col-span-2">
          <CardContent className="space-y-6">
            <UsageSection
              title="Spend"
              action={RANGE_LABELS[range]}
            >
              <div className="text-2xl font-semibold tabular-nums">
                {formatUsd(usage.totals.accountedUsd)}
              </div>
              {partial ? (
                <Alert variant="warning">
                  <Info aria-hidden />
                  <AlertTitle>Some costs are estimates</AlertTitle>
                  <AlertDescription>
                    {`${usage.totals.unknownCalls} calls did not report a cost, so they are counted at the amount reserved before they ran. Reported costs replace them when available.`}
                  </AlertDescription>
                </Alert>
              ) : null}
              <UsageChart days={usage.days} range={range} />
            </UsageSection>

            <UsageSection title="Spend by feature">
              <UsageByFeature features={usage.features} />
            </UsageSection>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            <UsageRecent recent={usage.recent} />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function UsagePage({ brandKey }: { brandKey: string }) {
  const [search, setSearch] = useUrlSearchState<UsageSearchState>(
    usageSearchSchema,
    DEFAULT_USAGE_SEARCH,
  );
  const range = search.range;
  const timeZone = viewerTimeZone();
  const workspace = useWorkspace();
  const billingEnabled = workspace?.features?.billing === true;
  const billingQuery = useBillingOverview(brandKey, {
    enabled: billingEnabled && Boolean(brandKey),
  });
  const managedOverview =
    billingEnabled && billingQuery.data?.managed === true
      ? billingQuery.data
      : null;
  const creditsManaged = managedOverview !== null;
  const billingPending = billingEnabled && billingQuery.isPending;
  const usageQuery = useUsage(brandKey, range, timeZone);

  const lastRangeRef = useRef<UsageRange | null>(null);
  useEffect(() => {
    const previous = lastRangeRef.current;
    if (previous === range) return;
    lastRangeRef.current = range;
    if (previous === null) {
      trackEvent("usage:page_viewed", { range });
      return;
    }
    trackEvent("usage:range_changed", { from: previous, to: range });
  }, [range]);

  const errorView = (
    <ErrorState
      variant="card"
      message="Usage could not be loaded."
      action={
        <Button
          variant="outline"
          size="sm"
          pending={usageQuery.isFetching}
          onClick={() => void usageQuery.refetch()}
        >
          Retry
        </Button>
      }
    />
  );

  let body;
  if (billingPending) {
    body = <UsageSkeleton />;
  } else if (creditsManaged) {
    body = (
      <CreditsUsage
        brandKey={brandKey}
        range={CREDITS_RANGE}
        workspaces={managedOverview?.workspaces ?? null}
      />
    );
  } else if (usageQuery.isPending) {
    body = <UsageSkeleton />;
  } else if (usageQuery.isError && !usageQuery.data) {
    body = errorView;
  } else if (usageQuery.data) {
    body = (
      <>
        {usageQuery.isError ? errorView : null}
        <UsageContent usage={usageQuery.data} range={range} />
      </>
    );
  } else {
    body = null;
  }

  return (
    // The portal shell already wraps every page in PageFrame (padding and
    // max width), so this page adds no frame of its own.
    <div className="min-w-0 space-y-4">
      <PageHeader
        title="Usage"
        description={
          creditsManaged
            ? "How your plan credits were used in the last 30 days."
            : "What this workspace has spent on paid data and AI calls, and how that compares with its limits."
        }
        actions={
          creditsManaged || billingPending ? undefined : (
            <Select
              items={RANGE_OPTIONS}
              value={range}
              onValueChange={(value) => {
                if (value === "7d" || value === "30d" || value === "90d") {
                  setSearch({ range: value });
                }
              }}
            >
              <SelectTrigger aria-label="Date range" className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RANGE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )
        }
      />
      {body}
    </div>
  );
}
