"use client";

/** F30 §6.6 Ops — provider float: balances vs committed spend per pool. */

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { relativeTime } from "@/shared/format";
import { formatUsd } from "@/shared/money";
import type { OpsFloat, OpsFloatPool, PoolStatus } from "./types";

const PROVIDER_LABEL: Record<OpsFloatPool["provider"], string> = {
  dataforseo: "DataForSEO",
  openrouter: "OpenRouter",
};

function statusBadge(status: PoolStatus) {
  switch (status) {
    case "ok":
      return <Badge variant="success">OK</Badge>;
    case "low":
      return <Badge variant="warning">Low</Badge>;
    case "short":
      return <Badge variant="destructive">Short</Badge>;
    default:
      return <Badge variant="outline">Unknown</Badge>;
  }
}

function usdOrDash(value: number | null): string {
  return value === null ? "—" : formatUsd(value);
}

export function ProviderFloat({
  float,
  refreshing,
  onRefresh,
}: {
  float: OpsFloat;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  return (
    <Card>
      <CardHeader className="gap-1">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <CardTitle>Provider float</CardTitle>
          <Button variant="outline" size="sm" onClick={onRefresh} pending={refreshing}>
            Refresh balances
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          {`Fits ${float.soloPlansCoverable} more Solo plan${float.soloPlansCoverable === 1 ? "" : "s"}`}
        </p>
      </CardHeader>
      <CardContent>
        <div className="grid gap-4 sm:grid-cols-2">
          {float.pools.map((pool) => (
            <div key={pool.provider} className="space-y-3 rounded-lg border p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-medium">{PROVIDER_LABEL[pool.provider]}</h3>
                {statusBadge(pool.status)}
              </div>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground">Balance</dt>
                  <dd className="mt-0.5 tabular-nums">{usdOrDash(pool.balanceUsd)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Committed</dt>
                  <dd className="mt-0.5 tabular-nums">{formatUsd(pool.committedUsd)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Headroom</dt>
                  <dd className="mt-0.5 tabular-nums">{usdOrDash(pool.headroomUsd)}</dd>
                </div>
              </dl>
              <p className="text-xs text-muted-foreground">
                {pool.fetchedAt
                  ? `Fetched ${relativeTime(pool.fetchedAt)}${pool.ok ? "" : " (last fetch failed)"}`
                  : "Not fetched yet"}
              </p>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
