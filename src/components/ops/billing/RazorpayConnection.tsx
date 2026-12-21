"use client";

/** F30 §6.6 Ops — Razorpay connection summary (booleans and mode only). */

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { relativeTime } from "@/shared/format";
import { formatMinor, type Currency } from "@/shared/billing/plans";
import type { OpsBillingPlan } from "./types";

function planAmount(plan: OpsBillingPlan): string {
  const currency: Currency = plan.currency === "USD" ? "USD" : "INR";
  return formatMinor(plan.unitAmountMinor, currency);
}

export function RazorpayConnection({
  razorpay,
}: {
  razorpay: {
    configured: boolean;
    mode: "test" | "live" | null;
    webhookConfigured: boolean;
    lastWebhookAt: string | null;
    plans: OpsBillingPlan[];
  };
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Razorpay connection</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">Status</dt>
            <dd className="mt-1">
              {razorpay.configured ? (
                <Badge variant="success">Configured</Badge>
              ) : (
                <Badge variant="outline">Not configured</Badge>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Mode</dt>
            <dd className="mt-1">
              {razorpay.mode ? (
                <Badge variant={razorpay.mode === "live" ? "info" : "warning"}>
                  {razorpay.mode === "live" ? "Live" : "Test"}
                </Badge>
              ) : (
                "—"
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Webhook</dt>
            <dd className="mt-1">
              {razorpay.webhookConfigured ? (
                <Badge variant="success">Configured</Badge>
              ) : (
                <Badge variant="outline">Not configured</Badge>
              )}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">Last webhook</dt>
            <dd className="mt-1">
              {razorpay.lastWebhookAt
                ? relativeTime(razorpay.lastWebhookAt)
                : "Never"}
            </dd>
          </div>
        </dl>

        {razorpay.plans.length === 0 ? (
          <p className="text-sm text-muted-foreground">No plans provisioned yet.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Plan key</TableHead>
                <TableHead>Currency</TableHead>
                <TableHead>Unit amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {razorpay.plans.map((plan) => (
                <TableRow key={plan.planKey}>
                  <TableCell className="font-mono text-xs">{plan.planKey}</TableCell>
                  <TableCell>{plan.currency}</TableCell>
                  <TableCell className="tabular-nums">{planAmount(plan)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
