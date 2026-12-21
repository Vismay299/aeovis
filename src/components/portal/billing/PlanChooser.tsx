"use client";

import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  BILLING,
  PRESETS,
  billingModeFor,
  formatMinor,
  monthlyPriceUsd,
  priceFor,
  prorateMinor,
  type BillingInterval,
  type Currency,
  type PlanSelection,
} from "@/shared/billing/plans";
import { formatBillingDate, pluralBrands } from "./format";
import type { ManagedBillingOverview } from "./types";

function RangeField({
  id,
  label,
  value,
  min,
  max,
  step,
  valueText,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  valueText: string;
  disabled?: boolean;
  onChange(value: number): void;
}) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="text-sm font-medium">
          {label}
        </label>
        <span className="text-sm tabular-nums text-muted-foreground">
          {valueText}
        </span>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={valueText}
        onChange={(event) => onChange(Number(event.target.value))}
        className="h-2 w-full cursor-pointer accent-primary disabled:cursor-not-allowed disabled:opacity-50"
      />
    </div>
  );
}

export function PlanChooser({
  overview,
  billingCountry,
  busy = false,
  onSubscribe,
  onUpgrade,
  onDowngrade,
}: {
  overview: ManagedBillingOverview;
  /** The saved billing country, when one has been collected. */
  billingCountry: string | null;
  busy?: boolean;
  onSubscribe(input: {
    selection: PlanSelection;
    interval: BillingInterval;
    currency: Currency;
  }): void;
  onUpgrade(selection: PlanSelection): void;
  onDowngrade(selection: PlanSelection): void;
}) {
  const hasActivePlan =
    overview.plan !== null &&
    (overview.status === "active" ||
      overview.status === "past_due" ||
      overview.status === "halted" ||
      overview.status === "comped");
  const canChangePlan =
    overview.status === "active" || overview.status === "past_due";
  const locked = hasActivePlan;
  const currentPlan = hasActivePlan ? overview.plan : null;
  const currentPeriod = overview.period;

  const [selection, setSelection] = useState<PlanSelection>(() =>
    currentPlan
      ? { brands: currentPlan.brands, credits: currentPlan.credits }
      : { brands: PRESETS[0].brands, credits: PRESETS[0].credits },
  );
  const [currency, setCurrency] = useState<Currency>(() =>
    hasActivePlan && overview.currency ? overview.currency : "INR",
  );
  const [interval, setIntervalState] = useState<BillingInterval>(() =>
    hasActivePlan && overview.interval ? overview.interval : "month",
  );

  const forcedIndia = billingCountry === "IN";
  const effectiveCurrency: Currency = locked
    ? overview.currency === "USD"
      ? "USD"
      : "INR"
    : forcedIndia
      ? "INR"
      : currency;
  const effectiveInterval: BillingInterval = locked
    ? overview.interval === "year"
      ? "year"
      : "month"
    : interval;

  const priceEnv = {
    BILLING_INR_UNIT_PAISE: String(overview.checkout.inrUnitPaise),
  };
  const price = priceFor(
    selection,
    effectiveCurrency,
    effectiveInterval,
    priceEnv,
  );
  const priceText = `${formatMinor(price.totalMinor, effectiveCurrency)} a ${
    effectiveInterval === "year" ? "year" : "month"
  }${effectiveCurrency === "INR" ? " incl. 18% GST" : ""}`;
  const showRbiNotice =
    effectiveCurrency === "INR" &&
    effectiveInterval === "month" &&
    billingModeFor(price) === "invoice";
  const showUsdNote = effectiveCurrency === "USD";

  const currentSelection: PlanSelection | null = currentPlan
    ? { brands: currentPlan.brands, credits: currentPlan.credits }
    : null;
  const sameAsCurrent =
    currentSelection !== null &&
    currentSelection.brands === selection.brands &&
    currentSelection.credits === selection.credits;
  const selectedUsd = monthlyPriceUsd(selection);
  const currentUsd = currentSelection ? monthlyPriceUsd(currentSelection) : 0;
  const direction: "subscribe" | "upgrade" | "schedule" | "same" = !hasActivePlan
    ? "subscribe"
    : sameAsCurrent
      ? "same"
      : selectedUsd > currentUsd
        ? "upgrade"
        : "schedule";

  const proratedMinor =
    direction === "upgrade" &&
    currentPlan &&
    currentPeriod?.start &&
    currentPeriod?.end
      ? prorateMinor({
          oldTotalMinor: currentPlan.priceMinor,
          newTotalMinor: price.totalMinor,
          periodStart: new Date(currentPeriod.start),
          periodEnd: new Date(currentPeriod.end),
          now: new Date(),
        })
      : 0;

  let actionLabel: string;
  if (direction === "subscribe") {
    actionLabel = "Subscribe";
  } else if (direction === "upgrade") {
    actionLabel = `Upgrade now · pay ${formatMinor(proratedMinor, effectiveCurrency)} today`;
  } else if (direction === "schedule") {
    actionLabel = `Schedule change for ${formatBillingDate(currentPeriod?.end)}`;
  } else {
    actionLabel = "Current plan";
  }

  const canCheckout = overview.checkout.available;
  const planChangeUnavailable = hasActivePlan && !canChangePlan;
  const actionDisabled =
    busy ||
    !canCheckout ||
    planChangeUnavailable ||
    direction === "same" ||
    selection.brands < 1;

  function handleAction() {
    if (actionDisabled) return;
    if (direction === "upgrade") {
      onUpgrade(selection);
    } else if (direction === "schedule") {
      onDowngrade(selection);
    } else if (direction === "subscribe") {
      onSubscribe({
        selection,
        interval: effectiveInterval,
        currency: effectiveCurrency,
      });
    }
  }

  return (
    <Card data-slot="billing-plan-chooser">
      <CardHeader>
        <CardTitle>Choose your plan</CardTitle>
        <CardDescription>
          Pick the brands and monthly credits your workspace needs. Price updates as you move the sliders.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Plan presets">
          {PRESETS.map((preset) => {
            const active =
              selection.brands === preset.brands &&
              selection.credits === preset.credits;
            return (
              <Button
                key={preset.id}
                type="button"
                size="sm"
                variant={active ? "default" : "outline"}
                aria-pressed={active}
                onClick={() =>
                  setSelection({ brands: preset.brands, credits: preset.credits })
                }
              >
                {preset.label}
              </Button>
            );
          })}
        </div>

        <div className="space-y-4">
          <RangeField
            id="billing-brands"
            label="Brands"
            value={selection.brands}
            min={BILLING.minBrands}
            max={BILLING.maxBrands}
            step={1}
            valueText={pluralBrands(selection.brands)}
            onChange={(brands) =>
              setSelection((previous) => ({ ...previous, brands }))
            }
          />
          <RangeField
            id="billing-credits"
            label="Credits a month"
            value={selection.credits}
            min={BILLING.minCredits}
            max={BILLING.maxCredits}
            step={BILLING.creditBlock}
            valueText={`${selection.credits.toLocaleString("en-US")} credits`}
            onChange={(credits) =>
              setSelection((previous) => ({ ...previous, credits }))
            }
          />
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Currency">
            <span className="text-sm text-muted-foreground">Currency</span>
            <Button
              type="button"
              size="sm"
              variant={effectiveCurrency === "INR" ? "default" : "outline"}
              aria-pressed={effectiveCurrency === "INR"}
              disabled={locked}
              onClick={() => setCurrency("INR")}
            >
              ₹ INR
            </Button>
            <Button
              type="button"
              size="sm"
              variant={effectiveCurrency === "USD" ? "default" : "outline"}
              aria-pressed={effectiveCurrency === "USD"}
              disabled={locked || forcedIndia}
              onClick={() => setCurrency("USD")}
            >
              $ USD
            </Button>
          </div>

          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Billing interval">
            <span className="text-sm text-muted-foreground">Billing</span>
            <Button
              type="button"
              size="sm"
              variant={effectiveInterval === "month" ? "default" : "outline"}
              aria-pressed={effectiveInterval === "month"}
              disabled={locked}
              onClick={() => setIntervalState("month")}
            >
              Monthly
            </Button>
            <Button
              type="button"
              size="sm"
              variant={effectiveInterval === "year" ? "default" : "outline"}
              aria-pressed={effectiveInterval === "year"}
              disabled={locked}
              onClick={() => setIntervalState("year")}
            >
              Annual
              <Badge variant="secondary" size="sm">
                2 months free
              </Badge>
            </Button>
          </div>
        </div>

        <div className="space-y-2 rounded-lg border border-border p-4">
          <p
            className="text-2xl font-semibold tabular-nums"
            data-slot="billing-price"
          >
            {priceText}
          </p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>{`${pluralBrands(selection.brands)}, ${BILLING.questionsPerBrand} questions each, scanned weekly`}</li>
            <li>
              ChatGPT, Gemini, Perplexity, Google AI Overviews · Google AI Mode coming soon
            </li>
            <li>
              {`${selection.credits.toLocaleString("en-US")} credits for research and extra runs`}
            </li>
          </ul>
          {showRbiNotice ? (
            <Alert variant="info">
              <AlertDescription>
                Above ₹15,000 a month, RBI rules need your approval for every auto-debit, so this plan is billed by a monthly payment link instead.
              </AlertDescription>
            </Alert>
          ) : null}
          {showUsdNote ? (
            <p className="text-sm text-muted-foreground">
              USD plans are charged to an international card.
            </p>
          ) : null}
        </div>

        {!canCheckout ? (
          <Alert variant="warning">
            <AlertDescription>
              {overview.checkout.reason === "purchases_paused"
                ? "New purchases are paused for a moment. Try again later."
                : "Billing is not available right now. Try again later."}
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-muted-foreground">
            {overview.status === "halted"
              ? "Update payment above to resume changing your plan."
              : overview.status === "comped"
                ? "This plan is managed for you by Perceev support."
                : locked
                  ? "Brand and credit changes take effect as described above. Currency and billing period stay on your current plan."
                  : "You can change your plan later from this page."}
          </p>
          <Button
            type="button"
            disabled={actionDisabled}
            pending={busy && direction !== "same" && !planChangeUnavailable}
            onClick={handleAction}
          >
            {planChangeUnavailable ? "Not available" : actionLabel}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
