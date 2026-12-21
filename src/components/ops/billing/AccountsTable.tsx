"use client";

/**
 * F30 §6.6 Ops — per-account allocation table with the three row actions:
 * grant/adjust credits (note ≥ 5 chars), comp/exempt, and resync from Razorpay.
 */

import { useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/app/EmptyState";
import { FormDialog } from "@/components/app/FormDialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { relativeTime } from "@/shared/format";
import { formatUsd } from "@/shared/money";
import { formatMinor, type Currency } from "@/shared/billing/plans";
import type { OpsAllocationRow } from "./types";

function currencyOf(row: OpsAllocationRow): Currency {
  return row.currency === "USD" ? "USD" : "INR";
}

function priceLabel(row: OpsAllocationRow): string {
  if (row.priceMinor === null) return "—";
  return formatMinor(row.priceMinor, currencyOf(row));
}

function statusBadge(status: string) {
  switch (status) {
    case "active":
      return <Badge variant="success">Active</Badge>;
    case "trial":
      return <Badge variant="info">Trial</Badge>;
    case "past_due":
      return <Badge variant="warning">Past due</Badge>;
    case "halted":
      return <Badge variant="destructive">Halted</Badge>;
    case "cancelled":
      return <Badge variant="outline">Cancelled</Badge>;
    case "comped":
      return <Badge variant="soft">Comped</Badge>;
    case "exempt":
      return <Badge variant="outline">Exempt</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

async function apiJson<T>(url: string, init: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      typeof body?.error === "string" && body.error
        ? body.error
        : "The request could not be completed.",
    );
  }
  return body as T;
}

function GrantCreditsDialog({
  row,
  onClose,
  onDone,
}: {
  row: OpsAllocationRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const [delta, setDelta] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const parsedDelta = Number(delta);
  const deltaOk =
    delta.trim() !== "" &&
    Number.isInteger(parsedDelta) &&
    parsedDelta !== 0 &&
    Math.abs(parsedDelta) <= 1_000_000;
  const noteOk = note.trim().length >= 5;

  async function submit() {
    setPending(true);
    setError("");
    try {
      await apiJson(
        `/api/ops/billing/accounts/${encodeURIComponent(row.accountId)}/credits`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ delta: parsedDelta, note: note.trim() }),
        },
      );
      toast.success("Credits updated");
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Credits could not be updated.");
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="Grant or adjust credits"
      onClose={onClose}
      pending={pending}
      actions={
        <>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            pending={pending}
            disabled={!deltaOk || !noteOk}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {`${row.ownerEmail ?? row.accountId} · ${row.creditsAvailable} credits available`}
        </p>
        <div className="space-y-1.5">
          <Label htmlFor="ops-billing-delta">Credit change</Label>
          <Input
            id="ops-billing-delta"
            type="number"
            step={1}
            value={delta}
            placeholder="Positive to grant, negative to remove"
            onChange={(event) => setDelta(event.target.value)}
          />
          {delta.trim() !== "" && !deltaOk ? (
            <p className="text-xs text-destructive">
              Enter a non-zero whole number between -1,000,000 and 1,000,000.
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ops-billing-credits-note">Note</Label>
          <Textarea
            id="ops-billing-credits-note"
            rows={3}
            value={note}
            maxLength={500}
            placeholder="Why is this adjustment being made?"
            onChange={(event) => setNote(event.target.value)}
          />
          {note.length > 0 && !noteOk ? (
            <p className="text-xs text-destructive">Add a note of at least 5 characters.</p>
          ) : null}
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </FormDialog>
  );
}

type CompStatus = "comped" | "exempt" | "trial";

function CompDialog({
  row,
  onClose,
  onDone,
}: {
  row: OpsAllocationRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const initialStatus: CompStatus =
    row.status === "comped" || row.status === "exempt" || row.status === "trial"
      ? row.status
      : "comped";
  const [status, setStatus] = useState<CompStatus>(initialStatus);
  const [brands, setBrands] = useState(String(row.brands));
  const [credits, setCredits] = useState(String(row.creditsPerMonth));
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  const brandsParsed = Number(brands);
  const creditsParsed = Number(credits);
  const brandsOk =
    brands.trim() === "" ||
    (Number.isInteger(brandsParsed) && brandsParsed >= 1 && brandsParsed <= 50);
  const creditsOk =
    credits.trim() === "" ||
    (Number.isInteger(creditsParsed) && creditsParsed >= 0 && creditsParsed <= 1_000_000);
  const noteOk = note.trim().length >= 1;

  async function submit() {
    setPending(true);
    setError("");
    try {
      await apiJson(
        `/api/ops/billing/accounts/${encodeURIComponent(row.accountId)}/comp`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            status,
            ...(brands.trim() !== "" ? { brands: brandsParsed } : {}),
            ...(credits.trim() !== "" ? { creditsPerMonth: creditsParsed } : {}),
            note: note.trim(),
          }),
        },
      );
      toast.success("Account updated");
      onDone();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be updated.");
    } finally {
      setPending(false);
    }
  }

  return (
    <FormDialog
      title="Comp or exempt account"
      onClose={onClose}
      pending={pending}
      actions={
        <>
          <Button variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button
            onClick={() => void submit()}
            pending={pending}
            disabled={!brandsOk || !creditsOk || !noteOk}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted-foreground">
          {row.ownerEmail ?? row.accountId}
        </p>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Status</legend>
          {(
            [
              { value: "comped", label: "Comped — entitlements without payment, monthly grants" },
              { value: "exempt", label: "Exempt — not billing-managed (pilots)" },
              { value: "trial", label: "Trial" },
            ] as { value: CompStatus; label: string }[]
          ).map((option) => (
            <label key={option.value} className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name="ops-billing-comp-status"
                value={option.value}
                checked={status === option.value}
                onChange={() => setStatus(option.value)}
                className="mt-0.5 size-4 accent-primary"
              />
              {option.label}
            </label>
          ))}
        </fieldset>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="ops-billing-comp-brands">Brands</Label>
            <Input
              id="ops-billing-comp-brands"
              type="number"
              min={1}
              max={50}
              value={brands}
              onChange={(event) => setBrands(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ops-billing-comp-credits">Credits a month</Label>
            <Input
              id="ops-billing-comp-credits"
              type="number"
              min={0}
              step={1000}
              value={credits}
              onChange={(event) => setCredits(event.target.value)}
            />
          </div>
        </div>
        {!brandsOk ? (
          <p className="text-xs text-destructive">Brands must be a whole number from 1 to 50.</p>
        ) : null}
        {!creditsOk ? (
          <p className="text-xs text-destructive">Credits must be a whole number from 0 to 1,000,000.</p>
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="ops-billing-comp-note">Note</Label>
          <Textarea
            id="ops-billing-comp-note"
            rows={3}
            value={note}
            maxLength={500}
            placeholder="Why is this account being comped or exempted?"
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </FormDialog>
  );
}

export function AccountsTable({
  accounts,
  onChanged,
}: {
  accounts: OpsAllocationRow[];
  onChanged: () => void;
}) {
  const [granting, setGranting] = useState<OpsAllocationRow | null>(null);
  const [comping, setComping] = useState<OpsAllocationRow | null>(null);
  const [resyncingId, setResyncingId] = useState<string | null>(null);

  async function resync(row: OpsAllocationRow) {
    setResyncingId(row.accountId);
    try {
      await apiJson(
        `/api/ops/billing/accounts/${encodeURIComponent(row.accountId)}/resync`,
        { method: "POST" },
      );
      toast.success("Subscription resynced");
      onChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "The account could not be resynced.");
    } finally {
      setResyncingId(null);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Accounts</CardTitle>
      </CardHeader>
      <CardContent>
        {accounts.length === 0 ? (
          <EmptyState variant="plain" size="sm" title="No paying accounts yet" />
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Owner</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Plan</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Period end</TableHead>
                  <TableHead>Credits</TableHead>
                  <TableHead>Budget</TableHead>
                  <TableHead>Spent</TableHead>
                  <TableHead>Remaining</TableHead>
                  <TableHead>Workspaces</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {accounts.map((row) => (
                  <TableRow key={row.accountId}>
                    <TableCell className="font-medium">
                      {row.ownerEmail ?? row.accountId}
                    </TableCell>
                    <TableCell>{statusBadge(row.status)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {`${row.brands} brand${row.brands === 1 ? "" : "s"} · ${row.creditsPerMonth.toLocaleString("en-US")} credits`}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {priceLabel(row)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-muted-foreground">
                      {row.periodEnd ? relativeTime(row.periodEnd) : "—"}
                    </TableCell>
                    <TableCell className="tabular-nums">
                      {row.creditsAvailable.toLocaleString("en-US")}
                    </TableCell>
                    <TableCell className="tabular-nums">{formatUsd(row.budgetUsd)}</TableCell>
                    <TableCell className="tabular-nums">{formatUsd(row.spentUsd)}</TableCell>
                    <TableCell className="tabular-nums">{formatUsd(row.remainingUsd)}</TableCell>
                    <TableCell className="max-w-56 truncate text-muted-foreground">
                      {row.workspaces.length > 0
                        ? row.workspaces
                            .map((w) => `${w.brandKey}${w.slotState === "over_limit" ? " (over limit)" : ""}`)
                            .join(", ")
                        : "—"}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Grant credits to ${row.ownerEmail ?? row.accountId}`}
                          onClick={() => setGranting(row)}
                        >
                          Grant credits
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Comp or exempt ${row.ownerEmail ?? row.accountId}`}
                          onClick={() => setComping(row)}
                        >
                          Comp/Exempt
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Resync ${row.ownerEmail ?? row.accountId}`}
                          pending={resyncingId === row.accountId}
                          onClick={() => void resync(row)}
                        >
                          Resync
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>

      {granting ? (
        <GrantCreditsDialog
          row={granting}
          onClose={() => setGranting(null)}
          onDone={onChanged}
        />
      ) : null}
      {comping ? (
        <CompDialog row={comping} onClose={() => setComping(null)} onDone={onChanged} />
      ) : null}
    </Card>
  );
}
