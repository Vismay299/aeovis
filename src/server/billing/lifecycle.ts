// F30 §6.2 — customer billing lifecycle: overview, checkout, plan changes,
// cancellation, top-ups, brand slots and captured-payment application.
//
// Every function takes `(admin, i)` with `i.env` and optional injected deps
// (`store`, `razorpay`, `now`, `syncSpendLimits`, `notify`) so unit/route tests
// run without Razorpay, the account store or email.

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/appError.ts";
import {
  addMonthsUtc,
  billingModeFor,
  formatMinor,
  inrUnitPaise,
  priceFor,
  prorateMinor,
  proratedCredits,
  topupPrice,
  unitsFor,
  validateSelection,
  type BillingInterval,
  type BillingMode,
  type Currency,
  type PlanSelection,
  type PriceBreakdown,
} from "../../shared/billing/plans.ts";
import { RATE_CARD, rateFor, type UsageGroup } from "../../shared/billing/rateCard.ts";
import type { AccountStatus, AccountStore, BillingAccount, CreditBalance } from "./accounts.ts";
import { razorpayConfig, type RazorpayConfig, type RazorpayMode } from "./razorpay/config.ts";
import { verifyOrderPayment, verifySubscriptionPayment } from "./razorpay/signature.ts";
import {
  createRazorpayClient,
  type RazorpayClient,
  type RzpPayment,
  type RzpSubscription,
  type RzpSubscriptionStatus,
} from "./razorpay/client.ts";
import { ensureProviderPlan } from "./razorpay/plans.ts";

export type NowInput = Date | (() => Date);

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

export type BillingOverviewPayment = {
  id: string;
  createdAt: string;
  kind: string;
  amountMinor: number;
  taxMinor: number;
  currency: Currency;
  status: string;
  display: string;
};

export type BillingOverview =
  | { brandKey: string; managed: false }
  | {
      brandKey: string;
      managed: true;
      role: "owner" | "member";
      isAccountOwner: boolean;
      accountOwnerEmail: string;
      status: AccountStatus;
      billingMode: BillingMode | null;
      currency: Currency | null;
      interval: BillingInterval | null;
      plan: { brands: number; credits: number; priceMinor: number; taxMinor: number; display: string };
      period: { start: string | null; end: string | null };
      pending: null | {
        brands: number;
        credits: number;
        effectiveAt: string;
        needsReauthorization: boolean;
        reauthorizeUrl: string | null;
      };
      cancelAtPeriodEnd: boolean;
      credits: CreditBalance;
      trial: { scanAvailable: boolean };
      workspaces: Array<{
        brandKey: string;
        displayName: string;
        slotState: "active" | "over_limit";
      }>;
      payments?: BillingOverviewPayment[];
      checkout: {
        available: boolean;
        reason: string | null;
        keyId: string | null;
        mode: RazorpayMode | null;
        inrUnitPaise: number;
      };
      reauthorizeUrl: string | null;
    };

export type ManagedBillingOverview = Extract<BillingOverview, { managed: true }>;

export type SyncSpendLimitsFn = (
  admin: SupabaseClient,
  accountId: string,
  env?: Record<string, string | undefined>
) => Promise<unknown>;

export type BillingNotifyDeps = {
  notifyPaymentFailed?: (
    admin: SupabaseClient,
    accountId: string,
    stage: "retrying" | "halted",
    env: Record<string, string | undefined>
  ) => Promise<unknown>;
  notifyCreditsLow?: (
    admin: SupabaseClient,
    accountId: string,
    env: Record<string, string | undefined>
  ) => Promise<unknown>;
  notifyRenewalDue?: (
    admin: SupabaseClient,
    accountId: string,
    link: string,
    env: Record<string, string | undefined>
  ) => Promise<unknown>;
};

export type SubscriptionRow = {
  id: string;
  accountId: string;
  providerSubscriptionId: string;
  providerPlanId: string;
  quantity: number;
  brands: number;
  credits: number;
  currency: Currency;
  status: RzpSubscriptionStatus;
  paymentMethod: string | null;
  shortUrl: string | null;
  currentStart: string | null;
  currentEnd: string | null;
  chargeAt: string | null;
  startAt: string | null;
  replacesId: string | null;
  cancelAtCycleEnd: boolean;
  createdAt: string;
  updatedAt: string;
};

export type OrderRow = {
  id: string;
  accountId: string;
  kind: "first_period" | "renewal" | "upgrade" | "topup";
  providerOrderId: string | null;
  providerPaymentLinkId: string | null;
  shortUrl: string | null;
  amountMinor: number;
  taxMinor: number;
  currency: Currency;
  status: "created" | "paid" | "failed" | "expired" | "cancelled";
  apply: Record<string, unknown>;
  idempotencyKey: string;
  appliedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
};

const CHECKOUT_NAME = "Perceev";
const REUSE_WINDOW_MS = 30 * 60 * 1000;
const SUBSCRIPTION_STATUSES: readonly RzpSubscriptionStatus[] = [
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "cancelled",
  "completed",
  "expired",
  "paused",
];

// ---------------------------------------------------------------------------
// Generic helpers
// ---------------------------------------------------------------------------

export function resolveNow(now?: NowInput): Date {
  if (now instanceof Date) return now;
  if (typeof now === "function") return now();
  return new Date();
}

function billingUnavailable(cause?: unknown): AppError {
  return new AppError(
    503,
    "billing_unavailable",
    "Billing is temporarily unavailable. Please try again.",
    { cause }
  );
}

export function maskEmail(email: string | null | undefined): string {
  if (typeof email !== "string") return "***";
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0 || at === trimmed.length - 1) return "***";
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  return `${local.slice(0, 1)}***@${domain}`;
}

function rawObj(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function rawStr(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function rawNum(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function rawCurrency(value: unknown): Currency {
  return value === "INR" ? "INR" : "USD";
}

export function unixToIso(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return new Date(value * 1000).toISOString();
}

export function mapSubscriptionStatus(raw: unknown): RzpSubscriptionStatus {
  if (typeof raw === "string") {
    const lowered = raw.trim().toLowerCase();
    if ((SUBSCRIPTION_STATUSES as readonly string[]).includes(lowered)) {
      return lowered as RzpSubscriptionStatus;
    }
  }
  return "created";
}

export function isLiveSubscriptionStatus(status: string): boolean {
  return status !== "cancelled" && status !== "completed" && status !== "expired";
}

function isActiveSubscriptionStatus(status: string): boolean {
  return (
    status === "active" ||
    status === "authenticated" ||
    status === "pending" ||
    status === "halted" ||
    status === "paused"
  );
}

function isFresh(iso: string | null, now: Date): boolean {
  if (!iso) return false;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return false;
  const age = now.getTime() - at;
  return age >= -60_000 && age < REUSE_WINDOW_MS;
}

function parseIso(value: string | null): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
}

export function mapSubscriptionRow(raw: unknown): SubscriptionRow {
  const row = rawObj(raw);
  return {
    id: rawStr(row.id) ?? "",
    accountId: rawStr(row.account_id) ?? "",
    providerSubscriptionId: rawStr(row.provider_subscription_id) ?? "",
    providerPlanId: rawStr(row.provider_plan_id) ?? "",
    quantity: rawNum(row.quantity) ?? 0,
    brands: rawNum(row.brands) ?? 0,
    credits: rawNum(row.credits) ?? 0,
    currency: rawCurrency(row.currency),
    status: mapSubscriptionStatus(row.status),
    paymentMethod: rawStr(row.payment_method),
    shortUrl: rawStr(row.short_url),
    currentStart: rawStr(row.current_start),
    currentEnd: rawStr(row.current_end),
    chargeAt: rawStr(row.charge_at),
    startAt: rawStr(row.start_at),
    replacesId: rawStr(row.replaces_id),
    cancelAtCycleEnd: row.cancel_at_cycle_end === true,
    createdAt: rawStr(row.created_at) ?? "",
    updatedAt: rawStr(row.updated_at) ?? "",
  };
}

export function mapOrderRow(raw: unknown): OrderRow {
  const row = rawObj(raw);
  const kind =
    row.kind === "renewal" || row.kind === "upgrade" || row.kind === "topup"
      ? row.kind
      : "first_period";
  const status =
    row.status === "paid" ||
    row.status === "failed" ||
    row.status === "expired" ||
    row.status === "cancelled"
      ? row.status
      : "created";
  const apply =
    row.apply !== null && typeof row.apply === "object" && !Array.isArray(row.apply)
      ? (row.apply as Record<string, unknown>)
      : {};
  return {
    id: rawStr(row.id) ?? "",
    accountId: rawStr(row.account_id) ?? "",
    kind,
    providerOrderId: rawStr(row.provider_order_id),
    providerPaymentLinkId: rawStr(row.provider_payment_link_id),
    shortUrl: rawStr(row.short_url),
    amountMinor: rawNum(row.amount_minor) ?? 0,
    taxMinor: rawNum(row.tax_minor) ?? 0,
    currency: rawCurrency(row.currency),
    status,
    apply,
    idempotencyKey: rawStr(row.idempotency_key) ?? "",
    appliedAt: rawStr(row.applied_at),
    expiresAt: rawStr(row.expires_at),
    createdAt: rawStr(row.created_at) ?? "",
  };
}

export async function resolveAccountStore(
  admin: SupabaseClient,
  provided?: AccountStore
): Promise<AccountStore> {
  if (provided) return provided;
  const mod = await import("./accounts.ts");
  return mod.createAccountStore(admin);
}

export async function syncSpendLimitsFor(
  admin: SupabaseClient,
  accountId: string,
  env: Record<string, string | undefined>,
  provided?: SyncSpendLimitsFn
): Promise<void> {
  if (provided) {
    await provided(admin, accountId, env);
    return;
  }
  const mod = await import("./spendLimits.ts");
  await mod.syncSpendLimits(admin, accountId, env);
}

export async function notifyPaymentFailedFor(
  admin: SupabaseClient,
  accountId: string,
  stage: "retrying" | "halted",
  env: Record<string, string | undefined>,
  provided?: BillingNotifyDeps["notifyPaymentFailed"]
): Promise<void> {
  if (provided) {
    await provided(admin, accountId, stage, env);
    return;
  }
  const mod = await import("./notify.ts");
  await mod.notifyPaymentFailed(admin, accountId, stage, env);
}

async function ownerEmailFor(
  admin: SupabaseClient,
  account: BillingAccount,
  opts: { callerUserId?: string; callerEmail?: string | null }
): Promise<string | null> {
  if (opts.callerUserId && opts.callerUserId === account.ownerUserId && opts.callerEmail) {
    return opts.callerEmail;
  }
  const authAdmin = (
    admin as unknown as {
      auth?: {
        admin?: {
          getUserById?: (
            id: string
          ) => Promise<{ data?: { user?: { email?: string | null } | null } | null }>;
        };
      };
    }
  ).auth?.admin;
  if (authAdmin && typeof authAdmin.getUserById === "function" && account.ownerUserId) {
    try {
      const res = await authAdmin.getUserById(account.ownerUserId);
      const email = res?.data?.user?.email;
      if (typeof email === "string" && email.length > 0) return email;
    } catch (err) {
      void err; // best-effort lookup; fall back to the billing email on file
    }
  }
  return account.billingEmail ?? null;
}

async function requireAccountOwner(
  admin: SupabaseClient,
  account: BillingAccount,
  opts: { userId: string; email?: string | null }
): Promise<{ ownerEmail: string | null }> {
  const ownerEmail = await ownerEmailFor(admin, account, {
    callerUserId: opts.userId,
    callerEmail: opts.email ?? null,
  });
  if (account.ownerUserId !== opts.userId) {
    throw new AppError(
      403,
      "billing_owner_only",
      `Only ${maskEmail(ownerEmail)} can change billing for this workspace.`
    );
  }
  return { ownerEmail };
}

async function loadWorkspaceRole(
  admin: SupabaseClient,
  userId: string,
  brandKey: string,
  fallback: "owner" | "member"
): Promise<"owner" | "member"> {
  try {
    const { data, error } = await admin
      .from("customer_brand_memberships")
      .select("role")
      .eq("user_id", userId)
      .eq("brand_key", brandKey)
      .maybeSingle();
    if (error) return fallback;
    const role = rawObj(data).role;
    return role === "owner" || role === "member" ? role : fallback;
  } catch (err) {
    void err;
    return fallback;
  }
}

async function loadControls(admin: SupabaseClient): Promise<{
  purchasesPaused: boolean;
  autoPaused: boolean;
  pausedReason: string | null;
}> {
  const { data, error } = await admin
    .from("billing_controls")
    .select("purchases_paused, auto_paused, paused_reason")
    .eq("id", true)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  const row = rawObj(data);
  return {
    purchasesPaused: row.purchases_paused === true,
    autoPaused: row.auto_paused === true,
    pausedReason: rawStr(row.paused_reason),
  };
}

function purchasesPausedError(): AppError {
  return new AppError(
    503,
    "purchases_paused",
    "New purchases are paused for a moment. Try again later."
  );
}

async function assertPurchasesOpen(admin: SupabaseClient): Promise<void> {
  const controls = await loadControls(admin);
  if (controls.purchasesPaused) throw purchasesPausedError();
}

function requireConfig(env: Record<string, string | undefined>): RazorpayConfig {
  const cfg = razorpayConfig(env);
  if (!cfg) {
    throw new AppError(
      503,
      "billing_not_configured",
      "Billing is not configured yet. Please try again later."
    );
  }
  return cfg;
}

function clientFor(
  cfg: RazorpayConfig,
  provided?: RazorpayClient
): RazorpayClient {
  return provided ?? createRazorpayClient(cfg);
}

async function loadAccountForBrand(
  admin: SupabaseClient,
  store: AccountStore,
  brandKey: string
): Promise<{ accountId: string; account: BillingAccount }> {
  const accountId = await store.accountIdForBrand(brandKey);
  if (!accountId) {
    throw new AppError(
      409,
      "billing_account_missing",
      "Billing is not set up for this workspace yet."
    );
  }
  const account = await store.get(accountId);
  if (!account) {
    throw new AppError(
      409,
      "billing_account_missing",
      "Billing is not set up for this workspace yet."
    );
  }
  return { accountId, account };
}

function alreadySubscribedError(): AppError {
  return new AppError(
    409,
    "already_subscribed",
    "This workspace already has a plan.",
    { recovery: "Change your plan in Settings → Billing." }
  );
}

// ---------------------------------------------------------------------------
// Subscription / order row access
// ---------------------------------------------------------------------------

export async function findSubscriptionRow(
  admin: SupabaseClient,
  providerSubscriptionId: string
): Promise<SubscriptionRow | null> {
  const { data, error } = await admin
    .from("billing_subscriptions")
    .select("*")
    .eq("provider_subscription_id", providerSubscriptionId)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapSubscriptionRow(data) : null;
}

export async function listSubscriptionRows(
  admin: SupabaseClient,
  accountId: string
): Promise<SubscriptionRow[]> {
  const { data, error } = await admin
    .from("billing_subscriptions")
    .select("*")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false });
  if (error) throw billingUnavailable(error);
  return (Array.isArray(data) ? data : []).map(mapSubscriptionRow);
}

export async function findSubscriptionRowById(
  admin: SupabaseClient,
  id: string
): Promise<SubscriptionRow | null> {
  const { data, error } = await admin
    .from("billing_subscriptions")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapSubscriptionRow(data) : null;
}

export async function updateSubscriptionRow(
  admin: SupabaseClient,
  id: string,
  patch: Record<string, unknown>
): Promise<void> {
  const { error } = await admin.from("billing_subscriptions").update(patch).eq("id", id);
  if (error) throw billingUnavailable(error);
}

export async function findOrderRowByProviderId(
  admin: SupabaseClient,
  providerOrderId: string
): Promise<OrderRow | null> {
  const { data, error } = await admin
    .from("billing_orders")
    .select("*")
    .eq("provider_order_id", providerOrderId)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapOrderRow(data) : null;
}

export async function findOrderRowByPaymentLinkId(
  admin: SupabaseClient,
  paymentLinkId: string
): Promise<OrderRow | null> {
  const { data, error } = await admin
    .from("billing_orders")
    .select("*")
    .eq("provider_payment_link_id", paymentLinkId)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapOrderRow(data) : null;
}

export async function findOrderRowById(
  admin: SupabaseClient,
  orderId: string
): Promise<OrderRow | null> {
  const { data, error } = await admin
    .from("billing_orders")
    .select("*")
    .eq("id", orderId)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapOrderRow(data) : null;
}

async function listRecentPayments(
  admin: SupabaseClient,
  accountId: string
): Promise<BillingOverviewPayment[]> {
  const { data, error } = await admin
    .from("billing_payments")
    .select("id, created_at, kind, amount_minor, tax_minor, currency, status")
    .eq("account_id", accountId)
    .order("created_at", { ascending: false })
    .limit(25);
  if (error) throw billingUnavailable(error);
  const rows = Array.isArray(data) ? data : [];
  return rows.map((raw) => {
    const row = rawObj(raw);
    const currency = rawCurrency(row.currency);
    const amountMinor = rawNum(row.amount_minor) ?? 0;
    const taxMinor = rawNum(row.tax_minor) ?? 0;
    return {
      id: rawStr(row.id) ?? "",
      createdAt: rawStr(row.created_at) ?? "",
      kind: rawStr(row.kind) ?? "",
      amountMinor,
      taxMinor,
      currency,
      status: rawStr(row.status) ?? "",
      display: formatMinor(amountMinor, currency),
    };
  });
}

export function subscriptionPatchFromEntity(
  entity: RzpSubscription,
  payment?: RzpPayment | null
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (typeof entity.status === "string") {
    const normalized = entity.status.trim().toLowerCase();
    if ((SUBSCRIPTION_STATUSES as readonly string[]).includes(normalized)) {
      patch.status = normalized;
    }
  }
  const currentStart = unixToIso(entity.current_start);
  if (currentStart) patch.current_start = currentStart;
  const currentEnd = unixToIso(entity.current_end);
  if (currentEnd) patch.current_end = currentEnd;
  const chargeAt = unixToIso(entity.charge_at);
  if (chargeAt) patch.charge_at = chargeAt;
  const startAt = unixToIso(entity.start_at);
  if (startAt) patch.start_at = startAt;
  if (typeof entity.short_url === "string" && entity.short_url.length > 0) {
    patch.short_url = entity.short_url;
  }
  const method = entity.payment_method ?? payment?.method ?? null;
  if (typeof method === "string" && method.length > 0) patch.payment_method = method;
  if (typeof entity.quantity === "number" && Number.isFinite(entity.quantity) && entity.quantity > 0) {
    patch.quantity = entity.quantity;
  }
  if (typeof entity.cancel_at_cycle_end === "boolean") {
    patch.cancel_at_cycle_end = entity.cancel_at_cycle_end;
  }
  // Razorpay subscription notes are written once at creation; they are not
  // updated when the plan changes, so they must never overwrite the local
  // brands/credits selection (the billing_subscriptions row is authoritative).
  return patch;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

function planDisplay(account: BillingAccount): string {
  // A complimentary (comped) plan with no price is never charged: never call
  // it a trial. A comped account that still carries a paid subscription keeps
  // showing that price, so the customer is not told they are not charged.
  if (account.status === "comped" && !account.priceMinor) return "No charge";
  if (account.priceMinor === null || account.priceMinor === undefined) return "Free trial";
  const currency = account.currency ?? "USD";
  const suffix = account.interval === "year" ? "a year" : "a month";
  return `${formatMinor(account.priceMinor, currency)} ${suffix}`;
}

export async function getOverview(
  admin: SupabaseClient,
  i: {
    userId: string;
    email: string | null;
    brandKey: string;
    role: "owner" | "member";
    env: Record<string, string | undefined>;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<BillingOverview> {
  const store = await resolveAccountStore(admin, i.store);
  const accountId = await store.accountIdForBrand(i.brandKey);
  if (!accountId) return { brandKey: i.brandKey, managed: false };
  const account = await store.get(accountId);
  if (!account || account.status === "exempt") {
    return { brandKey: i.brandKey, managed: false };
  }

  const ownerEmail = await ownerEmailFor(admin, account, {
    callerUserId: i.userId,
    callerEmail: i.email,
  });
  const isAccountOwner = i.userId === account.ownerUserId;
  const [balance, workspaces, subscriptions] = await Promise.all([
    store.balance(accountId),
    store.workspaces(accountId),
    listSubscriptionRows(admin, accountId),
  ]);

  const reauthRow = account.reauthSubscriptionId
    ? subscriptions.find((row) => row.providerSubscriptionId === account.reauthSubscriptionId) ?? null
    : null;
  const liveSubscriptions = subscriptions.filter((row) => isLiveSubscriptionStatus(row.status));

  const hasPendingFields =
    account.pendingBrands !== null ||
    account.pendingCredits !== null ||
    account.pendingEffectiveAt !== null;
  const hasReauth = Boolean(account.reauthSubscriptionId);
  let pending: ManagedBillingOverview["pending"] = null;
  if (hasPendingFields || hasReauth) {
    const effectiveAt =
      account.pendingEffectiveAt ?? account.currentPeriodEnd ?? account.currentPeriodStart ?? null;
    if (effectiveAt) {
      const needsReauthorization = Boolean(
        reauthRow && (reauthRow.status === "created" || reauthRow.status === "pending")
      );
      pending = {
        brands: account.pendingBrands ?? account.brands,
        credits: account.pendingCredits ?? account.creditsPerMonth,
        effectiveAt,
        needsReauthorization,
        reauthorizeUrl: reauthRow?.shortUrl ?? null,
      };
    }
  }

  const haltedUrl =
    account.status === "halted"
      ? liveSubscriptions.find((row) => row.shortUrl)?.shortUrl ??
        subscriptions.find((row) => row.shortUrl)?.shortUrl ??
        null
      : null;
  const reauthorizeUrl = pending?.reauthorizeUrl ?? haltedUrl;

  const cfg = razorpayConfig(i.env);
  const inr = inrUnitPaise(i.env);
  let checkout: ManagedBillingOverview["checkout"];
  if (!isAccountOwner) {
    checkout = {
      available: false,
      reason: "billing_owner_only",
      keyId: cfg?.keyId ?? null,
      mode: cfg?.mode ?? null,
      inrUnitPaise: inr,
    };
  } else if (!cfg) {
    checkout = {
      available: false,
      reason: "billing_not_configured",
      keyId: null,
      mode: null,
      inrUnitPaise: inr,
    };
  } else {
    const controls = await loadControls(admin);
    checkout = controls.purchasesPaused
      ? {
          available: false,
          reason: "purchases_paused",
          keyId: cfg.keyId,
          mode: cfg.mode,
          inrUnitPaise: inr,
        }
      : {
          available: true,
          reason: null,
          keyId: cfg.keyId,
          mode: cfg.mode,
          inrUnitPaise: inr,
        };
  }

  const payments = isAccountOwner ? await listRecentPayments(admin, accountId) : undefined;

  const overview: ManagedBillingOverview = {
    brandKey: i.brandKey,
    managed: true,
    role: i.role,
    isAccountOwner,
    accountOwnerEmail: maskEmail(ownerEmail),
    status: account.status,
    billingMode: account.billingMode,
    currency: account.currency,
    interval: account.interval,
    plan: {
      brands: account.brands,
      credits: account.creditsPerMonth,
      priceMinor: account.priceMinor ?? 0,
      taxMinor: account.taxMinor ?? 0,
      display: planDisplay(account),
    },
    period: { start: account.currentPeriodStart, end: account.currentPeriodEnd },
    pending,
    cancelAtPeriodEnd: account.cancelAtPeriodEnd,
    credits: balance,
    trial: {
      scanAvailable: account.status === "trial" && !account.trialScanUsed,
    },
    workspaces: workspaces.map((workspace) => ({
      brandKey: workspace.brandKey,
      displayName: workspace.displayName,
      slotState: workspace.slotState,
    })),
    checkout,
    reauthorizeUrl,
  };
  if (payments !== undefined) overview.payments = payments;
  return overview;
}

// ---------------------------------------------------------------------------
// Credit usage (GET /api/customer/billing/usage)
// ---------------------------------------------------------------------------

export type BillingUsage = {
  groups: Array<{ group: UsageGroup; label: string; credits: number }>;
  recent: Array<{
    kind: string;
    credits: number;
    action: string | null;
    label: string;
    brandKey: string | null;
    createdAt: string;
  }>;
  totalCredits: number;
};

const USAGE_GROUP_ORDER: readonly UsageGroup[] = [
  "scans",
  "explorer",
  "research",
  "ranks",
  "audits",
  "local",
  "questions",
  "content",
];

const USAGE_GROUP_LABELS: Readonly<Record<UsageGroup, string>> = {
  scans: "AI visibility scans",
  explorer: "Prompt explorer",
  research: "Research",
  ranks: "Rank tracking",
  audits: "Site audits",
  local: "Local SEO",
  questions: "Questions",
  content: "Content drafts",
};

function ledgerLabel(action: string | null, kind: string): string {
  if (action) {
    const entry = Object.hasOwn(RATE_CARD, action) ? RATE_CARD[action] : rateFor(action);
    if (entry) return entry.label;
    return action;
  }
  const kindLabels: Record<string, string> = {
    grant: "Credits added",
    hold: "Credits held",
    debit: "Credits used",
    release: "Credits returned",
    expire: "Credits expired",
    adjust: "Credits adjusted",
  };
  return kindLabels[kind] ?? kind;
}

export async function getBillingUsage(
  admin: SupabaseClient,
  i: {
    brandKey: string;
    range: "period" | "30d";
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<BillingUsage> {
  const empty: BillingUsage = { groups: [], recent: [], totalCredits: 0 };
  const store = await resolveAccountStore(admin, i.store);
  const accountId = await store.accountIdForBrand(i.brandKey);
  if (!accountId) return empty;
  const account = await store.get(accountId);
  if (!account || account.status === "exempt") return empty;

  const now = resolveNow(i.now);
  const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  let since: string;
  if (i.range === "period") {
    since = account.currentPeriodStart ?? account.createdAt ?? thirtyDaysAgo;
  } else {
    since = thirtyDaysAgo;
  }

  const [usageRows, ledgerRows] = await Promise.all([
    store.usage(accountId, since),
    store.recentLedger(accountId, 20),
  ]);

  const byGroup = new Map<UsageGroup, number>();
  let totalCredits = 0;
  for (const row of usageRows) {
    const entry = rateFor(row.action);
    const credits = Number.isFinite(row.credits) && row.credits > 0 ? row.credits : 0;
    if (credits === 0) continue;
    totalCredits += credits;
    if (!entry) continue;
    byGroup.set(entry.group, (byGroup.get(entry.group) ?? 0) + credits);
  }

  const groups = USAGE_GROUP_ORDER.filter((group) => (byGroup.get(group) ?? 0) > 0).map(
    (group) => ({
      group,
      label: USAGE_GROUP_LABELS[group],
      credits: byGroup.get(group) ?? 0,
    })
  );

  const recent = ledgerRows
    .filter((row) => row.kind === "debit")
    .map((row) => ({
      kind: row.kind,
      credits: row.credits,
      action: row.action,
      label: ledgerLabel(row.action, row.kind),
      brandKey: row.brandKey,
      createdAt: row.createdAt,
    }));

  return { groups, recent, totalCredits };
}

// ---------------------------------------------------------------------------
// Order creation / reuse
// ---------------------------------------------------------------------------

type OrderCheckoutOptions = Extract<CheckoutOptions, { kind: "order" }>;

function orderCheckoutOptions(
  cfg: RazorpayConfig,
  orderId: string,
  amountMinor: number,
  currency: Currency,
  description: string,
  prefill: { email: string | null; name: string | null }
): OrderCheckoutOptions {
  return {
    kind: "order",
    keyId: cfg.keyId,
    orderId,
    amountMinor,
    currency,
    name: CHECKOUT_NAME,
    description,
    prefill,
  };
}

function planDescription(selection: PlanSelection, interval: BillingInterval): string {
  const brandWord = selection.brands === 1 ? "brand" : "brands";
  const yearly = interval === "year" ? ", billed yearly" : "";
  return `${selection.brands} ${brandWord} · ${selection.credits} credits a month${yearly}`;
}

async function findExistingOrderByIdempotency(
  admin: SupabaseClient,
  accountId: string,
  idempotencyKey: string
): Promise<OrderRow | null> {
  const { data, error } = await admin
    .from("billing_orders")
    .select("*")
    .eq("account_id", accountId)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (error) throw billingUnavailable(error);
  return data ? mapOrderRow(data) : null;
}

async function createOrReuseOrder(
  admin: SupabaseClient,
  client: RazorpayClient,
  cfg: RazorpayConfig,
  i: {
    now: Date;
    accountId: string;
    kind: "first_period" | "upgrade" | "topup";
    amountMinor: number;
    taxMinor: number;
    currency: Currency;
    apply: Record<string, unknown>;
    idempotencyKey: string;
    matchesReuse: (apply: Record<string, unknown>) => boolean;
    description: string;
    prefill: { email: string | null; name: string | null };
  }
): Promise<OrderCheckoutOptions> {
  const cutoff = new Date(i.now.getTime() - REUSE_WINDOW_MS).toISOString();
  const { data: createdData, error: createdError } = await admin
    .from("billing_orders")
    .select("*")
    .eq("account_id", i.accountId)
    .eq("kind", i.kind)
    .eq("status", "created")
    .gte("created_at", cutoff)
    .order("created_at", { ascending: false });
  if (createdError) throw billingUnavailable(createdError);
  const createdRows = (Array.isArray(createdData) ? createdData : []).map(mapOrderRow);
  const reusable = createdRows.find(
    (row) =>
      row.providerOrderId !== null &&
      row.amountMinor === i.amountMinor &&
      row.currency === i.currency &&
      i.matchesReuse(row.apply)
  );
  if (reusable && reusable.providerOrderId) {
    return orderCheckoutOptions(
      cfg,
      reusable.providerOrderId,
      reusable.amountMinor,
      reusable.currency,
      i.description,
      i.prefill
    );
  }

  let row = await findExistingOrderByIdempotency(admin, i.accountId, i.idempotencyKey);
  if (row) {
    if (row.status !== "created") {
      throw new AppError(
        409,
        "idempotency_conflict",
        "This request has already been processed. Refresh and try again."
      );
    }
    if (row.providerOrderId) {
      return orderCheckoutOptions(
        cfg,
        row.providerOrderId,
        row.amountMinor,
        row.currency,
        i.description,
        i.prefill
      );
    }
  } else {
    const inserted = await admin
      .from("billing_orders")
      .insert({
        account_id: i.accountId,
        kind: i.kind,
        amount_minor: i.amountMinor,
        tax_minor: i.taxMinor,
        currency: i.currency,
        status: "created",
        apply: i.apply,
        idempotency_key: i.idempotencyKey,
      })
      .select("id")
      .single();
    if (inserted.error) {
      if ((inserted.error as { code?: string }).code === "23505") {
        const raced = await findExistingOrderByIdempotency(admin, i.accountId, i.idempotencyKey);
        if (raced && raced.status === "created" && raced.providerOrderId) {
          return orderCheckoutOptions(
            cfg,
            raced.providerOrderId,
            raced.amountMinor,
            raced.currency,
            i.description,
            i.prefill
          );
        }
        throw new AppError(
          409,
          "idempotency_conflict",
          "This request has already been processed. Refresh and try again."
        );
      }
      throw billingUnavailable(inserted.error);
    }
    const insertedId = rawStr(rawObj(inserted.data).id);
    if (!insertedId) throw billingUnavailable();
    row = {
      id: insertedId,
      accountId: i.accountId,
      kind: i.kind,
      providerOrderId: null,
      providerPaymentLinkId: null,
      shortUrl: null,
      amountMinor: i.amountMinor,
      taxMinor: i.taxMinor,
      currency: i.currency,
      status: "created",
      apply: i.apply,
      idempotencyKey: i.idempotencyKey,
      appliedAt: null,
      expiresAt: null,
      createdAt: i.now.toISOString(),
    };
  }

  let rzpOrder;
  try {
    rzpOrder = await client.createOrder({
      amount: row.amountMinor,
      currency: row.currency,
      receipt: row.id,
      notes: {
        account_id: i.accountId,
        kind: i.kind,
      },
    });
  } catch (err) {
    try {
      await admin.from("billing_orders").update({ status: "failed" }).eq("id", row.id);
    } catch (updateErr) {
      void updateErr; // the provider error is the one the caller must see
    }
    throw err;
  }
  const providerOrderId = rawStr(rzpOrder?.id);
  if (!providerOrderId) {
    throw new AppError(
      502,
      "payment_provider_error",
      "The payment provider did not respond. Please try again later."
    );
  }
  const updated = await admin
    .from("billing_orders")
    .update({
      provider_order_id: providerOrderId,
      short_url: rawStr(rzpOrder.short_url),
    })
    .eq("id", row.id);
  if (updated.error) throw billingUnavailable(updated.error);

  return orderCheckoutOptions(
    cfg,
    providerOrderId,
    row.amountMinor,
    row.currency,
    i.description,
    i.prefill
  );
}

// ---------------------------------------------------------------------------
// Checkout start
// ---------------------------------------------------------------------------

export async function startCheckout(
  admin: SupabaseClient,
  i: {
    userId: string;
    email: string | null;
    brandKey: string;
    input: {
      brands: number;
      credits: number;
      interval: BillingInterval;
      currency: Currency;
      billingName?: string | null;
      billingCountry: string;
      gstin?: string | null;
      idempotencyKey: string;
    };
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<CheckoutOptions> {
  const store = await resolveAccountStore(admin, i.store);
  const now = resolveNow(i.now);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId, email: i.email });

  const selection = validateSelection({ brands: i.input.brands, credits: i.input.credits });
  if (i.input.interval !== "month" && i.input.interval !== "year") {
    throw new AppError(400, "invalid_plan", "Choose monthly or annual billing.");
  }
  const country = String(i.input.billingCountry ?? "").trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new AppError(400, "invalid_plan", "Choose a billing country.");
  }
  // A billing country of India is always charged in INR, whatever the toggle says.
  const currency: Currency = country === "IN" ? "INR" : i.input.currency;
  if (currency !== "INR" && currency !== "USD") {
    throw new AppError(400, "invalid_plan", "Choose INR or USD.");
  }
  const interval: BillingInterval = i.input.interval;
  const price: PriceBreakdown = priceFor(selection, currency, interval, i.env);
  const mode: BillingMode = billingModeFor(price);

  const cfg = requireConfig(i.env);
  await assertPurchasesOpen(admin);

  if (
    account.status === "active" ||
    account.status === "past_due" ||
    account.status === "halted" ||
    account.status === "comped"
  ) {
    throw alreadySubscribedError();
  }

  const billingName =
    typeof i.input.billingName === "string" && i.input.billingName.trim().length > 0
      ? i.input.billingName.trim().slice(0, 200)
      : null;
  const gstin =
    typeof i.input.gstin === "string" && i.input.gstin.trim().length > 0
      ? i.input.gstin.trim().toUpperCase()
      : null;
  const billingEmail = i.email ?? account.billingEmail ?? null;
  await store.update(account.id, {
    billing_name: billingName ?? account.billingName,
    billing_country: country,
    gstin: gstin ?? account.gstin,
    billing_email: billingEmail,
  });

  const prefill = {
    email: billingEmail,
    name: billingName ?? account.billingName ?? null,
  };
  const client = clientFor(cfg, i.razorpay);

  if (mode === "subscription") {
    const subscriptions = await listSubscriptionRows(admin, account.id);
    const reusable = subscriptions.find(
      (row) =>
        row.status === "created" &&
        row.providerSubscriptionId.length > 0 &&
        row.quantity === price.units &&
        row.brands === selection.brands &&
        row.credits === selection.credits &&
        row.currency === currency &&
        isFresh(row.createdAt, now)
    );
    if (reusable) {
      return {
        kind: "subscription",
        keyId: cfg.keyId,
        subscriptionId: reusable.providerSubscriptionId,
        amountMinor: price.totalMinor,
        currency,
        name: CHECKOUT_NAME,
        description: planDescription(selection, interval),
        prefill,
      };
    }
    const blocking = subscriptions.filter((row) => isActiveSubscriptionStatus(row.status));
    if (blocking.length > 0) throw alreadySubscribedError();

    // Abandoned unpaid subscriptions older than the reuse window would
    // otherwise linger as live provider objects; cancel them best-effort.
    for (const stale of subscriptions) {
      if (stale.status !== "created" || !stale.providerSubscriptionId) continue;
      try {
        await client.cancelSubscription(stale.providerSubscriptionId, { cancel_at_cycle_end: 1 });
      } catch (err) {
        void err; // local row is retired below even if the provider link already expired
      }
      await updateSubscriptionRow(admin, stale.id, { status: "cancelled" });
    }

    const providerPlanId = await ensureProviderPlan(admin, client, {
      currency,
      unitAmountMinor: price.unitTotalMinor,
    });
    const rzpSub = await client.createSubscription({
      plan_id: providerPlanId,
      total_count: 120,
      quantity: price.units,
      customer_notify: 1,
      notes: {
        account_id: account.id,
        brands: String(selection.brands),
        credits: String(selection.credits),
      },
    });
    if (!rzpSub || typeof rzpSub.id !== "string" || rzpSub.id.length === 0) {
      throw new AppError(
        502,
        "payment_provider_error",
        "The payment provider did not respond. Please try again later."
      );
    }
    const inserted = await admin.from("billing_subscriptions").insert({
      account_id: account.id,
      provider_subscription_id: rzpSub.id,
      provider_plan_id: providerPlanId,
      quantity: price.units,
      brands: selection.brands,
      credits: selection.credits,
      currency,
      status: mapSubscriptionStatus(rzpSub.status),
      payment_method: rzpSub.payment_method ?? null,
      short_url: rzpSub.short_url ?? null,
      current_start: unixToIso(rzpSub.current_start),
      current_end: unixToIso(rzpSub.current_end),
      charge_at: unixToIso(rzpSub.charge_at),
      start_at: unixToIso(rzpSub.start_at),
    });
    if (inserted.error) throw billingUnavailable(inserted.error);

    return {
      kind: "subscription",
      keyId: cfg.keyId,
      subscriptionId: rzpSub.id,
      amountMinor: price.totalMinor,
      currency,
      name: CHECKOUT_NAME,
      description: planDescription(selection, interval),
      prefill,
    };
  }

  const orderCheckout = await createOrReuseOrder(admin, client, cfg, {
    now,
    accountId: account.id,
    kind: "first_period",
    amountMinor: price.totalMinor,
    taxMinor: price.taxMinor,
    currency,
    apply: { brands: selection.brands, credits: selection.credits, interval, currency },
    idempotencyKey: `first_period:${i.input.idempotencyKey}`,
    matchesReuse: (apply) =>
      apply.brands === selection.brands &&
      apply.credits === selection.credits &&
      apply.interval === interval &&
      apply.currency === currency,
    description: planDescription(selection, interval),
    prefill,
  });
  return orderCheckout;
}

// ---------------------------------------------------------------------------
// Confirm checkout
// ---------------------------------------------------------------------------

export async function confirmCheckout(
  admin: SupabaseClient,
  i: {
    userId: string;
    brandKey: string;
    payload:
      | { kind: "subscription"; subscriptionId: string; paymentId: string; signature: string }
      | { kind: "order"; orderId: string; paymentId: string; signature: string };
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
    syncSpendLimits?: SyncSpendLimitsFn;
    notify?: BillingNotifyDeps;
  }
): Promise<BillingOverview> {
  const store = await resolveAccountStore(admin, i.store);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId });

  const cfg = requireConfig(i.env);

  if (i.payload.kind === "subscription") {
    const ok = verifySubscriptionPayment({
      paymentId: i.payload.paymentId,
      subscriptionId: i.payload.subscriptionId,
      signature: i.payload.signature,
      keySecret: cfg.keySecret,
    });
    if (!ok) {
      throw new AppError(
        400,
        "invalid_signature",
        "We could not verify this payment. Please try again."
      );
    }
  } else {
    const ok = verifyOrderPayment({
      orderId: i.payload.orderId,
      paymentId: i.payload.paymentId,
      signature: i.payload.signature,
      keySecret: cfg.keySecret,
    });
    if (!ok) {
      throw new AppError(
        400,
        "invalid_signature",
        "We could not verify this payment. Please try again."
      );
    }
  }

  const client = clientFor(cfg, i.razorpay);
  const payment = await client.fetchPayment(i.payload.paymentId);

  if (i.payload.kind === "subscription") {
    const row = await findSubscriptionRow(admin, i.payload.subscriptionId);
    if (!row || row.accountId !== account.id) {
      throw new AppError(
        404,
        "payment_not_found",
        "This payment could not be matched to your workspace."
      );
    }
    if (payment.subscription_id && payment.subscription_id !== i.payload.subscriptionId) {
      throw new AppError(409, "payment_mismatch", "The payment does not match this checkout.");
    }
    const subscription = await client.fetchSubscription(i.payload.subscriptionId);
    await applyCapturedPayment(admin, {
      accountId: account.id,
      payment,
      subscription,
      env: i.env,
      razorpay: client,
      store,
      now: i.now,
      syncSpendLimits: i.syncSpendLimits,
      notify: i.notify,
    });
  } else {
    const order = await findOrderRowByProviderId(admin, i.payload.orderId);
    if (!order || order.accountId !== account.id) {
      throw new AppError(
        404,
        "payment_not_found",
        "This payment could not be matched to your workspace."
      );
    }
    if (payment.order_id && payment.order_id !== i.payload.orderId) {
      throw new AppError(409, "payment_mismatch", "The payment does not match this checkout.");
    }
    await applyCapturedPayment(admin, {
      accountId: account.id,
      payment,
      env: i.env,
      razorpay: client,
      store,
      now: i.now,
      syncSpendLimits: i.syncSpendLimits,
      notify: i.notify,
    });
  }

  const role = await loadWorkspaceRole(admin, i.userId, i.brandKey, "owner");
  return getOverview(admin, {
    userId: i.userId,
    email: null,
    brandKey: i.brandKey,
    role,
    env: i.env,
    store,
    now: i.now,
  });
}

// ---------------------------------------------------------------------------
// Captured payment application
// ---------------------------------------------------------------------------

function priceTaxMinor(
  selection: PlanSelection,
  currency: Currency,
  interval: BillingInterval,
  env: Record<string, string | undefined>
): number {
  try {
    return priceFor(selection, currency, interval, env).taxMinor;
  } catch (err) {
    if (err instanceof AppError) return 0;
    throw err;
  }
}

async function fetchSubscriptionSafe(
  client: RazorpayClient | null,
  subscriptionId: string
): Promise<RzpSubscription | null> {
  if (!client) return null;
  try {
    return await client.fetchSubscription(subscriptionId);
  } catch (err) {
    if (err instanceof AppError) return null;
    throw err;
  }
}

export async function applyCapturedPayment(
  admin: SupabaseClient,
  i: {
    accountId?: string;
    payment: RzpPayment;
    subscription?: RzpSubscription | null;
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
    syncSpendLimits?: SyncSpendLimitsFn;
    notify?: BillingNotifyDeps;
    /** Local billing_orders.id, used when a payment link has no Razorpay order id. */
    orderId?: string;
  }
): Promise<void> {
  const payment = i.payment;
  if (!payment || typeof payment.id !== "string" || payment.id.length === 0) {
    throw new AppError(400, "payment_unmatched", "This payment could not be matched to your account.");
  }
  if (payment.status === "failed") {
    throw new AppError(409, "payment_failed", "The payment did not complete.");
  }
  if (payment.status !== "captured" && payment.captured !== true) {
    throw new AppError(409, "payment_not_captured", "The payment is not complete yet.");
  }

  const store = await resolveAccountStore(admin, i.store);
  const now = resolveNow(i.now);
  const cfg = razorpayConfig(i.env);
  const client = i.razorpay ?? (cfg ? createRazorpayClient(cfg) : null);

  const subscriptionId = payment.subscription_id ?? i.subscription?.id ?? null;
  if (subscriptionId) {
    const row = await findSubscriptionRow(admin, subscriptionId);
    if (!row) {
      throw new AppError(
        404,
        "payment_unmatched",
        "This payment could not be matched to your account."
      );
    }
    if (i.accountId && row.accountId !== i.accountId) {
      throw new AppError(409, "payment_mismatch", "The payment does not match this subscription.");
    }
    if (payment.currency && payment.currency !== row.currency) {
      throw new AppError(409, "payment_mismatch", "The payment does not match this subscription.");
    }

    let entity: RzpSubscription | null = i.subscription ?? null;
    if (!entity) entity = await fetchSubscriptionSafe(client, subscriptionId);
    let periodStart = unixToIso(entity?.current_start) ?? row.currentStart;
    let periodEnd = unixToIso(entity?.current_end) ?? row.currentEnd;
    if (!periodStart || !periodEnd) {
      const fetched = entity ? null : await fetchSubscriptionSafe(client, subscriptionId);
      if (fetched) {
        entity = fetched;
        periodStart = unixToIso(fetched.current_start) ?? periodStart;
        periodEnd = unixToIso(fetched.current_end) ?? periodEnd;
      }
    }
    if (!periodStart) periodStart = now.toISOString();
    if (!periodEnd) periodEnd = addMonthsUtc(new Date(periodStart), 1).toISOString();

    const taxMinor = priceTaxMinor(
      { brands: row.brands, credits: row.credits },
      row.currency,
      "month",
      i.env
    );
    const rpc = await admin.rpc("billing_apply_subscription_charge", {
      p_provider_subscription_id: subscriptionId,
      p_payment_id: payment.id,
      p_amount_minor: payment.amount,
      p_tax_minor: taxMinor,
      p_currency: payment.currency,
      p_method: payment.method ?? null,
      p_period_start: periodStart,
      p_period_end: periodEnd,
    });
    if (rpc.error) throw billingUnavailable(rpc.error);
    const result = rawObj(rpc.data);
    if (result.stale === true) {
      // Out-of-order subscription charge: the payment is recorded, but the
      // account's newer period/selection must not be regressed by this event.
      return;
    }
    const accountId =
      rawStr(result.account_id) && rawStr(result.account_id)!.length > 0
        ? (rawStr(result.account_id) as string)
        : row.accountId;

    if (entity) {
      const patch = subscriptionPatchFromEntity(entity, payment);
      await updateSubscriptionRow(admin, row.id, patch);
    } else if (typeof payment.method === "string" && payment.method.length > 0) {
      await updateSubscriptionRow(admin, row.id, { payment_method: payment.method });
    }

    const account = await store.get(accountId);
    if (account && account.reauthSubscriptionId === subscriptionId) {
      await store.update(accountId, { reauth_subscription_id: null });
    }

    await syncSpendLimitsFor(admin, accountId, i.env, i.syncSpendLimits);
    return;
  }

  // Order payment (first period, renewal, upgrade or top-up).
  let order: OrderRow | null = null;
  if (i.orderId) order = await findOrderRowById(admin, i.orderId);
  if (!order && payment.order_id) order = await findOrderRowByProviderId(admin, payment.order_id);
  if (!order && payment.notes && typeof payment.notes.order_id === "string") {
    order = await findOrderRowById(admin, payment.notes.order_id);
  }
  if (!order) {
    throw new AppError(
      404,
      "payment_unmatched",
      "This payment could not be matched to your account."
    );
  }
  if (i.accountId && order.accountId !== i.accountId) {
    throw new AppError(409, "payment_mismatch", "The payment does not match this order.");
  }
  if (payment.currency && payment.currency !== order.currency) {
    throw new AppError(409, "payment_mismatch", "The payment does not match this order.");
  }
  if (typeof payment.amount === "number" && payment.amount !== order.amountMinor) {
    throw new AppError(409, "payment_mismatch", "The payment does not match this order.");
  }

  const rpc = await admin.rpc("billing_apply_order_paid", {
    p_order: order.id,
    p_payment_id: payment.id,
    p_method: payment.method ?? null,
  });
  if (rpc.error) throw billingUnavailable(rpc.error);
  const result = rawObj(rpc.data);
  if (result.deferred === true) {
    // Early invoice renewal: the order is paid and applied by
    // billing_apply_due_renewals when the current period ends.
    return;
  }
  const duplicate = result.duplicate === true;
  const accountId =
    rawStr(result.account_id) && rawStr(result.account_id)!.length > 0
      ? (rawStr(result.account_id) as string)
      : order.accountId;
  const kind =
    result.kind === "first_period" ||
    result.kind === "renewal" ||
    result.kind === "upgrade" ||
    result.kind === "topup"
      ? result.kind
      : order.kind;

  if (kind === "upgrade") {
    const upgraded = await store.get(accountId);
    if (
      upgraded &&
      (upgraded.pendingBrands !== null ||
        upgraded.pendingCredits !== null ||
        upgraded.pendingEffectiveAt !== null)
    ) {
      await store.update(accountId, {
        pending_brands: null,
        pending_credits: null,
        pending_effective_at: null,
      });
    }
    // Re-run on duplicate deliveries too: scheduleRenewalQuantity is
    // idempotent, so a failed provider PATCH is retried by the next
    // webhook/confirm for the same payment.
    await scheduleRenewalQuantity(admin, {
      accountId,
      env: i.env,
      razorpay: i.razorpay,
      store,
      now,
    });
  }

  await syncSpendLimitsFor(admin, accountId, i.env, i.syncSpendLimits);
}

// ---------------------------------------------------------------------------
// Renewal quantity scheduling (AC-20)
// ---------------------------------------------------------------------------

export async function scheduleRenewalQuantity(
  admin: SupabaseClient,
  i: {
    accountId: string;
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<void> {
  const store = await resolveAccountStore(admin, i.store);
  const account = await store.get(i.accountId);
  if (!account) return;

  const subscriptions = await listSubscriptionRows(admin, account.id);
  const base = subscriptions.find((row) => isActiveSubscriptionStatus(row.status));
  if (!base) return; // invoice mode (or no live subscription): renewal is built by the job

  const hasPending =
    account.pendingEffectiveAt !== null &&
    account.pendingBrands !== null &&
    account.pendingCredits !== null;
  const target: PlanSelection = hasPending
    ? { brands: account.pendingBrands as number, credits: account.pendingCredits as number }
    : { brands: account.brands, credits: account.creditsPerMonth };
  const validated = validateSelection(target);
  const targetQuantity = unitsFor(validated);

  if (
    base.quantity === targetQuantity &&
    base.brands === validated.brands &&
    base.credits === validated.credits
  ) {
    return;
  }

  if (base.paymentMethod === "card") {
    if (
      base.quantity === targetQuantity &&
      (base.brands !== validated.brands || base.credits !== validated.credits)
    ) {
      await updateSubscriptionRow(admin, base.id, {
        brands: validated.brands,
        credits: validated.credits,
      });
      return;
    }
    const cfg = requireConfig(i.env);
    const client = clientFor(cfg, i.razorpay);
    const updated = await client.updateSubscription(base.providerSubscriptionId, {
      quantity: targetQuantity,
      schedule_change_at: "cycle_end",
    });
    const patch: Record<string, unknown> = {
      quantity: targetQuantity,
      brands: validated.brands,
      credits: validated.credits,
    };
    if (updated && typeof updated.status === "string") {
      patch.status = mapSubscriptionStatus(updated.status);
    }
    await updateSubscriptionRow(admin, base.id, patch);
    return;
  }

  // UPI / e-mandate cannot be PATCHed: create a replacement subscription that
  // starts when the current period ends; the customer authorises it, and the
  // old subscription is cancelled at cycle end once the replacement is live.
  const cfg = requireConfig(i.env);
  const client = clientFor(cfg, i.razorpay);

  const reauth =
    subscriptions.find(
      (row) =>
        row.id !== base.id &&
        (row.providerSubscriptionId === account.reauthSubscriptionId ||
          row.replacesId === base.id) &&
        (row.status === "created" ||
          row.status === "authenticated" ||
          row.status === "pending" ||
          row.status === "active"),
    ) ?? null;
  if (
    reauth &&
    reauth.quantity === targetQuantity &&
    reauth.brands === validated.brands &&
    reauth.credits === validated.credits
  ) {
    return;
  }
  if (
    reauth &&
    (reauth.status === "created" ||
      reauth.status === "authenticated" ||
      reauth.status === "pending")
  ) {
    await client.cancelSubscription(reauth.providerSubscriptionId, { cancel_at_cycle_end: 1 });
    await updateSubscriptionRow(admin, reauth.id, { status: "cancelled" });
  }

  const endIso = base.currentEnd ?? account.currentPeriodEnd;
  const endDate = parseIso(endIso);
  if (!endDate) {
    throw new AppError(
      409,
      "no_active_period",
      "This plan has no active billing period yet."
    );
  }
  const startAt = Math.floor(endDate.getTime() / 1000);
  const created = await client.createSubscription({
    plan_id: base.providerPlanId,
    total_count: 120,
    quantity: targetQuantity,
    customer_notify: 1,
    notes: {
      account_id: account.id,
      brands: String(validated.brands),
      credits: String(validated.credits),
    },
    start_at: startAt,
  });
  if (!created || typeof created.id !== "string" || created.id.length === 0) {
    throw new AppError(
      502,
      "payment_provider_error",
      "The payment provider did not respond. Please try again later."
    );
  }
  const inserted = await admin.from("billing_subscriptions").insert({
    account_id: account.id,
    provider_subscription_id: created.id,
    provider_plan_id: base.providerPlanId,
    quantity: targetQuantity,
    brands: validated.brands,
    credits: validated.credits,
    currency: account.currency ?? base.currency,
    status: mapSubscriptionStatus(created.status),
    payment_method: created.payment_method ?? null,
    short_url: created.short_url ?? null,
    current_start: unixToIso(created.current_start),
    current_end: unixToIso(created.current_end),
    charge_at: unixToIso(created.charge_at),
    start_at: unixToIso(created.start_at) ?? endDate.toISOString(),
    replaces_id: base.id,
    cancel_at_cycle_end: false,
  });
  if (inserted.error) throw billingUnavailable(inserted.error);
  await store.update(account.id, { reauth_subscription_id: created.id });
}

// ---------------------------------------------------------------------------
// Change plan (upgrade / downgrade)
// ---------------------------------------------------------------------------

export async function changePlan(
  admin: SupabaseClient,
  i: {
    userId: string;
    email: string | null;
    brandKey: string;
    input: { brands: number; credits: number; idempotencyKey: string };
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<{
  checkout: CheckoutOptions | null;
  scheduled: { brands: number; credits: number; effectiveAt: string } | null;
}> {
  const store = await resolveAccountStore(admin, i.store);
  const now = resolveNow(i.now);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId, email: i.email });

  const selection = validateSelection({ brands: i.input.brands, credits: i.input.credits });
  const currency = account.currency;
  const interval = account.interval;
  if (
    !currency ||
    !interval ||
    (account.status !== "active" && account.status !== "past_due")
  ) {
    throw new AppError(409, "no_active_plan", "Start a plan before changing it.");
  }
  if (account.brands === selection.brands && account.creditsPerMonth === selection.credits) {
    return { checkout: null, scheduled: null };
  }

  const oldSelection = validateSelection({
    brands: account.brands,
    credits: account.creditsPerMonth,
  });
  const oldPrice = priceFor(oldSelection, currency, interval, i.env);
  const newPrice = priceFor(selection, currency, interval, i.env);

  // Downgrades (and any change that does not raise the price) take effect at renewal.
  if (newPrice.totalMinor <= oldPrice.totalMinor) {
    const effectiveAt = account.currentPeriodEnd;
    if (!effectiveAt) {
      throw new AppError(409, "no_active_period", "This plan has no active billing period yet.");
    }
    if (account.billingMode === "subscription" && !razorpayConfig(i.env)) {
      requireConfig(i.env);
    }
    await store.update(account.id, {
      pending_brands: selection.brands,
      pending_credits: selection.credits,
      pending_effective_at: effectiveAt,
    });
    await scheduleRenewalQuantity(admin, {
      accountId: account.id,
      env: i.env,
      razorpay: i.razorpay,
      store,
      now,
    });
    return {
      checkout: null,
      scheduled: { brands: selection.brands, credits: selection.credits, effectiveAt },
    };
  }

  const periodStart = parseIso(account.currentPeriodStart);
  const periodEnd = parseIso(account.currentPeriodEnd);
  if (!periodStart || !periodEnd) {
    throw new AppError(409, "no_active_period", "This plan has no active billing period yet.");
  }
  const amountMinor = prorateMinor({
    oldTotalMinor: oldPrice.totalMinor,
    newTotalMinor: newPrice.totalMinor,
    periodStart,
    periodEnd,
    now,
  });
  const extraCredits = proratedCredits({
    oldCredits: oldSelection.credits,
    newCredits: selection.credits,
    periodStart,
    periodEnd,
    now,
  });
  const taxMinor = prorateMinor({
    oldTotalMinor: oldPrice.taxMinor,
    newTotalMinor: newPrice.taxMinor,
    periodStart,
    periodEnd,
    now,
  });

  if (amountMinor <= 0) {
    // Nothing left to charge before renewal: schedule the change for renewal.
    const effectiveAt = account.currentPeriodEnd as string;
    if (account.billingMode === "subscription" && !razorpayConfig(i.env)) {
      requireConfig(i.env);
    }
    await store.update(account.id, {
      pending_brands: selection.brands,
      pending_credits: selection.credits,
      pending_effective_at: effectiveAt,
    });
    await scheduleRenewalQuantity(admin, {
      accountId: account.id,
      env: i.env,
      razorpay: i.razorpay,
      store,
      now,
    });
    return {
      checkout: null,
      scheduled: { brands: selection.brands, credits: selection.credits, effectiveAt },
    };
  }

  const cfg = requireConfig(i.env);
  await assertPurchasesOpen(admin);
  const client = clientFor(cfg, i.razorpay);
  const prefill = {
    email: i.email ?? account.billingEmail ?? null,
    name: account.billingName ?? null,
  };
  const description = `Upgrade to ${selection.brands} ${selection.brands === 1 ? "brand" : "brands"} · ${selection.credits} credits a month`;
  const upgradeApply = {
    brands: selection.brands,
    credits: selection.credits,
    extraCredits,
    priceMinor: newPrice.totalMinor,
    taxMinor: newPrice.taxMinor,
  };
  const checkout = await createOrReuseOrder(admin, client, cfg, {
    now,
    accountId: account.id,
    kind: "upgrade",
    amountMinor,
    taxMinor,
    currency,
    apply: upgradeApply,
    idempotencyKey: `upgrade:${i.input.idempotencyKey}`,
    matchesReuse: (apply) =>
      apply.brands === selection.brands &&
      apply.credits === selection.credits &&
      apply.extraCredits === extraCredits &&
      apply.priceMinor === newPrice.totalMinor &&
      apply.taxMinor === newPrice.taxMinor,
    description,
    prefill,
  });
  return { checkout, scheduled: null };
}

// ---------------------------------------------------------------------------
// Cancel plan
// ---------------------------------------------------------------------------

export async function cancelPlan(
  admin: SupabaseClient,
  i: {
    userId: string;
    brandKey: string;
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<BillingOverview> {
  const store = await resolveAccountStore(admin, i.store);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId });

  if (account.status === "trial" || account.status === "cancelled") {
    throw new AppError(409, "no_active_plan", "There is no active plan to cancel.");
  }

  const subscriptions = await listSubscriptionRows(admin, account.id);
  const cancellable = subscriptions.filter(
    (row) => isLiveSubscriptionStatus(row.status) && !row.cancelAtCycleEnd
  );
  // A complimentary plan is granted by an operator and has no billing period to
  // run out, so "cancel at period end" would mean nothing. Only a live paid
  // subscription still attached to a comped account can be cancelled.
  if (account.status === "comped" && cancellable.length === 0) {
    throw new AppError(
      409,
      "no_active_plan",
      "Your complimentary plan has no payment to cancel."
    );
  }
  if (cancellable.length > 0) {
    const cfg = requireConfig(i.env);
    const client = clientFor(cfg, i.razorpay);
    for (const row of cancellable) {
      const cancelled = await client.cancelSubscription(row.providerSubscriptionId, {
        cancel_at_cycle_end: 1,
      });
      const patch: Record<string, unknown> = { cancel_at_cycle_end: true };
      if (cancelled && typeof cancelled.status === "string") {
        patch.status = mapSubscriptionStatus(cancelled.status);
      }
      await updateSubscriptionRow(admin, row.id, patch);
    }
  }

  await store.update(account.id, {
    cancel_at_period_end: true,
    pending_brands: null,
    pending_credits: null,
    pending_effective_at: null,
    reauth_subscription_id: null,
  });

  const role = await loadWorkspaceRole(admin, i.userId, i.brandKey, "owner");
  return getOverview(admin, {
    userId: i.userId,
    email: null,
    brandKey: i.brandKey,
    role,
    env: i.env,
    store,
    now: i.now,
  });
}

// ---------------------------------------------------------------------------
// Top-up
// ---------------------------------------------------------------------------

export async function startTopup(
  admin: SupabaseClient,
  i: {
    userId: string;
    email: string | null;
    brandKey: string;
    blocks: number;
    idempotencyKey: string;
    env: Record<string, string | undefined>;
    razorpay?: RazorpayClient;
    store?: AccountStore;
    now?: NowInput;
  }
): Promise<CheckoutOptions> {
  const store = await resolveAccountStore(admin, i.store);
  const now = resolveNow(i.now);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId, email: i.email });

  const cfg = requireConfig(i.env);
  await assertPurchasesOpen(admin);

  const country = (account.billingCountry ?? "").toUpperCase();
  const currency: Currency =
    account.currency ?? (country === "IN" ? "INR" : "USD");
  const price = topupPrice(i.blocks, currency, i.env);
  const client = clientFor(cfg, i.razorpay);
  const prefill = {
    email: i.email ?? account.billingEmail ?? null,
    name: account.billingName ?? null,
  };
  const description = `${price.credits} credits · valid 12 months`;
  const checkout = await createOrReuseOrder(admin, client, cfg, {
    now,
    accountId: account.id,
    kind: "topup",
    amountMinor: price.totalMinor,
    taxMinor: price.taxMinor,
    currency,
    apply: { credits: price.credits },
    idempotencyKey: `topup:${i.idempotencyKey}`,
    matchesReuse: (apply) => apply.credits === price.credits,
    description,
    prefill,
  });
  return checkout;
}

// ---------------------------------------------------------------------------
// Active brand slots
// ---------------------------------------------------------------------------

export async function chooseBrands(
  admin: SupabaseClient,
  i: {
    userId: string;
    brandKey: string;
    activeBrandKeys: string[];
    env?: Record<string, string | undefined>;
    store?: AccountStore;
    now?: NowInput;
    syncSpendLimits?: SyncSpendLimitsFn;
  }
): Promise<BillingOverview> {
  const store = await resolveAccountStore(admin, i.store);
  const { account } = await loadAccountForBrand(admin, store, i.brandKey);
  await requireAccountOwner(admin, account, { userId: i.userId });

  const keys = Array.from(new Set(i.activeBrandKeys));
  const workspaces = await store.workspaces(account.id);
  const validKeys = new Set(workspaces.map((workspace) => workspace.brandKey));
  if (keys.some((key) => !validKeys.has(key))) {
    throw new AppError(400, "invalid_brands", "Choose workspaces from this account.");
  }
  if (keys.length > account.brands) {
    throw new AppError(
      400,
      "too_many_brands",
      `Your plan covers ${account.brands} active brand${account.brands === 1 ? "" : "s"}.`
    );
  }
  await store.chooseActiveBrands(account.id, keys);
  const env = i.env ?? process.env;
  await syncSpendLimitsFor(admin, account.id, env, i.syncSpendLimits);

  const role = await loadWorkspaceRole(admin, i.userId, i.brandKey, "owner");
  return getOverview(admin, {
    userId: i.userId,
    email: null,
    brandKey: i.brandKey,
    role,
    env,
    store,
    now: i.now,
  });
}
