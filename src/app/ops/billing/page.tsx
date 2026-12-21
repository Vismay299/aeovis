"use client";

/**
 * F30 §6.6 Ops — the operator billing console.
 *
 * Lives outside the customer app like `/ops/costs`: no portal shell, app
 * tokens, light mode only. The `/api/ops/...` perimeter checks the operator
 * token, so a 401 is the only auth state this page has.
 */

import { useCallback, useEffect, useState } from "react";
import { CircleAlert } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/app/PageHeader";
import { ErrorState } from "@/components/app/ErrorState";
import { Alert, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { AccountsTable } from "@/components/ops/billing/AccountsTable";
import { ProviderFloat } from "@/components/ops/billing/ProviderFloat";
import { PurchasesControl } from "@/components/ops/billing/PurchasesControl";
import { RazorpayConnection } from "@/components/ops/billing/RazorpayConnection";
import type { OpsBilling, OpsFloat } from "@/components/ops/billing/types";
import { formatUsd } from "@/shared/money";

const AUTH_COPY = "Operator sign-in required. Set the operator token and reload.";
const LOAD_FAILED = "The billing console could not be loaded.";

class OperatorAuthRequired extends Error {}

async function readJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
  });
  const body = await response.json().catch(() => null);
  if (response.status === 401) throw new OperatorAuthRequired(AUTH_COPY);
  if (!response.ok) {
    throw new Error(
      typeof body?.error === "string" && body.error
        ? body.error
        : `${LOAD_FAILED} (${response.status})`,
    );
  }
  return body as T;
}

function BillingSkeleton() {
  return (
    <div className="space-y-4" aria-busy="true">
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-36 w-full rounded-xl" />
      <Skeleton className="h-56 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  );
}

export default function OpsBillingPage() {
  const [data, setData] = useState<OpsBilling | null>(null);
  const [loading, setLoading] = useState(true);
  const [unauthorized, setUnauthorized] = useState(false);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const body = await readJson<OpsBilling>("/api/ops/billing");
      setData(body);
      setUnauthorized(false);
    } catch (err) {
      if (err instanceof OperatorAuthRequired) {
        setUnauthorized(true);
        setData(null);
      } else {
        setError(err instanceof Error ? err.message : LOAD_FAILED);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const refreshFloat = useCallback(async () => {
    setRefreshing(true);
    try {
      await readJson<{ float: OpsFloat }>("/api/ops/billing/balances/refresh", {
        method: "POST",
      });
      toast.success("Provider balances refreshed");
      await load();
    } catch (err) {
      if (err instanceof OperatorAuthRequired) {
        setUnauthorized(true);
        setData(null);
      } else {
        toast.error(err instanceof Error ? err.message : "Balances could not be refreshed.");
      }
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  return (
    <main className="min-h-screen bg-background text-foreground">
      <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8">
        <PageHeader
          title="Billing"
          description="Razorpay connection, purchase controls, provider float and per-account allocations."
        />

        {unauthorized ? (
          <Alert variant="destructive">
            <CircleAlert aria-hidden />
            <AlertTitle>{AUTH_COPY}</AlertTitle>
          </Alert>
        ) : (
          <>
            {error ? (
              <ErrorState
                variant="card"
                message={error}
                action={
                  <Button variant="outline" size="sm" onClick={() => void load()}>
                    Retry
                  </Button>
                }
              />
            ) : null}

            {loading && !data ? <BillingSkeleton /> : null}

            {data ? (
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Card>
                    <CardHeader>
                      <CardTitle>Totals</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <dl className="grid grid-cols-2 gap-4 text-sm">
                        <div>
                          <dt className="text-muted-foreground">Paying accounts</dt>
                          <dd className="mt-1 text-2xl font-semibold tabular-nums">
                            {data.totals.payingAccounts}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-muted-foreground">MRR</dt>
                          <dd className="mt-1 text-2xl font-semibold tabular-nums">
                            {formatUsd(data.totals.mrrUsd)}
                          </dd>
                        </div>
                      </dl>
                    </CardContent>
                  </Card>
                  <PurchasesControl controls={data.controls} onSaved={() => void load()} />
                </div>

                <RazorpayConnection razorpay={data.razorpay} />
                <ProviderFloat
                  float={data.float}
                  refreshing={refreshing}
                  onRefresh={() => void refreshFloat()}
                />
                <AccountsTable accounts={data.accounts} onChanged={() => void load()} />
              </div>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
