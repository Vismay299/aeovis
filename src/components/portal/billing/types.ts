// F30 §6.5 — the customer billing response shapes the billing page reads.
// Kept local to the UI so a route contract edit cannot break the page's types.

import type { BillingInterval, BillingMode, Currency } from "@/shared/billing/plans";

export type AccountStatus =
  | "trial"
  | "active"
  | "past_due"
  | "halted"
  | "cancelled"
  | "comped"
  | "exempt";

export type BillingUsageRange = "period" | "30d";

export type BillingPlan = {
  brands: number;
  credits: number;
  priceMinor: number;
  taxMinor: number;
  display: string;
};

export type BillingPeriod = { start: string | null; end: string | null };

export type BillingPending = {
  brands: number;
  credits: number;
  effectiveAt: string;
  needsReauthorization: boolean;
  reauthorizeUrl: string | null;
};

export type BillingCredits = {
  available: number;
  held: number;
  planRemaining: number;
  topupRemaining: number;
  nextExpiry: string | null;
};

export type BillingWorkspace = {
  brandKey: string;
  displayName: string;
  slotState: "active" | "over_limit";
};

export type BillingPayment = {
  id: string;
  createdAt: string;
  kind: string;
  amountMinor: number;
  taxMinor: number;
  currency: Currency;
  status: string;
  display: string;
};

export type BillingCheckout = {
  available: boolean;
  reason: string | null;
  keyId: string | null;
  mode: "test" | "live" | null;
  inrUnitPaise: number;
};

export type ManagedBillingOverview = {
  brandKey: string;
  managed: true;
  role: "owner" | "member";
  isAccountOwner: boolean;
  accountOwnerEmail: string | null;
  status: AccountStatus;
  billingMode: BillingMode | null;
  currency: Currency | null;
  interval: BillingInterval | null;
  plan: BillingPlan | null;
  period: BillingPeriod | null;
  pending: BillingPending | null;
  cancelAtPeriodEnd: boolean;
  credits: BillingCredits;
  trial: { scanAvailable: boolean } | null;
  workspaces: BillingWorkspace[];
  payments?: BillingPayment[];
  checkout: BillingCheckout;
  reauthorizeUrl: string | null;
};

export type UnmanagedBillingOverview = {
  brandKey: string;
  managed: false;
};

export type BillingOverviewResponse =
  | ManagedBillingOverview
  | UnmanagedBillingOverview;

export type CheckoutOptions =
  | {
      kind: "subscription";
      keyId: string;
      subscriptionId: string;
      amountMinor: number;
      currency: Currency;
      name: string;
      description: string;
      prefill: { email: string | null; name: string | null };
    }
  | {
      kind: "order";
      keyId: string;
      orderId: string;
      amountMinor: number;
      currency: Currency;
      name: string;
      description: string;
      prefill: { email: string | null; name: string | null };
    }
  | { kind: "none"; applied: true };

export type BillingUsageGroup = {
  group: string;
  label: string;
  credits: number;
};

export type BillingUsageDebit = {
  kind: string;
  credits: number;
  action: string | null;
  label: string | null;
  brandKey: string | null;
  createdAt: string;
};

export type BillingUsageResponse = {
  groups: BillingUsageGroup[];
  recent: BillingUsageDebit[];
  totalCredits: number;
};

export type BillingDetails = {
  billingName: string;
  billingCountry: string;
  gstin: string | null;
};
