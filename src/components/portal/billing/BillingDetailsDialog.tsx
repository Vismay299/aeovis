"use client";

import { useEffect, useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Currency } from "@/shared/billing/plans";
import type { BillingDetails } from "./types";

const COUNTRIES: ReadonlyArray<{ code: string; label: string }> = [
  { code: "IN", label: "India" },
  { code: "US", label: "United States" },
  { code: "GB", label: "United Kingdom" },
  { code: "AE", label: "United Arab Emirates" },
  { code: "AU", label: "Australia" },
  { code: "BR", label: "Brazil" },
  { code: "CA", label: "Canada" },
  { code: "CH", label: "Switzerland" },
  { code: "DE", label: "Germany" },
  { code: "ES", label: "Spain" },
  { code: "FR", label: "France" },
  { code: "ID", label: "Indonesia" },
  { code: "IE", label: "Ireland" },
  { code: "IT", label: "Italy" },
  { code: "JP", label: "Japan" },
  { code: "MY", label: "Malaysia" },
  { code: "NL", label: "Netherlands" },
  { code: "NZ", label: "New Zealand" },
  { code: "PH", label: "Philippines" },
  { code: "SA", label: "Saudi Arabia" },
  { code: "SG", label: "Singapore" },
  { code: "ZA", label: "South Africa" },
];

// value → label map so the Select trigger shows "India", not "IN".
const COUNTRY_ITEMS: ReadonlyArray<{ value: string; label: string }> =
  COUNTRIES.map((option) => ({ value: option.code, label: option.label }));

const GSTIN_PATTERN = /^[0-9A-Z]{15}$/;

export function BillingDetailsDialog({
  open,
  initial = null,
  currency,
  pending = false,
  error = null,
  onSubmit,
  onCancel,
}: {
  open: boolean;
  initial?: BillingDetails | null;
  currency: Currency;
  pending?: boolean;
  error?: string | null;
  onSubmit(details: BillingDetails): void;
  onCancel(): void;
}) {
  const [name, setName] = useState("");
  const [country, setCountry] = useState("IN");
  const [gstin, setGstin] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(initial?.billingName ?? "");
    setCountry(initial?.billingCountry ?? (currency === "USD" ? "US" : "IN"));
    setGstin(initial?.gstin ?? "");
    setValidationError(null);
  }, [open, initial, currency]);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedName = name.trim();
    const trimmedGstin = gstin.trim().toUpperCase();
    if (!trimmedName) {
      setValidationError("Enter the name on your bill.");
      return;
    }
    if (!country) {
      setValidationError("Select your billing country.");
      return;
    }
    if (trimmedGstin && !GSTIN_PATTERN.test(trimmedGstin)) {
      setValidationError("Enter a valid 15-character GSTIN or leave it blank.");
      return;
    }
    setValidationError(null);
    onSubmit({
      billingName: trimmedName,
      billingCountry: country,
      gstin: trimmedGstin || null,
    });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onCancel();
      }}
    >
      <DialogContent fullScreenOnMobile showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Billing details</DialogTitle>
          <DialogDescription>
            These details go on your invoice. We collect them once, before your first payment.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-4" onSubmit={handleSubmit} noValidate>
          <div className="space-y-2">
            <Label htmlFor="billing-name">Name on bill</Label>
            <Input
              id="billing-name"
              name="billingName"
              autoComplete="name"
              value={name}
              disabled={pending}
              onChange={(event) => setName(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="billing-country">Country</Label>
            <Select
              items={COUNTRY_ITEMS}
              name="billingCountry"
              value={country}
              disabled={pending}
              onValueChange={(value) => {
                if (typeof value === "string" && value) setCountry(value);
              }}
            >
              <SelectTrigger id="billing-country" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {COUNTRIES.map((option) => (
                  <SelectItem key={option.code} value={option.code}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="billing-gstin">
              GSTIN <span className="font-normal text-muted-foreground">(optional)</span>
            </Label>
            <Input
              id="billing-gstin"
              name="gstin"
              autoComplete="off"
              maxLength={15}
              value={gstin}
              disabled={pending}
              placeholder="Optional, for a GST invoice"
              onChange={(event) => setGstin(event.target.value.toUpperCase())}
            />
          </div>

          {currency === "USD" ? (
            <p className="text-xs text-muted-foreground">
              USD plans are charged to an international card.
            </p>
          ) : null}
          {country === "IN" ? (
            <p className="text-xs text-muted-foreground">
              Plans for a billing address in India are charged in INR.
            </p>
          ) : null}

          {validationError || error ? (
            <Alert variant="destructive">
              <AlertDescription>{validationError ?? error}</AlertDescription>
            </Alert>
          ) : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={onCancel}
            >
              Cancel
            </Button>
            <Button type="submit" pending={pending}>
              Continue to payment
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
