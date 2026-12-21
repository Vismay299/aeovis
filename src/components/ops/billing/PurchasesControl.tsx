"use client";

/**
 * F30 §6.6 Ops — purchases paused toggle. Any operator change clears the
 * automatic-pause marker server-side so the float monitor cannot undo a
 * manual pause.
 */

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { OpsControls } from "./types";

export function PurchasesControl({
  controls,
  onSaved,
}: {
  controls: OpsControls;
  onSaved: () => void;
}) {
  const [paused, setPaused] = useState(controls.purchasesPaused);
  const [reason, setReason] = useState(controls.pausedReason ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setPaused(controls.purchasesPaused);
    setReason(controls.pausedReason ?? "");
  }, [controls.purchasesPaused, controls.pausedReason]);

  async function save() {
    setPending(true);
    setError("");
    try {
      const trimmed = reason.trim();
      const response = await fetch("/api/ops/billing/controls", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          purchasesPaused: paused,
          ...(trimmed ? { reason: trimmed } : {}),
        }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(body?.error || "The purchase control could not be saved.");
      }
      toast.success("Purchase control saved");
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The purchase control could not be saved.");
    } finally {
      setPending(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Purchases</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <Label htmlFor="ops-billing-paused">Pause new purchases</Label>
            <p className="text-xs text-muted-foreground">
              Checkout, upgrades and top-ups refuse with <code>purchases_paused</code> while paused.
            </p>
          </div>
          <Switch
            id="ops-billing-paused"
            checked={paused}
            onCheckedChange={setPaused}
            aria-label="Pause new purchases"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">State:</span>
          {controls.purchasesPaused ? (
            <Badge variant="destructive">Paused</Badge>
          ) : (
            <Badge variant="success">Accepting purchases</Badge>
          )}
          {controls.autoPaused ? (
            <Badge variant="warning">Auto-paused by float monitor</Badge>
          ) : null}
        </div>

        {controls.pausedReason ? (
          <p className="text-sm text-muted-foreground">{controls.pausedReason}</p>
        ) : null}

        <div className="space-y-1.5">
          <Label htmlFor="ops-billing-reason">Reason</Label>
          <Input
            id="ops-billing-reason"
            value={reason}
            maxLength={300}
            placeholder="Why are purchases paused?"
            onChange={(event) => setReason(event.target.value)}
          />
        </div>

        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <Button onClick={() => void save()} pending={pending}>
          Save
        </Button>
      </CardContent>
    </Card>
  );
}
