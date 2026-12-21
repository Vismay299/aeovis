// F30 §6.2 / §6.5 — operator billing service.
//
// The operator page's data routes call these functions. The perimeter gates
// the `/api/ops/...` routes before a route runs, so nothing here authenticates the caller.
// No function returns a secret: `razorpay.mode` is derived from the key prefix
// and `razorpayConfigured` is just a boolean.

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import {
  createRazorpayClient,
  type RazorpayClient,
  type RzpSubscription,
} from "./razorpay/client.ts";
import { razorpayConfig } from "./razorpay/config.ts";
import {
  createAccountStore,
  type AccountStatus,
  type AccountStore,
  type BillingAccount,
} from "./accounts.ts";
import { syncSpendLimits } from "./spendLimits.ts";
import {
  assembleOpsFloat,
  computeAllocation,
  ownerEmailFor,
  readBillingControls,
  readLatestBalanceSnapshots,
  writeBillingControls,
  type AllocationRow,
  type BillingControls,
  type ControlsPatch,
  type FloatDeps,
  type OpsFloat,
} from "./float.ts";

const BILLING_UNAVAILABLE = "Billing is unavailable. Try again.";

export type OpsBillingPlan = {
  planKey: string;
  currency: string;
  unitAmountMinor: number;
};

export type OpsBilling = {
  razorpay: {
    configured: boolean;
    mode: "test" | "live" | null;
    webhookConfigured: boolean;
    lastWebhookAt: string | null;
    plans: OpsBillingPlan[];
  };
  controls: {
    purchasesPaused: boolean;
    autoPaused: boolean;
    pausedReason: string | null;
  };
  float: OpsFloat;
  totals: { payingAccounts: number; mrrUsd: number };
  accounts: AllocationRow[];
};

export type OpsDeps = {
  env?: Record<string, string | undefined>;
  now?: Date;
  store?: AccountStore;
  lookupEmail?: (userId: string) => Promise<string | null>;
  readControls?: FloatDeps["readControls"];
  writeControls?: FloatDeps["writeControls"];
  computeAllocationFn?: typeof computeAllocation;
  razorpayConfig?: typeof razorpayConfig;
  createRazorpayClient?: typeof createRazorpayClient;
  razorpay?: RazorpayClient | null;
  syncSpendLimits?: typeof syncSpendLimits;
  applyRemoteSubscription?: typeof applyRemoteSubscription;
  newRef?: () => string;
};

function trimmedEnv(
  env: Record<string, string | undefined>,
  name: string,
): string {
  const raw = env[name];
  return typeof raw === "string" ? raw.trim() : "";
}

function normalizeIso(value: unknown): string | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return new Date(value * 1000).toISOString();
  }
  if (typeof value === "string" && value.trim() !== "") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const ms = Number(trimmed) * 1000;
      if (Number.isFinite(ms)) return new Date(ms).toISOString();
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

export async function getOpsBilling(
  admin: SupabaseClient,
  env: Record<string, string | undefined> = process.env,
  deps: OpsDeps = {},
): Promise<OpsBilling> {
  const now = deps.now ?? new Date();
  const store = deps.store ?? createAccountStore(admin);

  const cfg = (deps.razorpayConfig ?? razorpayConfig)(env);
  const keyId = trimmedEnv(env, "RAZORPAY_KEY_ID");
  const mode: "test" | "live" | null =
    cfg?.mode ?? (keyId ? (keyId.startsWith("rzp_live_") ? "live" : "test") : null);
  const webhookConfigured = trimmedEnv(env, "RAZORPAY_WEBHOOK_SECRET").length > 0;

  const { data: planRows, error: plansError } = await admin
    .from("billing_provider_plans")
    .select("plan_key, currency, unit_amount_minor")
    .order("plan_key", { ascending: true });
  if (plansError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  const plans: OpsBillingPlan[] = (Array.isArray(planRows) ? planRows : []).map((raw) => {
    const row = (raw ?? {}) as Record<string, unknown>;
    const amount = Number(row.unit_amount_minor);
    return {
      planKey: typeof row.plan_key === "string" ? row.plan_key : "",
      currency: typeof row.currency === "string" ? row.currency : "",
      unitAmountMinor: Number.isFinite(amount) ? amount : 0,
    };
  });

  const { data: eventRows, error: eventsError } = await admin
    .from("billing_webhook_events")
    .select("received_at")
    .order("received_at", { ascending: false })
    .limit(1);
  if (eventsError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  const events = Array.isArray(eventRows) ? eventRows : eventRows ? [eventRows] : [];
  let lastWebhookMs: number | null = null;
  for (const raw of events) {
    const row = (raw ?? {}) as Record<string, unknown>;
    if (typeof row.received_at !== "string") continue;
    const ms = Date.parse(row.received_at);
    if (Number.isFinite(ms) && (lastWebhookMs === null || ms > lastWebhookMs)) {
      lastWebhookMs = ms;
    }
  }
  const lastWebhookAt =
    lastWebhookMs === null ? null : new Date(lastWebhookMs).toISOString();

  const controls = await (deps.readControls ?? readBillingControls)(admin);

  let allocation;
  try {
    allocation = await (deps.computeAllocationFn ?? computeAllocation)(
      admin,
      env,
      now,
      { store, lookupEmail: deps.lookupEmail },
    );
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }

  const snapshots = await readLatestBalanceSnapshots(admin);
  const { float } = assembleOpsFloat({
    balances: snapshots,
    committed: allocation.committed,
    env,
  });

  return {
    razorpay: {
      configured: cfg !== null,
      mode,
      webhookConfigured,
      lastWebhookAt,
      plans,
    },
    controls: {
      purchasesPaused: controls.purchasesPaused,
      autoPaused: controls.autoPaused,
      pausedReason: controls.pausedReason,
    },
    float,
    totals: allocation.totals,
    accounts: allocation.accounts,
  };
}

export async function setControls(
  admin: SupabaseClient,
  i: { purchasesPaused: boolean; reason?: string },
  deps: OpsDeps = {},
): Promise<{ controls: OpsBilling["controls"] }> {
  const purchasesPaused = i.purchasesPaused === true;
  const reason =
    typeof i.reason === "string" && i.reason.trim() !== ""
      ? i.reason.trim().slice(0, 300)
      : null;
  const patch: ControlsPatch = purchasesPaused
    ? {
        purchasesPaused: true,
        autoPaused: false,
        pausedReason: reason ?? "Paused by operator",
        updatedBy: "operator",
      }
    : {
        purchasesPaused: false,
        autoPaused: false,
        pausedReason: null,
        updatedBy: "operator",
      };
  const updated = await (deps.writeControls ?? writeBillingControls)(admin, patch);
  return {
    controls: {
      purchasesPaused: updated.purchasesPaused,
      autoPaused: updated.autoPaused,
      pausedReason: updated.pausedReason,
    },
  };
}

async function requireAccount(
  store: AccountStore,
  accountId: string,
): Promise<BillingAccount> {
  const account = await store.get(accountId);
  if (!account) {
    throw new AppError(404, "account_not_found", "Billing account not found.");
  }
  return account;
}

export async function grantCredits(
  admin: SupabaseClient,
  i: { accountId: string; delta: number; note: string },
  deps: OpsDeps = {},
): Promise<{ available: number }> {
  const store = deps.store ?? createAccountStore(admin);
  await requireAccount(store, i.accountId);
  const newRef = deps.newRef ?? (() => `ops:${randomUUID()}`);
  const result = await store.adjust({
    accountId: i.accountId,
    delta: i.delta,
    note: i.note,
    ref: newRef(),
  });
  return { available: result.available };
}

export async function setComp(
  admin: SupabaseClient,
  i: {
    accountId: string;
    status: "comped" | "exempt" | "trial";
    brands?: number;
    creditsPerMonth?: number;
    note: string;
  },
  deps: OpsDeps = {},
): Promise<{ account: BillingAccount }> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? new Date();
  const store = deps.store ?? createAccountStore(admin);
  const account = await requireAccount(store, i.accountId);

  const patch: Record<string, unknown> = {
    status: i.status,
    comp_note: i.note,
  };
  if (i.brands !== undefined) patch.brands = i.brands;
  if (i.creditsPerMonth !== undefined) patch.credits_per_month = i.creditsPerMonth;
  if (i.status === "comped") {
    const credits = i.creditsPerMonth ?? account.creditsPerMonth;
    if (credits > 0 && account.nextGrantAt === null) {
      patch.next_grant_at = now.toISOString();
    }
  }
  await store.update(i.accountId, patch);

  if (i.brands !== undefined) {
    await store.setSlotStates(i.accountId);
  }
  if (i.status !== "exempt") {
    await (deps.syncSpendLimits ?? syncSpendLimits)(admin, i.accountId, env);
  }

  const updated = await store.get(i.accountId);
  return { account: updated ?? account };
}

// ---------------------------------------------------------------------------
// Applying a remote Razorpay subscription (shared by reconcile and resync)
// ---------------------------------------------------------------------------

export type LocalSubscriptionRow = {
  id: string;
  account_id: string;
  provider_subscription_id: string;
  provider_plan_id?: string | null;
  status: string;
  payment_method?: string | null;
  short_url?: string | null;
  current_start?: string | null;
  current_end?: string | null;
  charge_at?: string | null;
  start_at?: string | null;
  cancel_at_cycle_end?: boolean | null;
  created_at?: string | null;
  updated_at?: string | null;
};

const SUBSCRIPTION_STATUSES = new Set([
  "created",
  "authenticated",
  "active",
  "pending",
  "halted",
  "cancelled",
  "completed",
  "expired",
  "paused",
]);

export type ApplySubscriptionDeps = {
  store?: AccountStore;
  syncSpendLimits?: typeof syncSpendLimits;
};

export async function applyRemoteSubscription(
  admin: SupabaseClient,
  i: {
    subscription: LocalSubscriptionRow;
    remote: RzpSubscription;
    env?: Record<string, string | undefined>;
    now?: Date;
  },
  deps: ApplySubscriptionDeps = {},
): Promise<{ updated: boolean; accountStatusChanged: boolean }> {
  const env = i.env ?? process.env;
  const now = i.now ?? new Date();
  const remoteStatus = typeof i.remote.status === "string" ? i.remote.status : "";
  if (!SUBSCRIPTION_STATUSES.has(remoteStatus)) {
    return { updated: false, accountStatusChanged: false };
  }

  const patch: Record<string, unknown> = {
    status: remoteStatus,
    updated_at: now.toISOString(),
  };
  if (typeof i.remote.payment_method === "string" && i.remote.payment_method !== "") {
    patch.payment_method = i.remote.payment_method;
  }
  if (typeof i.remote.short_url === "string" && i.remote.short_url !== "") {
    patch.short_url = i.remote.short_url;
  }
  const currentStart = normalizeIso(i.remote.current_start);
  if (currentStart) patch.current_start = currentStart;
  const currentEnd = normalizeIso(i.remote.current_end);
  if (currentEnd) patch.current_end = currentEnd;
  const chargeAt = normalizeIso(i.remote.charge_at);
  if (chargeAt) patch.charge_at = chargeAt;
  const startAt = normalizeIso(i.remote.start_at);
  if (startAt) patch.start_at = startAt;
  if (typeof i.remote.cancel_at_cycle_end === "boolean") {
    patch.cancel_at_cycle_end = i.remote.cancel_at_cycle_end;
  }

  const { error: updateError } = await admin
    .from("billing_subscriptions")
    .update(patch)
    .eq("id", i.subscription.id);
  if (updateError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }

  // Only the newest subscription drives the account's status, and an ended or
  // halted row only moves the account when no other live subscription remains
  // (mirrors the webhook's handleSubscriptionEnded).
  const { data: allRows, error: allError } = await admin
    .from("billing_subscriptions")
    .select("id, status, created_at")
    .eq("account_id", i.subscription.account_id)
    .order("created_at", { ascending: false });
  if (allError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  const rows = (Array.isArray(allRows) ? allRows : allRows ? [allRows] : []) as Array<
    Record<string, unknown>
  >;
  const newestId = rows.length > 0 && typeof rows[0].id === "string" ? rows[0].id : null;
  if (newestId && newestId !== i.subscription.id) {
    return { updated: true, accountStatusChanged: false };
  }
  const othersLive = rows.some((row) => {
    if (row.id === i.subscription.id) return false;
    if (typeof row.status !== "string") return false;
    return row.status !== "cancelled" && row.status !== "completed" && row.status !== "expired";
  });

  const store = deps.store ?? createAccountStore(admin);
  const account = await store.get(i.subscription.account_id);
  if (!account || account.status === "exempt") {
    return { updated: true, accountStatusChanged: false };
  }

  let nextStatus: AccountStatus | null = null;
  if (remoteStatus === "active") {
    if (
      account.status === "trial" ||
      account.status === "past_due" ||
      account.status === "halted"
    ) {
      nextStatus = "active";
    }
  } else if (remoteStatus === "pending") {
    if (account.status === "active" && !othersLive) nextStatus = "past_due";
  } else if (remoteStatus === "halted") {
    if (
      (account.status === "active" ||
        account.status === "past_due" ||
        account.status === "trial") &&
      !othersLive
    ) {
      nextStatus = "halted";
    }
  } else if (
    remoteStatus === "cancelled" ||
    remoteStatus === "expired" ||
    remoteStatus === "completed"
  ) {
    if (
      (account.status === "active" ||
        account.status === "past_due" ||
        account.status === "halted") &&
      !othersLive
    ) {
      nextStatus = "cancelled";
    }
  }

  const clearReauth = account.reauthSubscriptionId === i.subscription.provider_subscription_id;
  if (!nextStatus || nextStatus === account.status) {
    if (clearReauth) await store.update(account.id, { reauth_subscription_id: null });
    return { updated: true, accountStatusChanged: false };
  }
  await store.update(account.id, {
    status: nextStatus,
    ...(clearReauth ? { reauth_subscription_id: null } : {}),
  });
  await (deps.syncSpendLimits ?? syncSpendLimits)(admin, account.id, env);
  return { updated: true, accountStatusChanged: true };
}

export async function resyncAccount(
  admin: SupabaseClient,
  i: { accountId: string },
  deps: OpsDeps = {},
): Promise<{ account: BillingAccount }> {
  const env = deps.env ?? process.env;
  const store = deps.store ?? createAccountStore(admin);
  const account = await requireAccount(store, i.accountId);

  const cfg = (deps.razorpayConfig ?? razorpayConfig)(env);
  const client =
    deps.razorpay ??
    (cfg ? (deps.createRazorpayClient ?? createRazorpayClient)(cfg) : null);
  if (!client) {
    throw new AppError(503, "billing_not_configured", "Billing is not configured.");
  }

  const { data: subRow, error: subError } = await admin
    .from("billing_subscriptions")
    .select("*")
    .eq("account_id", account.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (subError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  if (!subRow) {
    throw new AppError(
      409,
      "no_subscription",
      "This account has no subscription to resync.",
    );
  }
  const subscription = subRow as LocalSubscriptionRow;
  const remote = await client.fetchSubscription(subscription.provider_subscription_id);
  await (deps.applyRemoteSubscription ?? applyRemoteSubscription)(
    admin,
    { subscription, remote, env, now: deps.now ?? new Date() },
    { store, syncSpendLimits: deps.syncSpendLimits },
  );
  const updated = await store.get(account.id);
  return { account: updated ?? account };
}
