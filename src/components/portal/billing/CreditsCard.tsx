"use client";

import Link from "next/link";
import { formatCredits } from "@/components/app/cost/CostReviewDialog";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { formatBillingDate } from "./format";
import type { BillingCredits, BillingUsageResponse } from "./types";

/** F30 §6.6 — balance, reset date and this period's credits by group. */
export function CreditsCard({
  credits,
  usage,
  usageLoading = false,
  usageError = false,
}: {
  credits: BillingCredits;
  usage?: BillingUsageResponse;
  usageLoading?: boolean;
  usageError?: boolean;
}) {
  const groups = usage?.groups ?? [];
  const largest = groups.reduce((max, group) => Math.max(max, group.credits), 0);

  return (
    <Card data-slot="billing-credits-card">
      <CardHeader>
        <CardTitle>Credits</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1">
          <p className="text-3xl font-semibold tabular-nums">
            {`${formatCredits(credits.available)}`}
          </p>
          <p className="text-sm text-muted-foreground">
            {`${credits.planRemaining.toLocaleString("en-US")} from your plan · ${credits.topupRemaining.toLocaleString("en-US")} top-up`}
          </p>
          {credits.nextExpiry ? (
            <p className="text-sm text-muted-foreground">
              {`Plan credits reset on ${formatBillingDate(credits.nextExpiry)}`}
            </p>
          ) : null}
          {credits.held > 0 ? (
            <p className="text-xs text-muted-foreground">
              {`${formatCredits(credits.held)} held for work in progress`}
            </p>
          ) : null}
        </div>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium">Usage this period</h3>
            <Link
              href="/portal/usage"
              className="text-sm text-primary underline-offset-4 hover:underline"
            >
              See usage
            </Link>
          </div>
          {usageLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-3/4" />
              <Skeleton className="h-4 w-1/2" />
            </div>
          ) : usageError ? (
            <p className="text-sm text-muted-foreground">
              Usage is unavailable right now.
            </p>
          ) : groups.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No credits used yet this period.
            </p>
          ) : (
            <ul className="space-y-3">
              {groups.map((group) => {
                const width =
                  largest > 0 ? Math.min(100, (group.credits / largest) * 100) : 0;
                return (
                  <li key={group.group} className="space-y-1.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <span className="truncate">{group.label}</span>
                      <span className="text-sm tabular-nums">
                        {`${formatCredits(group.credits)}`}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-foreground/10">
                      <div
                        className="h-full rounded-full bg-primary"
                        style={{ width: `${width}%` }}
                      />
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
