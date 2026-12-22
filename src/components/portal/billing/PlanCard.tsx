"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { formatCredits } from "@/components/app/cost/CostReviewDialog";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBillingDate, pluralBrands } from "./format";
import type { AccountStatus, ManagedBillingOverview } from "./types";

type BadgeVariant =
  | "soft"
  | "warning"
  | "destructive"
  | "secondary"
  | "info"
  | "outline"
  | "success";

const STATUS_BADGE: Record<
  Exclude<AccountStatus, "exempt">,
  { label: string; variant: BadgeVariant }
> = {
  trial: { label: "Trial", variant: "secondary" },
  active: { label: "Active", variant: "soft" },
  past_due: { label: "Past due", variant: "warning" },
  halted: { label: "Paused", variant: "destructive" },
  cancelled: { label: "Cancelled", variant: "outline" },
  comped: { label: "Complimentary", variant: "info" },
};

/**
 * The price shown after the plan's brands and credits. A complimentary plan is
 * never charged, so it never shows the trial wording or a stored price.
 */
export function planPriceText(overview: Pick<ManagedBillingOverview, "status" | "plan">): string {
  if (overview.status === "comped") return "No charge";
  return overview.plan?.display ?? "";
}

function ExternalAction({ href, children }: { href: string; children: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={buttonVariants({ variant: "outline", size: "sm" })}
    >
      {children}
    </a>
  );
}

export function PlanCard({
  overview,
  onCancel,
  cancelling = false,
}: {
  overview: ManagedBillingOverview;
  onCancel(): void;
  cancelling?: boolean;
}) {
  const {
    status,
    plan,
    period,
    pending,
    cancelAtPeriodEnd,
    trial,
    reauthorizeUrl,
    isAccountOwner,
    accountOwnerEmail,
  } = overview;
  const badge = status === "exempt" ? null : STATUS_BADGE[status];
  const hasActivePlan =
    status === "active" ||
    status === "past_due" ||
    status === "halted" ||
    status === "comped";
  const showPlan = hasActivePlan && Boolean(plan);
  // A complimentary plan is granted by Perceev and has no payment to stop, so
  // it is never offered "Cancel plan" (the server refuses it as well).
  const canCancel =
    isAccountOwner &&
    hasActivePlan &&
    status !== "comped" &&
    !cancelAtPeriodEnd;
  const reauthHref = pending?.reauthorizeUrl ?? reauthorizeUrl;

  return (
    <Card data-slot="billing-plan-card">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>
          {status === "trial" ? "Free trial" : "Your plan"}
        </CardTitle>
        {badge ? <Badge variant={badge.variant}>{badge.label}</Badge> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {status === "halted" ? (
          <Alert variant="destructive">
            <AlertDescription className="space-y-2">
              <p>Your plan is paused because payments failed.</p>
              {reauthHref ? (
                <ExternalAction href={reauthHref}>Update payment</ExternalAction>
              ) : null}
            </AlertDescription>
          </Alert>
        ) : null}

        {status === "past_due" ? (
          <Alert variant="warning">
            <AlertDescription>
              {"We couldn't take your last payment. We'll retry automatically."}
            </AlertDescription>
          </Alert>
        ) : null}

        {status === "trial" ? (
          <p className="text-sm">
            {`Your free scan: ${trial?.scanAvailable ? "available" : "used"}`}
          </p>
        ) : null}

        {status === "cancelled" ? (
          <p className="text-sm text-muted-foreground">Your plan is cancelled.</p>
        ) : null}

        {showPlan && plan ? (
          <div className="space-y-1">
            <p className="text-base font-medium">
              {[
                pluralBrands(plan.brands),
                `${formatCredits(plan.credits)} a month`,
                planPriceText(overview),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {status === "comped" && plan.credits > 0 ? (
              <p className="text-sm text-muted-foreground">
                Your plan credits refresh every month.
              </p>
            ) : null}
            {period?.end ? (
              <p className="text-sm text-muted-foreground">
                {cancelAtPeriodEnd
                  ? `Ends ${formatBillingDate(period.end)}`
                  : `Renews ${formatBillingDate(period.end)}`}
              </p>
            ) : null}
          </div>
        ) : null}

        {pending ? (
          <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
            <p>
              {`From ${formatBillingDate(pending.effectiveAt)}: ${pluralBrands(
                pending.brands,
              )} · ${formatCredits(pending.credits)}`}
            </p>
            {pending.needsReauthorization && reauthHref ? (
              <ExternalAction href={reauthHref}>
                Approve your new amount
              </ExternalAction>
            ) : null}
          </div>
        ) : null}

        {!isAccountOwner && accountOwnerEmail ? (
          <p className="text-sm text-muted-foreground">
            {`Billing is managed by ${accountOwnerEmail}.`}
          </p>
        ) : null}

        {canCancel ? (
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={cancelling}
              onClick={onCancel}
            >
              Cancel plan
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
