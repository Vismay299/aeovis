"use client";

// F30 §6.6 / F30-AC-29 — the credits view that replaces USD on /portal/usage
// when GET /api/customer/billing says the workspace is billing-managed.

import { Badge } from "@/components/ui/badge";
import { formatCredits } from "@/components/app/cost/CostReviewDialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { EmptyState } from "@/components/app/EmptyState";
import { ErrorState } from "@/components/app/ErrorState";
import { useBillingUsage } from "@/components/portal/billing/hooks/useBilling";
import type {
  BillingUsageDebit,
  BillingUsageRange,
} from "@/components/portal/billing/types";
import { formatTimestamp, relativeTime } from "@/shared/format";
import { UsageSection } from "./UsageSection";

function When({ at }: { at: string }) {
  return (
    <Tooltip>
      <TooltipTrigger delay={150} render={<span />}>
        <span className="whitespace-nowrap">{relativeTime(at)}</span>
      </TooltipTrigger>
      <TooltipContent>{formatTimestamp(at)}</TooltipContent>
    </Tooltip>
  );
}

function debitLabel(debit: BillingUsageDebit): string {
  return debit.label || debit.action || debit.kind || "Credit debit";
}

/** A workspace the billing account covers, as the billing overview lists it. */
export type CreditsWorkspace = { brandKey: string; displayName: string };

/**
 * The workspace name to show next to a debit. Plan credits are shared by every
 * workspace on the billing account, so the name only helps when there is more
 * than one. An internal key is never shown: no known name means no label.
 */
export function debitWorkspaceName(
  debit: Pick<BillingUsageDebit, "brandKey">,
  workspaces: readonly CreditsWorkspace[] | null | undefined,
): string | null {
  if (!debit.brandKey || !workspaces || workspaces.length < 2) return null;
  const match = workspaces.find(
    (workspace) => workspace.brandKey === debit.brandKey,
  );
  const name = match?.displayName?.trim();
  if (!name || name === debit.brandKey) return null;
  return name;
}

/** The card label for the range the credits view fetched. */
export function creditsRangeLabel(range: BillingUsageRange): string {
  return range === "period" ? "This period" : "Last 30 days";
}

function CreditsSkeleton() {
  return (
    <div className="space-y-4" data-slot="credits-usage-skeleton" aria-busy="true">
      <Skeleton className="h-64 w-full rounded-xl" />
      <div className="space-y-2">
        {[0, 1, 2, 3].map((row) => (
          <Skeleton key={row} className="h-5 w-full" />
        ))}
      </div>
    </div>
  );
}

export function CreditsUsage({
  brandKey,
  range = "30d",
  workspaces = null,
}: {
  brandKey: string;
  range?: BillingUsageRange;
  workspaces?: readonly CreditsWorkspace[] | null;
}) {
  const query = useBillingUsage(brandKey, range, { enabled: Boolean(brandKey) });
  const rangeLabel = creditsRangeLabel(range);

  if (query.isPending) return <CreditsSkeleton />;
  if (query.isError && !query.data) {
    return (
      <ErrorState
        variant="card"
        message="Credits usage could not be loaded."
        action={
          <Button
            variant="outline"
            size="sm"
            pending={query.isFetching}
            onClick={() => void query.refetch()}
          >
            Retry
          </Button>
        }
      />
    );
  }
  if (!query.data) return null;

  const usage = query.data;
  const groups = usage.groups;
  const largest = groups.reduce((max, group) => Math.max(max, group.credits), 0);
  const showWorkspace = usage.recent.some(
    (debit) => debitWorkspaceName(debit, workspaces) !== null,
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-4">
        <Card className="md:col-span-2">
          <CardContent className="space-y-6">
            <UsageSection title="Credits used" action={rangeLabel}>
              <div className="text-2xl font-semibold tabular-nums">
                {`${formatCredits(usage.totalCredits)}`}
              </div>
              {groups.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {range === "period"
                    ? "No credits used in this period."
                    : "No credits used in the last 30 days."}
                </p>
              ) : (
                <ul className="space-y-3">
                  {groups.map((group) => {
                    const width =
                      largest > 0
                        ? Math.min(100, (group.credits / largest) * 100)
                        : 0;
                    return (
                      <li key={group.group} className="space-y-1.5">
                        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                          <span className="truncate">{group.label}</span>
                          <span className="tabular-nums">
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
            </UsageSection>
          </CardContent>
        </Card>

        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>Recent debits</CardTitle>
          </CardHeader>
          <CardContent>
            {usage.recent.length === 0 ? (
              <EmptyState
                variant="plain"
                size="sm"
                title="No credit debits yet."
              />
            ) : (
              <>
                <div className="hidden md:block">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>When</TableHead>
                        <TableHead>Action</TableHead>
                        {showWorkspace ? <TableHead>Workspace</TableHead> : null}
                        <TableHead>Credits</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {usage.recent.map((debit, index) => (
                        <TableRow key={`${index}-${debit.createdAt}`}>
                          <TableCell>
                            <When at={debit.createdAt} />
                          </TableCell>
                          <TableCell>{debitLabel(debit)}</TableCell>
                          {showWorkspace ? (
                            <TableCell>
                              {debitWorkspaceName(debit, workspaces) ?? ""}
                            </TableCell>
                          ) : null}
                          <TableCell className="tabular-nums">
                            {`-${formatCredits(debit.credits)}`}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>

                <ul className="divide-y divide-border md:hidden">
                  {usage.recent.map((debit, index) => {
                    const workspaceName = debitWorkspaceName(debit, workspaces);
                    return (
                      <li
                        key={`${index}-${debit.createdAt}`}
                        className="space-y-1 py-2 first:pt-0 last:pb-0"
                      >
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 truncate">
                            {debitLabel(debit)}
                          </span>
                          <span className="tabular-nums">
                            {`-${formatCredits(debit.credits)}`}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <When at={debit.createdAt} />
                          {workspaceName ? (
                            <Badge variant="outline">{workspaceName}</Badge>
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
