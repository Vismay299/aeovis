"use client";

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
import { formatBillingDate } from "./format";
import type { BillingPayment } from "./types";

type BadgeVariant = "success" | "destructive" | "warning" | "outline" | "secondary";

function statusView(status: string): { label: string; variant: BadgeVariant } {
  switch (status) {
    case "captured":
      return { label: "Paid", variant: "success" };
    case "failed":
      return { label: "Failed", variant: "destructive" };
    case "refunded":
      return { label: "Refunded", variant: "outline" };
    default:
      return { label: status || "—", variant: "secondary" };
  }
}

function descriptionOf(kind: string): string {
  switch (kind) {
    case "subscription_charge":
      return "Subscription charge";
    case "order":
      return "Plan payment";
    default:
      return kind || "Payment";
  }
}

function amountOf(payment: BillingPayment): string {
  return payment.display || "—";
}

/** F30 §6.6 — billing history: date, description, amount, status. */
export function BillingHistoryCard({
  payments,
}: {
  payments: BillingPayment[];
}) {
  return (
    <Card data-slot="billing-history-card">
      <CardHeader>
        <CardTitle>Billing history</CardTitle>
      </CardHeader>
      <CardContent>
        {payments.length === 0 ? (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        ) : (
          <>
            <div className="hidden overflow-x-auto md:block">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Date</TableHead>
                    <TableHead>Description</TableHead>
                    <TableHead>Amount</TableHead>
                    <TableHead>Status</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {payments.map((payment) => {
                    const status = statusView(payment.status);
                    return (
                      <TableRow key={payment.id}>
                        <TableCell className="whitespace-nowrap">
                          {formatBillingDate(payment.createdAt)}
                        </TableCell>
                        <TableCell>{descriptionOf(payment.kind)}</TableCell>
                        <TableCell className="tabular-nums">
                          {amountOf(payment)}
                        </TableCell>
                        <TableCell>
                          <Badge variant={status.variant}>{status.label}</Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>

            <ul className="divide-y divide-border md:hidden">
              {payments.map((payment) => {
                const status = statusView(payment.status);
                return (
                  <li
                    key={payment.id}
                    className="space-y-1 py-2 first:pt-0 last:pb-0"
                  >
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 truncate">
                        {descriptionOf(payment.kind)}
                      </span>
                      <span className="tabular-nums">{amountOf(payment)}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span>{formatBillingDate(payment.createdAt)}</span>
                      <Badge variant={status.variant}>{status.label}</Badge>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </CardContent>
    </Card>
  );
}
