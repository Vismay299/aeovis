import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/appError.ts";
import { addMonthsUtc, priceFor, type Currency } from "../../shared/billing/plans.ts";
import type { AccountStore, BillingAccount, CreditBalance } from "./accounts.ts";
import {
  applyCapturedPayment,
  cancelPlan,
  changePlan,
  chooseBrands,
  confirmCheckout,
  getBillingUsage,
  getOverview,
  scheduleRenewalQuantity,
  startCheckout,
  startTopup,
  subscriptionPatchFromEntity,
} from "./lifecycle.ts";
import { renewalDueAmount } from "./notify.ts";
import type { RazorpayClient, RzpCreateSubscriptionInput, RzpPayment, RzpSubscription } from "./razorpay/client.ts";

function fixture<T = Record<string, unknown>>(name: string): T {
  const url = new URL(`../../../tests/fixtures/f30/razorpay/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as T;
}

const ENV = {
  RAZORPAY_KEY_ID: "rzp_test_EXAMPLE_KEY",
  RAZORPAY_KEY_SECRET: "rzp_test_EXAMPLE_SECRET",
  RAZORPAY_WEBHOOK_SECRET: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
};
const NOW = new Date("2026-12-21T00:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const PERIOD_START = "2026-12-01T00:00:00.000Z";
const PERIOD_END = "2026-12-31T00:00:00.000Z";
const MID_PERIOD = new Date("2026-12-16T00:00:00.000Z");

type Row = Record<string, unknown>;

function hmac(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message, "utf8").digest("hex");
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function toAccount(row: Row): BillingAccount {
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  const num = (v: unknown, fallback = 0) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  const numOrNull = (v: unknown) => (v === null || v === undefined ? null : num(v));
  return {
    id: String(row.id ?? ""),
    ownerUserId: String(row.owner_user_id ?? ""),
    status: String(row.status ?? "trial") as BillingAccount["status"],
    billingMode: (row.billing_mode as BillingAccount["billingMode"]) ?? null,
    currency: (row.currency as Currency | null) ?? null,
    interval: (row.billing_interval as BillingAccount["interval"]) ?? null,
    brands: num(row.brands, 1),
    creditsPerMonth: num(row.credits_per_month, 0),
    priceMinor: numOrNull(row.price_minor),
    taxMinor: numOrNull(row.tax_minor),
    currentPeriodStart: str(row.current_period_start),
    currentPeriodEnd: str(row.current_period_end),
    nextGrantAt: str(row.next_grant_at),
    pendingBrands: numOrNull(row.pending_brands),
    pendingCredits: numOrNull(row.pending_credits),
    pendingEffectiveAt: str(row.pending_effective_at),
    reauthSubscriptionId: str(row.reauth_subscription_id),
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    trialScanUsed: row.trial_scan_used === true,
    billingEmail: str(row.billing_email),
    billingName: str(row.billing_name),
    billingCountry: str(row.billing_country),
    gstin: str(row.gstin),
    compNote: str(row.comp_note),
    creditsLowNotifiedAt: str(row.credits_low_notified_at),
    createdAt: str(row.created_at) ?? "",
    updatedAt: str(row.updated_at) ?? "",
  };
}

function createHarness() {
  let seq = 0;
  const nextId = (prefix: string) => `${prefix}_${++seq}`;
  const clock = { iso: NOW_ISO };
  const tables: Record<string, Row[]> = {
    billing_accounts: [],
    billing_account_workspaces: [],
    billing_subscriptions: [],
    billing_orders: [],
    billing_payments: [],
    billing_webhook_events: [],
    billing_controls: [
      {
        id: true,
        purchases_paused: false,
        auto_paused: false,
        paused_reason: null,
      },
    ],
    billing_provider_plans: [],
    customer_brand_memberships: [],
  };
  const users = new Map<string, string>([["user_owner", "owner@acme.example"]]);
  const brandNames = new Map<string, string>();
  const accountForBrand = new Map<string, string>();
  const balances = new Map<string, CreditBalance>();
  const usageByAccount = new Map<string, Array<{ action: string; credits: number }>>();
  const recentByAccount = new Map<
    string,
    Array<{
      kind: string;
      credits: number;
      availableDelta: number;
      action: string | null;
      brandKey: string | null;
      note: string | null;
      createdAt: string;
    }>
  >();
  const rpcCalls: Array<{ name: string; args: Row }> = [];
  const rpcHandlers: Record<string, (args: Row) => unknown> = {};

  function balanceFor(accountId: string): CreditBalance {
    let balance = balances.get(accountId);
    if (!balance) {
      balance = { available: 0, held: 0, planRemaining: 0, topupRemaining: 0, nextExpiry: null };
      balances.set(accountId, balance);
    }
    return balance;
  }

  function addBalance(
    accountId: string,
    credits: number,
    bucket: "plan" | "topup",
    expiresAt: string
  ): void {
    if (credits <= 0) return;
    const balance = balanceFor(accountId);
    balance.available += credits;
    if (bucket === "plan") balance.planRemaining += credits;
    else balance.topupRemaining += credits;
    if (!balance.nextExpiry || expiresAt < balance.nextExpiry) balance.nextExpiry = expiresAt;
  }

  rpcHandlers.billing_apply_subscription_charge = (args: Row) => {
    const sub = tables.billing_subscriptions.find(
      (row) => row.provider_subscription_id === args.p_provider_subscription_id
    );
    if (!sub) throw new Error("subscription not found");
    const existing = tables.billing_payments.find(
      (row) => row.provider_payment_id === args.p_payment_id
    );
    if (existing) return { duplicate: true, account_id: sub.account_id, granted: 0 };
    const account = tables.billing_accounts.find((row) => row.id === sub.account_id);
    if (!account) throw new Error("account not found");
    let brands = Number(sub.brands);
    let credits = Number(sub.credits);
    if (
      account.pending_effective_at &&
      String(account.pending_effective_at) <= String(args.p_period_start)
    ) {
      brands = Number(account.pending_brands);
      credits = Number(account.pending_credits);
      account.pending_brands = null;
      account.pending_credits = null;
      account.pending_effective_at = null;
    }
    const currency = args.p_currency as Currency;
    const price = priceFor({ brands, credits }, currency, "month", ENV);
    account.status = "active";
    account.billing_mode = "subscription";
    account.billing_interval = "month";
    account.currency = currency;
    account.brands = brands;
    account.credits_per_month = credits;
    account.price_minor = price.totalMinor;
    account.tax_minor = args.p_tax_minor;
    account.current_period_start = args.p_period_start;
    account.current_period_end = args.p_period_end;
    account.cancel_at_period_end = sub.cancel_at_cycle_end === true ? true : false;
    tables.billing_payments.push({
      id: nextId("payrow"),
      account_id: sub.account_id,
      provider_payment_id: args.p_payment_id,
      order_id: null,
      subscription_id: sub.id,
      kind: "subscription_charge",
      amount_minor: args.p_amount_minor,
      tax_minor: args.p_tax_minor,
      currency,
      status: "captured",
      method: args.p_method,
      period_start: args.p_period_start,
      period_end: args.p_period_end,
      created_at: clock.iso,
    });
    addBalance(String(sub.account_id), credits, "plan", String(args.p_period_end));
    return { duplicate: false, account_id: sub.account_id, granted: credits };
  };

  rpcHandlers.billing_apply_order_paid = (args: Row) => {
    const order = tables.billing_orders.find((row) => row.id === args.p_order);
    if (!order) throw new Error("order not found");
    const kind = order.kind as "first_period" | "renewal" | "upgrade" | "topup";
    if (order.status === "paid") {
      return { duplicate: true, account_id: order.account_id, kind };
    }
    const existingPayment = tables.billing_payments.find(
      (row) => row.provider_payment_id === args.p_payment_id
    );
    if (existingPayment) {
      return { duplicate: true, account_id: order.account_id, kind };
    }
    order.status = "paid";
    order.applied_at = clock.iso;
    tables.billing_payments.push({
      id: nextId("payrow"),
      account_id: order.account_id,
      provider_payment_id: args.p_payment_id,
      order_id: order.id,
      subscription_id: null,
      kind: "order",
      amount_minor: order.amount_minor,
      tax_minor: order.tax_minor,
      currency: order.currency,
      status: "captured",
      method: args.p_method,
      period_start: null,
      period_end: null,
      created_at: clock.iso,
    });
    const account = tables.billing_accounts.find((row) => row.id === order.account_id);
    if (!account) throw new Error("account not found");
    const apply = (order.apply ?? {}) as Row;
    if (kind === "first_period" || kind === "renewal") {
      const brands = Number(apply.brands);
      const credits = Number(apply.credits);
      const interval = apply.interval === "year" ? "year" : "month";
      const currency = (apply.currency as Currency) ?? "INR";
      const start =
        kind === "renewal" && account.current_period_end && String(account.current_period_end) > clock.iso
          ? new Date(String(account.current_period_end))
          : new Date(clock.iso);
      const end = addMonthsUtc(start, interval === "year" ? 12 : 1);
      const price = priceFor({ brands, credits }, currency, interval, ENV);
      account.status = "active";
      account.billing_mode = "invoice";
      account.billing_interval = interval;
      account.currency = currency;
      account.brands = brands;
      account.credits_per_month = credits;
      account.price_minor = price.totalMinor;
      account.tax_minor = price.taxMinor;
      account.current_period_start = start.toISOString();
      account.current_period_end = end.toISOString();
      account.next_grant_at =
        interval === "year" ? addMonthsUtc(start, 1).toISOString() : null;
      const grantExpiry = addMonthsUtc(start, 1);
      const cappedExpiry = grantExpiry < end ? grantExpiry : end;
      addBalance(String(order.account_id), credits, "plan", cappedExpiry.toISOString());
    } else if (kind === "upgrade") {
      const brands = Number(apply.brands);
      const credits = Number(apply.credits);
      const extraCredits = Number(apply.extraCredits) || 0;
      account.brands = brands;
      account.credits_per_month = credits;
      const planPrice = Number(apply.priceMinor);
      const planTax = Number(apply.taxMinor);
      if (Number.isFinite(planPrice) && planPrice >= 0) account.price_minor = planPrice;
      if (Number.isFinite(planTax) && planTax >= 0) account.tax_minor = planTax;
      account.pending_brands = null;
      account.pending_credits = null;
      account.pending_effective_at = null;
      if (extraCredits > 0) {
        addBalance(String(order.account_id), extraCredits, "plan", String(account.current_period_end));
      }
    } else if (kind === "topup") {
      const credits = Number(apply.credits) || 0;
      addBalance(
        String(order.account_id),
        credits,
        "topup",
        addMonthsUtc(new Date(clock.iso), 12).toISOString()
      );
    }
    return { duplicate: false, account_id: order.account_id, kind };
  };

  const store = {
    async accountIdForBrand(brandKey: string): Promise<string | null> {
      return accountForBrand.get(brandKey) ?? null;
    },
    async get(accountId: string): Promise<BillingAccount | null> {
      const row = tables.billing_accounts.find((candidate) => candidate.id === accountId);
      return row ? toAccount(row) : null;
    },
    async getByOwner(userId: string): Promise<BillingAccount | null> {
      const row = tables.billing_accounts.find((candidate) => candidate.owner_user_id === userId);
      return row ? toAccount(row) : null;
    },
    async update(accountId: string, patch: Row): Promise<void> {
      const row = tables.billing_accounts.find((candidate) => candidate.id === accountId);
      if (!row) return;
      Object.assign(row, patch, { updated_at: clock.iso });
    },
    async workspaces(accountId: string) {
      return tables.billing_account_workspaces
        .filter((row) => row.account_id === accountId)
        .map((row) => ({
          brandKey: String(row.brand_key),
          displayName: brandNames.get(String(row.brand_key)) ?? String(row.brand_key),
          slotState: row.slot_state === "over_limit" ? ("over_limit" as const) : ("active" as const),
          attachedAt: String(row.attached_at ?? NOW_ISO),
        }));
    },
    async slotFor(brandKey: string) {
      const row = tables.billing_account_workspaces.find((candidate) => candidate.brand_key === brandKey);
      return row ? (row.slot_state === "over_limit" ? ("over_limit" as const) : ("active" as const)) : null;
    },
    async chooseActiveBrands(accountId: string, brandKeys: string[]): Promise<void> {
      const active = new Set(brandKeys);
      for (const row of tables.billing_account_workspaces) {
        if (row.account_id !== accountId) continue;
        row.slot_state = active.has(String(row.brand_key)) ? "active" : "over_limit";
      }
    },
    async setSlotStates() {},
    async balance(accountId: string) {
      return { ...balanceFor(accountId) };
    },
    async grant() {
      return { bucketId: "bucket", created: true };
    },
    async adjust() {
      return { available: 0 };
    },
    async hold() {
      return { granted: true, holdId: "hold", existing: false, available: 0 };
    },
    async attach() {
      return true;
    },
    async settle() {
      return { status: "debited" as const, debited: 0, released: 0 };
    },
    async claimIncludedScan() {
      return true;
    },
    async settleSubjectHolds() {
      return { debited: 0, released: 0, unclaimed: 0 };
    },
    async expireCredits() {
      return 0;
    },
    async monthlyGrants() {
      return 0;
    },
    async usage(accountId: string, sinceIso: string) {
      const rows = usageByAccount.get(accountId) ?? [];
      return rows.map((row) => ({ ...row, sinceIso }));
    },
    async recentLedger(accountId: string) {
      return recentByAccount.get(accountId) ?? [];
    },
    async listForOps() {
      return tables.billing_accounts.map(toAccount);
    },
    async accountSpend() {
      return new Map<string, number>();
    },
  } as unknown as AccountStore;

  function nextIdForTable(table: string): string {
    if (table === "billing_webhook_events") return nextId("patch");
    return nextId(table === "billing_orders" ? "ord" : table.slice(0, 8));
  }

  function execBuilder(
    table: string,
    op: "select" | "insert" | "update",
    payload: Row | Row[] | null,
    filters: Array<[string, string, unknown]>,
    orderSpec: { column: string; ascending: boolean } | null,
    limitN: number | null,
    mode: "many" | "maybe" | "single",
    selectCols: string | null
  ): { data: unknown; error: Row | null } {
    const rows = tables[table];
    if (!rows) return { data: null, error: { message: `unknown table ${table}` } };
    const matches = (row: Row) => {
      for (const [kind, column, value] of filters) {
        if (kind === "eq") {
          if (row[column] !== value) return false;
        } else if (kind === "gte") {
          if (String(row[column] ?? "") < String(value)) return false;
        }
      }
      return true;
    };

    if (op === "select") {
      let out = rows.filter(matches).map((row) => ({ ...row }));
      if (orderSpec) {
        out.sort((a, b) => {
          const av = String(a[orderSpec.column] ?? "");
          const bv = String(b[orderSpec.column] ?? "");
          return orderSpec.ascending ? (av < bv ? -1 : av > bv ? 1 : 0) : av > bv ? -1 : av < bv ? 1 : 0;
        });
      }
      if (limitN !== null) out = out.slice(0, limitN);
      if (mode === "maybe" || mode === "single") return { data: out[0] ?? null, error: null };
      return { data: out, error: null };
    }

    if (op === "insert") {
      const incoming = Array.isArray(payload) ? payload : [payload ?? {}];
      for (const raw of incoming) {
        const row: Row = { ...raw };
        if (table === "billing_orders" || table === "billing_subscriptions" || table === "billing_payments") {
          if (!row.id) row.id = nextIdForTable(table);
        }
        if (table === "billing_orders") {
          if (
            tables.billing_orders.some(
              (existing) =>
                existing.account_id === row.account_id &&
                existing.idempotency_key === row.idempotency_key
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate idempotency_key" } };
          }
          if (
            row.provider_order_id &&
            tables.billing_orders.some((existing) => existing.provider_order_id === row.provider_order_id)
          ) {
            return { data: null, error: { code: "23505", message: "duplicate provider_order_id" } };
          }
        }
        if (table === "billing_subscriptions") {
          if (
            tables.billing_subscriptions.some(
              (existing) => existing.provider_subscription_id === row.provider_subscription_id
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate subscription" } };
          }
        }
        if (table === "billing_payments") {
          if (
            tables.billing_payments.some(
              (existing) => existing.provider_payment_id === row.provider_payment_id
            )
          ) {
            return { data: null, error: { code: "23505", message: "duplicate payment" } };
          }
          if (!row.id) row.id = nextId("payrow");
        }
        if (table === "billing_webhook_events") {
          if (tables.billing_webhook_events.some((existing) => existing.event_id === row.event_id)) {
            return { data: null, error: { code: "23505", message: "duplicate event" } };
          }
        }
        if (table === "billing_provider_plans") {
          if (tables.billing_provider_plans.some((existing) => existing.plan_key === row.plan_key)) {
            return { data: null, error: { code: "23505", message: "duplicate plan" } };
          }
        }
        if (table === "billing_accounts" && !row.id) row.id = nextId("acct");
        if (!row.created_at && table !== "billing_controls" && table !== "customer_brand_memberships" && table !== "billing_account_workspaces") {
          row.created_at = clock.iso;
        }
        if (!row.updated_at && (table === "billing_accounts" || table === "billing_subscriptions" || table === "billing_orders")) {
          row.updated_at = clock.iso;
        }
        rows.push(row);
        if (selectCols) return { data: { ...row }, error: null };
      }
      return { data: null, error: null };
    }

    // update
    const patch = (payload ?? {}) as Row;
    for (const row of rows) {
      if (!matches(row)) continue;
      Object.assign(row, patch);
      if (table === "billing_accounts" || table === "billing_subscriptions" || table === "billing_orders") {
        row.updated_at = clock.iso;
      }
    }
    return { data: null, error: null };
  }

  function builder(table: string) {
    let op: "select" | "insert" | "update" = "select";
    let payload: Row | Row[] | null = null;
    let selectCols: string | null = null;
    let orderSpec: { column: string; ascending: boolean } | null = null;
    let limitN: number | null = null;
    let mode: "many" | "maybe" | "single" = "many";
    const filters: Array<[string, string, unknown]> = [];
    const run = () =>
      execBuilder(table, op, payload, filters, orderSpec, limitN, mode, selectCols);
    const b: Record<string, unknown> = {
      select(cols?: string) {
        selectCols = cols ?? "*";
        return b;
      },
      insert(next: Row | Row[]) {
        op = "insert";
        payload = next;
        return b;
      },
      update(next: Row) {
        op = "update";
        payload = next;
        return b;
      },
      eq(column: string, value: unknown) {
        filters.push(["eq", column, value]);
        return b;
      },
      gte(column: string, value: unknown) {
        filters.push(["gte", column, value]);
        return b;
      },
      order(column: string, opts?: { ascending?: boolean }) {
        orderSpec = { column, ascending: opts?.ascending !== false };
        return b;
      },
      limit(n: number) {
        limitN = n;
        return b;
      },
      maybeSingle() {
        mode = "maybe";
        return Promise.resolve(run());
      },
      single() {
        mode = "single";
        return Promise.resolve(run());
      },
      then(resolve: (value: unknown) => unknown, reject?: (reason: unknown) => unknown) {
        return Promise.resolve(run()).then(resolve, reject);
      },
    };
    return b;
  }

  const admin = {
    from(table: string) {
      return builder(table);
    },
    rpc(name: string, args: Row) {
      rpcCalls.push({ name, args });
      const handler = rpcHandlers[name];
      if (!handler) return Promise.resolve({ data: null, error: { message: `unknown rpc ${name}` } });
      try {
        return Promise.resolve({ data: handler(args), error: null });
      } catch (err) {
        return Promise.resolve({ data: null, error: { message: String((err as Error).message) } });
      }
    },
    auth: {
      admin: {
        async getUserById(id: string) {
          const email = users.get(id);
          return { data: { user: email ? { email } : null }, error: null };
        },
      },
    },
  } as unknown as SupabaseClient;

  function seedAccount(overrides: Row = {}): Row {
    const row: Row = {
      id: nextId("acct"),
      owner_user_id: "user_owner",
      status: "active",
      billing_mode: "subscription",
      currency: "INR",
      billing_interval: "month",
      brands: 1,
      credits_per_month: 1000,
      price_minor: 519200,
      tax_minor: 79200,
      current_period_start: PERIOD_START,
      current_period_end: PERIOD_END,
      next_grant_at: null,
      pending_brands: null,
      pending_credits: null,
      pending_effective_at: null,
      reauth_subscription_id: null,
      cancel_at_period_end: false,
      trial_scan_used: false,
      billing_email: "owner@acme.example",
      billing_name: "Acme",
      billing_country: "IN",
      gstin: null,
      comp_note: null,
      credits_low_notified_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
      ...overrides,
    };
    tables.billing_accounts.push(row);
    return row;
  }

  function attachWorkspace(accountId: string, brandKey: string, opts: { slot?: string; displayName?: string } = {}): void {
    accountForBrand.set(brandKey, accountId);
    brandNames.set(brandKey, opts.displayName ?? brandKey);
    tables.billing_account_workspaces.push({
      brand_key: brandKey,
      account_id: accountId,
      slot_state: opts.slot ?? "active",
      attached_at: NOW_ISO,
    });
  }

  function seedSubscription(accountId: string, overrides: Row = {}): Row {
    const row: Row = {
      id: nextId("subrow"),
      account_id: accountId,
      provider_subscription_id: "sub_00000000000001",
      provider_plan_id: "plan_00000000000001",
      quantity: 5,
      brands: 1,
      credits: 1000,
      currency: "INR",
      status: "active",
      payment_method: "card",
      short_url: "https://rzp.io/i/EXAMPLE0001",
      current_start: PERIOD_START,
      current_end: PERIOD_END,
      charge_at: PERIOD_END,
      start_at: PERIOD_START,
      replaces_id: null,
      cancel_at_cycle_end: false,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
      ...overrides,
    };
    tables.billing_subscriptions.push(row);
    return row;
  }

  function seedOrder(accountId: string, overrides: Row = {}): Row {
    const row: Row = {
      id: nextId("ord"),
      account_id: accountId,
      kind: "first_period",
      provider_order_id: null,
      provider_payment_link_id: null,
      short_url: null,
      amount_minor: 519200,
      tax_minor: 79200,
      currency: "INR",
      status: "created",
      apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
      idempotency_key: `seed-${seq}`,
      applied_at: null,
      expires_at: null,
      created_at: NOW_ISO,
      updated_at: NOW_ISO,
      ...overrides,
    };
    tables.billing_orders.push(row);
    return row;
  }

  function seedProviderPlan(currency: string, unitAmountMinor: number, id: string): void {
    tables.billing_provider_plans.push({
      plan_key: `monthly:${currency}:${unitAmountMinor}`,
      provider: "razorpay",
      provider_plan_id: id,
      currency,
      period: "monthly",
      unit_amount_minor: unitAmountMinor,
      created_at: NOW_ISO,
    });
  }

  return {
    admin,
    store,
    tables,
    users,
    balances,
    usageByAccount,
    recentByAccount,
    rpcCalls,
    rpcHandlers,
    clock,
    balanceFor,
    seedAccount,
    attachWorkspace,
    seedSubscription,
    seedOrder,
    seedProviderPlan,
    nextId,
  };
}

type Harness = ReturnType<typeof createHarness>;

function seedBase(h: Harness, accountOverrides: Row = {}, opts: { activeSub?: boolean } = {}) {
  const account = h.seedAccount(accountOverrides);
  h.attachWorkspace(String(account.id), "acme", { displayName: "Acme" });
  if (opts.activeSub) {
    h.seedSubscription(String(account.id));
  }
  return account;
}

function fakeRazorpay(overrides: Partial<RazorpayClient> = {}) {
  const calls: Record<string, unknown[]> = {};
  const record = (name: string, value: unknown) => {
    (calls[name] ??= []).push(value);
  };
  const client: RazorpayClient = {
    async createPlan(input) {
      record("createPlan", input);
      return { id: "plan_00000000000001" };
    },
    async createSubscription(input: RzpCreateSubscriptionInput): Promise<RzpSubscription> {
      record("createSubscription", input);
      return {
        id: "sub_new_00000001",
        plan_id: input.plan_id,
        status: "created",
        quantity: input.quantity,
        short_url: "https://rzp.io/i/NEWSUB1",
        payment_method: null,
        notes: input.notes,
      };
    },
    async fetchSubscription(id: string): Promise<RzpSubscription> {
      record("fetchSubscription", id);
      return { ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription), id };
    },
    async updateSubscription(id, input) {
      record("updateSubscription", { id, ...input });
      return {
        ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription),
        id,
        quantity: input.quantity ?? 5,
        status: "active",
      };
    },
    async cancelSubscription(id, input) {
      record("cancelSubscription", { id, ...input });
      return {
        ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription),
        id,
        cancel_at_cycle_end: true,
      };
    },
    async createOrder(input) {
      record("createOrder", input);
      const n = (calls.createOrder ?? []).length;
      return {
        id: `order_rzp_${n}`,
        amount: input.amount,
        currency: input.currency,
        receipt: input.receipt,
        status: "created",
      };
    },
    async fetchPayment(id: string): Promise<RzpPayment> {
      record("fetchPayment", id);
      return { ...(clone(fixture<RzpPayment>("payment.json")) as RzpPayment), id };
    },
    async createPaymentLink(input) {
      record("createPaymentLink", input);
      return { id: "plink_new", short_url: "https://rzp.io/i/PLINK" };
    },
    ...overrides,
  };
  return { client, calls };
}

function syncRecorder() {
  const calls: Array<{ accountId: string; env: unknown }> = [];
  const fn = async (_admin: SupabaseClient, accountId: string, env?: unknown) => {
    calls.push({ accountId, env });
    return { updated: 1 };
  };
  return { fn, calls };
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------

test("getOverview returns unmanaged when the brand has no account or the account is exempt", async () => {
  const h = createHarness();
  const noAccount = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.deepEqual(noAccount, { brandKey: "acme", managed: false });

  const account = seedBase(h, { status: "exempt" });
  assert.ok(account.id);
  const exempt = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.deepEqual(exempt, { brandKey: "acme", managed: false });
});

test("getOverview returns the owner plan, masked owner email, payments, credits and checkout state", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  h.balances.set(String(account.id), {
    available: 940,
    held: 0,
    planRemaining: 940,
    topupRemaining: 0,
    nextExpiry: PERIOD_END,
  });
  h.tables.billing_payments.push({
    id: h.nextId("payrow"),
    account_id: account.id,
    provider_payment_id: "pay_00000000000001",
    kind: "subscription_charge",
    amount_minor: 519200,
    tax_minor: 79200,
    currency: "INR",
    status: "captured",
    created_at: NOW_ISO,
  });

  const overview = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.equal(overview.managed, true);
  if (!overview.managed) return;
  assert.equal(overview.brandKey, "acme");
  assert.equal(overview.role, "owner");
  assert.equal(overview.isAccountOwner, true);
  assert.equal(overview.accountOwnerEmail, "o***@acme.example");
  assert.equal(overview.status, "active");
  assert.equal(overview.billingMode, "subscription");
  assert.equal(overview.currency, "INR");
  assert.equal(overview.interval, "month");
  assert.deepEqual(overview.plan, {
    brands: 1,
    credits: 1000,
    priceMinor: 519200,
    taxMinor: 79200,
    display: "₹5,192 a month",
  });
  assert.deepEqual(overview.period, { start: PERIOD_START, end: PERIOD_END });
  assert.equal(overview.pending, null);
  assert.equal(overview.cancelAtPeriodEnd, false);
  assert.deepEqual(overview.credits, {
    available: 940,
    held: 0,
    planRemaining: 940,
    topupRemaining: 0,
    nextExpiry: PERIOD_END,
  });
  assert.deepEqual(overview.trial, { scanAvailable: false });
  assert.deepEqual(overview.workspaces, [
    { brandKey: "acme", displayName: "Acme", slotState: "active" },
  ]);
  assert.equal(overview.payments?.length, 1);
  assert.equal(overview.payments?.[0].display, "₹5,192");
  assert.equal(overview.payments?.[0].kind, "subscription_charge");
  assert.deepEqual(overview.checkout, {
    available: true,
    reason: null,
    keyId: "rzp_test_EXAMPLE_KEY",
    mode: "test",
    inrUnitPaise: 88000,
  });
  assert.equal(overview.reauthorizeUrl, null);
});

test("getOverview members get the summary with the owner's masked email and no payments", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  h.users.set("user_member", "member@acme.example");
  h.tables.billing_payments.push({
    id: h.nextId("payrow"),
    account_id: account.id,
    provider_payment_id: "pay_00000000000001",
    kind: "subscription_charge",
    amount_minor: 519200,
    tax_minor: 79200,
    currency: "INR",
    status: "captured",
    created_at: NOW_ISO,
  });

  const overview = await getOverview(h.admin, {
    userId: "user_member",
    email: "member@acme.example",
    brandKey: "acme",
    role: "member",
    env: ENV,
    store: h.store,
  });
  assert.equal(overview.managed, true);
  if (!overview.managed) return;
  assert.equal(overview.role, "member");
  assert.equal(overview.isAccountOwner, false);
  assert.equal(overview.accountOwnerEmail, "o***@acme.example");
  assert.equal(overview.payments, undefined);
  assert.equal(overview.checkout.available, false);
  assert.equal(overview.checkout.reason, "billing_owner_only");
});

test("getOverview reports checkout unavailable when Razorpay is not configured or purchases are paused", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const noConfig = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: {},
    store: h.store,
  });
  assert.equal(noConfig.managed, true);
  if (noConfig.managed) {
    assert.deepEqual(noConfig.checkout, {
      available: false,
      reason: "billing_not_configured",
      keyId: null,
      mode: null,
      inrUnitPaise: 88000,
    });
  }

  h.tables.billing_controls[0].purchases_paused = true;
  const paused = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.equal(paused.managed, true);
  if (paused.managed) {
    assert.equal(paused.checkout.available, false);
    assert.equal(paused.checkout.reason, "purchases_paused");
    assert.equal(paused.checkout.keyId, "rzp_test_EXAMPLE_KEY");
  }
});

test("getOverview exposes pending changes and the halt reauthorize link", async () => {
  const h = createHarness();
  const account = seedBase(
    h,
    {
      status: "halted",
      pending_brands: 2,
      pending_credits: 2000,
      pending_effective_at: PERIOD_END,
      reauth_subscription_id: "sub_replacement",
    },
    { activeSub: true }
  );
  h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_replacement",
    status: "created",
    short_url: "https://rzp.io/i/REPLACE",
    replaces_id: "subrow_1",
  });

  const overview = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.equal(overview.managed, true);
  if (!overview.managed) return;
  assert.deepEqual(overview.pending, {
    brands: 2,
    credits: 2000,
    effectiveAt: PERIOD_END,
    needsReauthorization: true,
    reauthorizeUrl: "https://rzp.io/i/REPLACE",
  });
  assert.equal(overview.reauthorizeUrl, "https://rzp.io/i/REPLACE");
});

// ---------------------------------------------------------------------------
// startCheckout
// ---------------------------------------------------------------------------

test("startCheckout creates a Razorpay subscription in monthly subscription mode", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial", credits_per_month: 0, price_minor: null, tax_minor: null, current_period_start: null, current_period_end: null });
  const { client, calls } = fakeRazorpay();
  h.seedProviderPlan("INR", 103840, "plan_inr_existing");

  const out = await startCheckout(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 1,
      credits: 1000,
      interval: "month",
      currency: "INR",
      billingCountry: "IN",
      billingName: "Acme Pvt Ltd",
      idempotencyKey: "k1",
    },
    env: ENV,
    razorpay: client,
    store: h.store,
    now: NOW,
  });

  assert.deepEqual(out, {
    kind: "subscription",
    keyId: "rzp_test_EXAMPLE_KEY",
    subscriptionId: "sub_new_00000001",
    amountMinor: 519200,
    currency: "INR",
    name: "Perceev",
    description: "1 brand · 1000 credits a month",
    prefill: { email: "owner@acme.example", name: "Acme Pvt Ltd" },
  });
  assert.equal(calls.createPlan, undefined, "the provisioned INR plan is reused");
  assert.deepEqual(calls.createSubscription, [
    {
      plan_id: "plan_inr_existing",
      total_count: 120,
      quantity: 5,
      customer_notify: 1,
      notes: { account_id: "acct_1", brands: "1", credits: "1000" },
    },
  ]);
  const row = h.tables.billing_subscriptions.find(
    (r) => r.provider_subscription_id === "sub_new_00000001"
  );
  assert.ok(row);
  assert.equal(row.account_id, "acct_1");
  assert.equal(row.provider_plan_id, "plan_inr_existing");
  assert.equal(row.quantity, 5);
  assert.equal(row.brands, 1);
  assert.equal(row.credits, 1000);
  assert.equal(row.currency, "INR");
  assert.equal(row.status, "created");
  assert.equal(row.short_url, "https://rzp.io/i/NEWSUB1");

  const account = h.tables.billing_accounts[0];
  assert.equal(account.billing_name, "Acme Pvt Ltd");
  assert.equal(account.billing_country, "IN");
  assert.equal(account.billing_email, "owner@acme.example");
});

test("startCheckout provisions the monthly plan when missing and forces INR for India", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial", credits_per_month: 0, price_minor: null, tax_minor: null });
  const { client, calls } = fakeRazorpay();

  const out = await startCheckout(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 1,
      credits: 1000,
      interval: "month",
      currency: "USD",
      billingCountry: "in",
      idempotencyKey: "k1",
    },
    env: ENV,
    razorpay: client,
    store: h.store,
    now: NOW,
  });
  assert.equal(out.kind, "subscription");
  assert.equal(out.currency, "INR");
  assert.deepEqual(calls.createPlan, [
    {
      period: "monthly",
      interval: 1,
      item: {
        name: "Perceev plan unit",
        amount: 103840,
        currency: "INR",
        description: "One $10 plan unit per month",
      },
    },
  ]);
  assert.equal((calls.createSubscription?.[0] as RzpCreateSubscriptionInput).plan_id, "plan_00000000000001");
  assert.equal(h.tables.billing_provider_plans.length, 1);
});

test("startCheckout creates a first_period order in invoice mode (annual)", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0, price_minor: null, tax_minor: null });
  const { client, calls } = fakeRazorpay();

  const out = await startCheckout(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 1,
      credits: 1000,
      interval: "year",
      currency: "USD",
      billingCountry: "US",
      billingName: "Acme Inc",
      idempotencyKey: "annual-1",
    },
    env: ENV,
    razorpay: client,
    store: h.store,
    now: NOW,
  });

  assert.equal(out.kind, "order");
  if (out.kind !== "order") return;
  assert.equal(out.orderId, "order_rzp_1");
  assert.equal(out.amountMinor, 50000);
  assert.equal(out.currency, "USD");
  assert.equal(out.description, "1 brand · 1000 credits a month, billed yearly");
  assert.equal(out.prefill.name, "Acme Inc");
  const order = h.tables.billing_orders[0];
  assert.ok(order);
  assert.equal(order.kind, "first_period");
  assert.equal(order.amount_minor, 50000);
  assert.equal(order.tax_minor, 0);
  assert.equal(order.currency, "USD");
  assert.deepEqual(order.apply, { brands: 1, credits: 1000, interval: "year", currency: "USD" });
  assert.equal(order.provider_order_id, "order_rzp_1");
  assert.equal((calls.createOrder?.[0] as Row).receipt, order.id);
  assert.equal((calls.createOrder?.[0] as Row).amount, 50000);
  assert.equal((calls.createOrder?.[0] as Row).currency, "USD");
});

test("startCheckout uses invoice mode for INR monthly plans above the RBI autodebit limit", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0, price_minor: null, tax_minor: null });
  const { client, calls } = fakeRazorpay();

  const out = await startCheckout(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 5,
      credits: 4000,
      interval: "month",
      currency: "INR",
      billingCountry: "IN",
      idempotencyKey: "big-inr",
    },
    env: ENV,
    razorpay: client,
    store: h.store,
    now: NOW,
  });
  assert.equal(out.kind, "order");
  assert.equal(out.amountMinor, 2076800);
  assert.equal(calls.createSubscription, undefined);
});

test("startCheckout refuses a non-owner with billing_owner_only naming the masked owner email", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial" });
  h.users.set("user_member", "member@acme.example");
  const { client } = fakeRazorpay();

  await assert.rejects(
    () =>
      startCheckout(h.admin, {
        userId: "user_member",
        email: "member@acme.example",
        brandKey: "acme",
        input: {
          brands: 1,
          credits: 1000,
          interval: "month",
          currency: "INR",
          billingCountry: "IN",
          idempotencyKey: "k1",
        },
        env: ENV,
        razorpay: client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 403);
      assert.equal(err.code, "billing_owner_only");
      assert.equal(err.message, "Only o***@acme.example can change billing for this workspace.");
      return true;
    }
  );
});

test("startCheckout refuses paused purchases, missing configuration and an already-subscribed account", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial" });
  const { client } = fakeRazorpay();
  const input = {
    brands: 1,
    credits: 1000,
    interval: "month" as const,
    currency: "INR" as const,
    billingCountry: "IN",
    idempotencyKey: "k1",
  };

  h.tables.billing_controls[0].purchases_paused = true;
  await assert.rejects(
    () =>
      startCheckout(h.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        input,
        env: ENV,
        razorpay: client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "purchases_paused");
      assert.equal(err.message, "New purchases are paused for a moment. Try again later.");
      return true;
    }
  );

  h.tables.billing_controls[0].purchases_paused = false;
  await assert.rejects(
    () =>
      startCheckout(h.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        input,
        env: {},
        razorpay: client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "billing_not_configured");
      return true;
    }
  );

  const h2 = createHarness();
  seedBase(h2, {}, { activeSub: true });
  await assert.rejects(
    () =>
      startCheckout(h2.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        input,
        env: ENV,
        razorpay: client,
        store: h2.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "already_subscribed");
      return true;
    }
  );
});

test("startCheckout reuses an unpaid created subscription or order younger than 30 minutes", async () => {
  const h = createHarness();
  const account = seedBase(h, { status: "trial" });
  h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_unpaid",
    status: "created",
    quantity: 5,
    brands: 1,
    credits: 1000,
    currency: "INR",
    created_at: "2026-12-20T23:55:00.000Z",
    short_url: "https://rzp.io/i/UNPAID",
  });
  h.seedProviderPlan("INR", 103840, "plan_inr_existing");
  const { client, calls } = fakeRazorpay();
  const out = await startCheckout(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 1,
      credits: 1000,
      interval: "month",
      currency: "INR",
      billingCountry: "IN",
      idempotencyKey: "reuse-sub",
    },
    env: ENV,
    razorpay: client,
    store: h.store,
    now: NOW,
  });
  assert.equal(out.kind, "subscription");
  if (out.kind === "subscription") assert.equal(out.subscriptionId, "sub_unpaid");
  assert.equal(calls.createSubscription, undefined, "no duplicate Razorpay subscription");

  const h2 = createHarness();
  const account2 = seedBase(h2, { status: "trial" });
  h2.seedOrder(String(account2.id), {
    kind: "first_period",
    provider_order_id: "order_unpaid",
    amount_minor: 50000,
    tax_minor: 0,
    currency: "USD",
    apply: { brands: 1, credits: 1000, interval: "year", currency: "USD" },
    created_at: "2026-12-20T23:55:00.000Z",
  });
  const rzp2 = fakeRazorpay();
  const out2 = await startCheckout(h2.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: {
      brands: 1,
      credits: 1000,
      interval: "year",
      currency: "USD",
      billingCountry: "US",
      idempotencyKey: "reuse-order",
    },
    env: ENV,
    razorpay: rzp2.client,
    store: h2.store,
    now: NOW,
  });
  assert.equal(out2.kind, "order");
  if (out2.kind === "order") assert.equal(out2.orderId, "order_unpaid");
  assert.equal(rzp2.calls.createOrder, undefined, "no duplicate Razorpay order");
});

test("startCheckout validates the selection with invalid_plan", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial" });
  const { client } = fakeRazorpay();
  await assert.rejects(
    () =>
      startCheckout(h.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        input: {
          brands: 11,
          credits: 1000,
          interval: "month",
          currency: "INR",
          billingCountry: "IN",
          idempotencyKey: "bad",
        },
        env: ENV,
        razorpay: client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 400);
      assert.equal(err.code, "invalid_plan");
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// confirmCheckout / applyCapturedPayment
// ---------------------------------------------------------------------------

test("confirmCheckout verifies the subscription signature and applies the payment idempotently", async () => {
  const h = createHarness();
  const account = seedBase(h, { status: "trial", credits_per_month: 0, price_minor: null, tax_minor: null, current_period_start: null, current_period_end: null });
  h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_00000000000001",
    status: "created",
    quantity: 5,
    brands: 1,
    credits: 1000,
    currency: "INR",
    payment_method: null,
    current_start: null,
    current_end: null,
    short_url: "https://rzp.io/i/EXAMPLE0001",
  });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.subscription_id = "sub_00000000000001";
  payment.order_id = null;
  const rzp = fakeRazorpay({ async fetchPayment() { return payment; } });
  const sync = syncRecorder();
  const signature = hmac(ENV.RAZORPAY_KEY_SECRET, `${payment.id}|sub_00000000000001`);

  const overview = await confirmCheckout(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    payload: {
      kind: "subscription",
      subscriptionId: "sub_00000000000001",
      paymentId: payment.id,
      signature,
    },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });

  const subRpc = h.rpcCalls.find((call) => call.name === "billing_apply_subscription_charge");
  assert.ok(subRpc, "the subscription charge RPC ran");
  // Period comes from the Razorpay subscription's unix current_start/current_end.
  const subFixture = fixture<RzpSubscription>("subscription.json");
  assert.equal(
    subRpc.args.p_period_start,
    new Date(Number(subFixture.current_start) * 1000).toISOString()
  );
  assert.equal(
    subRpc.args.p_period_end,
    new Date(Number(subFixture.current_end) * 1000).toISOString()
  );
  assert.equal(subRpc.args.p_amount_minor, 519200);
  assert.equal(subRpc.args.p_tax_minor, 79200);
  assert.equal(subRpc.args.p_currency, "INR");
  assert.equal(subRpc.args.p_method, "card");
  assert.equal(sync.calls.length, 1);
  assert.equal(sync.calls[0].accountId, account.id);
  assert.equal(overview.managed, true);
  if (overview.managed) assert.equal(overview.status, "active");

  // Replaying the same payment is a duplicate: no second payment row, still syncs.
  await confirmCheckout(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    payload: {
      kind: "subscription",
      subscriptionId: "sub_00000000000001",
      paymentId: payment.id,
      signature,
    },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(
    h.tables.billing_payments.filter((row) => row.provider_payment_id === payment.id).length,
    1
  );
  assert.equal(sync.calls.length, 2);
});

test("confirmCheckout rejects an invalid checkout signature with 400 invalid_signature before fetching", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial" });
  let fetched = 0;
  const rzp = fakeRazorpay({
    async fetchPayment(id) {
      fetched += 1;
      return { ...(clone(fixture<RzpPayment>("payment.json")) as RzpPayment), id };
    },
  });
  await assert.rejects(
    () =>
      confirmCheckout(h.admin, {
        userId: "user_owner",
        brandKey: "acme",
        payload: {
          kind: "order",
          orderId: "order_00000000000001",
          paymentId: "pay_00000000000001",
          signature: "0".repeat(64),
        },
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 400);
      assert.equal(err.code, "invalid_signature");
      return true;
    }
  );
  assert.equal(fetched, 0);
});

test("confirmCheckout applies an order payment with the order signature", async () => {
  const h = createHarness();
  const account = seedBase(h, { status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0, price_minor: null, tax_minor: null, current_period_start: null, current_period_end: null });
  h.seedOrder(String(account.id), {
    kind: "first_period",
    provider_order_id: "order_00000000000001",
    amount_minor: 519200,
    tax_minor: 79200,
    currency: "INR",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  const rzp = fakeRazorpay();
  const sync = syncRecorder();
  const signature = hmac(
    ENV.RAZORPAY_KEY_SECRET,
    "order_00000000000001|pay_00000000000001"
  );
  const overview = await confirmCheckout(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    payload: {
      kind: "order",
      orderId: "order_00000000000001",
      paymentId: "pay_00000000000001",
      signature,
    },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  const orderRpc = h.rpcCalls.find((call) => call.name === "billing_apply_order_paid");
  assert.ok(orderRpc);
  assert.equal(h.tables.billing_orders[0].status, "paid");
  assert.equal(sync.calls.length, 1);
  assert.equal(overview.managed, true);
  if (overview.managed) {
    assert.equal(overview.status, "active");
    assert.equal(overview.billingMode, "invoice");
  }
});

test("applyCapturedPayment rejects payments that are not captured", async () => {
  const h = createHarness();
  seedBase(h, { status: "trial" });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.status = "failed";
  payment.captured = false;
  await assert.rejects(
    () =>
      applyCapturedPayment(h.admin, {
        payment,
        env: ENV,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "payment_failed");
      return true;
    }
  );
});

// ---------------------------------------------------------------------------
// Upgrade / downgrade / cancel / topup / brands
// ---------------------------------------------------------------------------

test("changePlan upgrade creates a prorated upgrade order for brands", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();

  const result = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 2, credits: 1000, idempotencyKey: "up-1" },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: MID_PERIOD,
  });

  assert.equal(result.scheduled, null);
  assert.ok(result.checkout);
  assert.equal(result.checkout.kind, "order");
  if (result.checkout?.kind !== "order") return;
  assert.equal(result.checkout.amountMinor, 155760);
  assert.equal(result.checkout.currency, "INR");
  assert.equal(result.checkout.description, "Upgrade to 2 brands · 1000 credits a month");
  const order = h.tables.billing_orders[0];
  assert.ok(order);
  assert.equal(order.account_id, account.id);
  assert.equal(order.kind, "upgrade");
  assert.equal(order.amount_minor, 155760);
  assert.equal(order.tax_minor, 23760);
  assert.equal(order.amount_minor, result.checkout.amountMinor);
  assert.deepEqual(order.apply, {
    brands: 2,
    credits: 1000,
    extraCredits: 0,
    priceMinor: 830720,
    taxMinor: 126720,
  });
  assert.equal(order.provider_order_id, "order_rzp_1");
  assert.equal((rzp.calls.createOrder?.[0] as Row).receipt, order.id);
});

test("changePlan upgrade adds prorated extra credits", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  const result = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 1, credits: 3000, idempotencyKey: "up-credits" },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: MID_PERIOD,
  });
  assert.ok(result.checkout);
  assert.equal(result.checkout.kind, "order");
  if (result.checkout?.kind !== "order") return;
  assert.equal(result.checkout.amountMinor, 103840);
  const order = h.tables.billing_orders[0];
  assert.equal(order.tax_minor, 15840);
  assert.deepEqual(order.apply, {
    brands: 1,
    credits: 3000,
    extraCredits: 1000,
    priceMinor: 726880,
    taxMinor: 110880,
  });
});

test("changePlan downgrade schedules the change for period end and PATCHes a card subscription", async () => {
  const h = createHarness();
  const account = seedBase(h, { brands: 2, credits_per_month: 1000, price_minor: 830720, tax_minor: 126720 }, { activeSub: true });
  h.tables.billing_subscriptions[0].quantity = 8;
  h.tables.billing_subscriptions[0].brands = 2;
  const rzp = fakeRazorpay();

  const result = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 1, credits: 1000, idempotencyKey: "down-1" },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: MID_PERIOD,
  });
  assert.equal(result.checkout, null);
  assert.deepEqual(result.scheduled, {
    brands: 1,
    credits: 1000,
    effectiveAt: PERIOD_END,
  });
  assert.equal(account.pending_brands, 1);
  assert.equal(account.pending_credits, 1000);
  assert.equal(account.pending_effective_at, PERIOD_END);
  assert.deepEqual(rzp.calls.updateSubscription, [
    { id: "sub_00000000000001", quantity: 5, schedule_change_at: "cycle_end" },
  ]);
  assert.equal(h.tables.billing_orders.length, 0, "downgrades never charge now");
  assert.equal(h.tables.billing_subscriptions[0].quantity, 5);
  assert.equal(h.tables.billing_subscriptions[0].brands, 1);
});

test("changePlan for invoice accounts schedules a downgrade without touching Razorpay", async () => {
  const h = createHarness();
  const account = seedBase(h, {
    billing_mode: "invoice",
    brands: 2,
    credits_per_month: 1000,
    current_period_end: PERIOD_END,
  });
  const zip = fakeRazorpay();
  const result = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 1, credits: 1000, idempotencyKey: "down-inv" },
    env: {},
    store: h.store,
    now: MID_PERIOD,
  });
  assert.equal(result.checkout, null);
  assert.equal(account.pending_brands, 1);
  assert.equal(zip.calls.updateSubscription, undefined);
});

test("changePlan is owner-only, requires an active plan, and no-ops an identical selection", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  const same = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 1, credits: 1000, idempotencyKey: "same" },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: MID_PERIOD,
  });
  assert.deepEqual(same, { checkout: null, scheduled: null });

  await assert.rejects(
    () =>
      changePlan(h.admin, {
        userId: "user_other",
        email: "other@acme.example",
        brandKey: "acme",
        input: { brands: 2, credits: 1000, idempotencyKey: "x" },
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: MID_PERIOD,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 403);
      assert.equal(err.code, "billing_owner_only");
      return true;
    }
  );

  const h2 = createHarness();
  seedBase(h2, { status: "trial", currency: null, billing_interval: null, credits_per_month: 0 });
  await assert.rejects(
    () =>
      changePlan(h2.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        input: { brands: 2, credits: 1000, idempotencyKey: "x" },
        env: ENV,
        razorpay: rzp.client,
        store: h2.store,
        now: MID_PERIOD,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "no_active_plan");
      return true;
    }
  );
});

test("applyCapturedPayment on an upgrade order schedules the card subscription quantity at cycle end", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  const order = h.seedOrder(String(account.id), {
    kind: "upgrade",
    provider_order_id: "order_upgrade_1",
    amount_minor: 155760,
    tax_minor: 23760,
    currency: "INR",
    apply: { brands: 2, credits: 1000, extraCredits: 0 },
  });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.id = "pay_upgrade_1";
  payment.amount = 155760;
  payment.order_id = "order_upgrade_1";
  const rzp = fakeRazorpay({
    async fetchPayment(id) {
      return { ...payment, id };
    },
  });
  const sync = syncRecorder();
  await applyCapturedPayment(h.admin, {
    accountId: String(account.id),
    payment,
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(order.status, "paid");
  assert.equal(account.brands, 2);
  assert.deepEqual(rzp.calls.updateSubscription, [
    { id: "sub_00000000000001", quantity: 8, schedule_change_at: "cycle_end" },
  ]);
  assert.equal(sync.calls.length, 1);
  assert.equal(
    h.tables.billing_subscriptions[0].quantity,
    8,
    "the local subscription row tracks the new renewal quantity"
  );
});

test("applyCapturedPayment on a UPI upgrade creates a replacement subscription starting at period end", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  h.tables.billing_subscriptions[0].payment_method = "upi";
  h.seedOrder(String(account.id), {
    kind: "upgrade",
    provider_order_id: "order_upgrade_upi",
    amount_minor: 155760,
    tax_minor: 23760,
    currency: "INR",
    apply: { brands: 2, credits: 1000, extraCredits: 0 },
  });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.id = "pay_upgrade_upi";
  payment.amount = 155760;
  payment.order_id = "order_upgrade_upi";
  payment.method = "upi";
  const rzp = fakeRazorpay({
    async createSubscription(input) {
      (rzp.calls.createSubscription ??= []).push(input);
      return {
        id: "sub_replacement_upi",
        plan_id: input.plan_id,
        status: "created",
        quantity: input.quantity,
        short_url: "https://rzp.io/i/REPLACEUPI",
        payment_method: null,
        start_at: input.start_at,
        notes: input.notes,
      };
    },
  });
  const sync = syncRecorder();
  await applyCapturedPayment(h.admin, {
    accountId: String(account.id),
    payment,
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(rzp.calls.updateSubscription, undefined);
  assert.deepEqual(rzp.calls.createSubscription, [
    {
      plan_id: "plan_00000000000001",
      total_count: 120,
      quantity: 8,
      customer_notify: 1,
      notes: { account_id: account.id, brands: "2", credits: "1000" },
      start_at: Math.floor(new Date(PERIOD_END).getTime() / 1000),
    },
  ]);
  const replacement = h.tables.billing_subscriptions.find(
    (row) => row.provider_subscription_id === "sub_replacement_upi"
  );
  assert.ok(replacement);
  assert.equal(replacement.status, "created");
  assert.equal(replacement.short_url, "https://rzp.io/i/REPLACEUPI");
  assert.equal(replacement.replaces_id, h.tables.billing_subscriptions[0].id);
  assert.equal(account.reauth_subscription_id, "sub_replacement_upi");
  assert.equal(rzp.calls.cancelSubscription, undefined, "old is cancelled only after the replacement is authorised");
});

test("cancelPlan cancels the live subscription at cycle end and flags the account", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  const overview = await cancelPlan(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
  });
  assert.deepEqual(rzp.calls.cancelSubscription, [
    { id: "sub_00000000000001", cancel_at_cycle_end: 1 },
  ]);
  assert.equal(h.tables.billing_subscriptions[0].cancel_at_cycle_end, true);
  assert.equal(account.cancel_at_period_end, true);
  assert.equal(overview.managed, true);
  if (overview.managed) assert.equal(overview.cancelAtPeriodEnd, true);
});

test("cancelPlan is owner-only and refuses a trial account", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  await assert.rejects(
    () =>
      cancelPlan(h.admin, {
        userId: "someone_else",
        brandKey: "acme",
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, "billing_owner_only");
      return true;
    }
  );
  const h2 = createHarness();
  seedBase(h2, { status: "trial" });
  await assert.rejects(
    () =>
      cancelPlan(h2.admin, {
        userId: "user_owner",
        brandKey: "acme",
        env: ENV,
        razorpay: rzp.client,
        store: h2.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "no_active_plan");
      return true;
    }
  );
});

test("cancelPlan refuses a comped account with no paid subscription and leaves it untouched", async () => {
  const h = createHarness();
  const account = seedBase(h, {
    status: "comped",
    billing_mode: null,
    currency: null,
    billing_interval: null,
    price_minor: null,
    tax_minor: null,
    current_period_start: null,
    current_period_end: null,
  });
  const rzp = fakeRazorpay();
  await assert.rejects(
    () =>
      cancelPlan(h.admin, {
        userId: "user_owner",
        brandKey: "acme",
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "no_active_plan");
      return true;
    }
  );
  assert.equal(account.cancel_at_period_end, false);
  assert.equal(rzp.calls.cancelSubscription, undefined);
});

test("getOverview shows a comped plan as no charge, never as a free trial", async () => {
  const h = createHarness();
  seedBase(h, {
    status: "comped",
    billing_mode: null,
    currency: null,
    billing_interval: null,
    price_minor: null,
    tax_minor: null,
    current_period_start: null,
    current_period_end: null,
  });
  const overview = await getOverview(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    role: "owner",
    env: ENV,
    store: h.store,
  });
  assert.equal(overview.managed, true);
  if (!overview.managed) return;
  assert.equal(overview.status, "comped");
  assert.equal(overview.plan?.display, "No charge");
});

test("startTopup creates a topup order in the account currency and reuses it within 30 minutes", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  const out = await startTopup(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    blocks: 3,
    idempotencyKey: "top-1",
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
  });
  assert.equal(out.kind, "order");
  if (out.kind !== "order") return;
  assert.equal(out.amountMinor, 311520);
  assert.equal(out.currency, "INR");
  assert.equal(out.description, "3000 credits · valid 12 months");
  const order = h.tables.billing_orders[0];
  assert.equal(order.kind, "topup");
  assert.equal(order.amount_minor, 311520);
  assert.equal(order.tax_minor, 47520);
  assert.deepEqual(order.apply, { credits: 3000 });
  assert.equal(order.idempotency_key, "topup:top-1");

  const again = await startTopup(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    blocks: 3,
    idempotencyKey: "top-2",
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
  });
  assert.equal(again.kind, "order");
  if (again.kind === "order") assert.equal(again.orderId, out.orderId);
  assert.equal(rzp.calls.createOrder?.length, 1, "an unpaid topup order is reused, not duplicated");
});

test("startTopup validates blocks with invalid_topup and respects paused purchases", async () => {
  const h = createHarness();
  seedBase(h, {}, { activeSub: true });
  const rzp = fakeRazorpay();
  await assert.rejects(
    () =>
      startTopup(h.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        blocks: 21,
        idempotencyKey: "top-bad",
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 400);
      assert.equal(err.code, "invalid_topup");
      return true;
    }
  );
  h.tables.billing_controls[0].purchases_paused = true;
  await assert.rejects(
    () =>
      startTopup(h.admin, {
        userId: "user_owner",
        email: "owner@acme.example",
        brandKey: "acme",
        blocks: 1,
        idempotencyKey: "top-paused",
        env: ENV,
        razorpay: rzp.client,
        store: h.store,
        now: NOW,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "purchases_paused");
      return true;
    }
  );
});

test("chooseBrands sets the active slots, syncs spend limits and returns the overview", async () => {
  const h = createHarness();
  const account = seedBase(h, { brands: 2 });
  h.attachWorkspace(String(account.id), "beta", { displayName: "Beta", slot: "over_limit" });
  const sync = syncRecorder();
  const overview = await chooseBrands(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    activeBrandKeys: ["beta"],
    env: ENV,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(sync.calls.length, 1);
  assert.equal(sync.calls[0].accountId, account.id);
  assert.equal(overview.managed, true);
  if (overview.managed) {
    assert.deepEqual(
      overview.workspaces.map((w) => [w.brandKey, w.slotState]),
      [
        ["acme", "over_limit"],
        ["beta", "active"],
      ]
    );
  }
});

test("chooseBrands validates ownership of keys and the plan brand count", async () => {
  const h = createHarness();
  const account = seedBase(h, { brands: 1 });
  const sync = syncRecorder();
  await assert.rejects(
    () =>
      chooseBrands(h.admin, {
        userId: "user_owner",
        brandKey: "acme",
        activeBrandKeys: ["not_mine"],
        env: ENV,
        store: h.store,
        syncSpendLimits: sync.fn,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, "invalid_brands");
      return true;
    }
  );
  h.attachWorkspace(String(account.id), "beta", { displayName: "Beta" });
  await assert.rejects(
    () =>
      chooseBrands(h.admin, {
        userId: "user_owner",
        brandKey: "acme",
        activeBrandKeys: ["acme", "beta"],
        env: ENV,
        store: h.store,
        syncSpendLimits: sync.fn,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, "too_many_brands");
      return true;
    }
  );
  assert.equal(sync.calls.length, 0, "no sync happens on a refused selection");
});

// ---------------------------------------------------------------------------
// Usage
// ---------------------------------------------------------------------------

test("getBillingUsage aggregates debits by rate-card group and labels recent ledger rows", async () => {
  const h = createHarness();
  const account = seedBase(h, {}, { activeSub: true });
  h.usageByAccount.set(String(account.id), [
    { action: "keywords.research.run", credits: 120 },
    { action: "ai_visibility.scan.run", credits: 45 },
    { action: "rank_tracking.check.run", credits: 10 },
  ]);
  h.recentByAccount.set(String(account.id), [
    {
      kind: "debit",
      credits: 120,
      availableDelta: 0,
      action: "keywords.research.run",
      brandKey: "acme",
      note: null,
      createdAt: "2026-12-20T10:00:00.000Z",
    },
    {
      kind: "grant",
      credits: 1000,
      availableDelta: 1000,
      action: null,
      brandKey: null,
      note: null,
      createdAt: "2026-12-01T00:00:00.000Z",
    },
    {
      kind: "hold",
      credits: 30,
      availableDelta: -30,
      action: "keywords.research.run",
      brandKey: "acme",
      note: null,
      createdAt: "2026-12-19T10:00:00.000Z",
    },
  ]);

  const usage = await getBillingUsage(h.admin, {
    brandKey: "acme",
    range: "period",
    store: h.store,
    now: NOW,
  });
  assert.equal(usage.totalCredits, 175);
  assert.deepEqual(usage.groups, [
    { group: "scans", label: "AI visibility scans", credits: 45 },
    { group: "research", label: "Research", credits: 120 },
    { group: "ranks", label: "Rank tracking", credits: 10 },
  ]);
  assert.deepEqual(usage.recent, [
    {
      kind: "debit",
      credits: 120,
      action: "keywords.research.run",
      label: "Keyword research",
      brandKey: "acme",
      createdAt: "2026-12-20T10:00:00.000Z",
    },
  ]);
});

test("getBillingUsage returns an empty answer when the workspace has no account", async () => {
  const h = createHarness();
  const usage = await getBillingUsage(h.admin, {
    brandKey: "missing",
    range: "30d",
    store: h.store,
    now: NOW,
  });
  assert.deepEqual(usage, { groups: [], recent: [], totalCredits: 0 });
});

// ---------------------------------------------------------------------------
// Review fixes
// ---------------------------------------------------------------------------

test("subscriptionPatchFromEntity never copies creation-time notes into brands/credits", () => {
  const entity = {
    ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription),
    id: "sub_notes",
    status: "active",
    quantity: 7,
    notes: { brands: "1", credits: "1000" },
  };
  const patch = subscriptionPatchFromEntity(entity);
  assert.equal(patch.quantity, 7);
  assert.equal(patch.status, "active");
  assert.equal("brands" in patch, false);
  assert.equal("credits" in patch, false);
});

test("changePlan upgrade clears a scheduled downgrade and applies the new plan price on payment", async () => {
  const h = createHarness();
  const account = seedBase(h, {
    billing_mode: "invoice",
    brands: 2,
    credits_per_month: 1000,
    price_minor: 830720,
    tax_minor: 126720,
    pending_brands: 1,
    pending_credits: 1000,
    pending_effective_at: PERIOD_END,
  });
  const rzp = fakeRazorpay();
  const result = await changePlan(h.admin, {
    userId: "user_owner",
    email: "owner@acme.example",
    brandKey: "acme",
    input: { brands: 3, credits: 3000, idempotencyKey: "downgrade-then-upgrade" },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: MID_PERIOD,
  });
  assert.ok(result.checkout);
  if (result.checkout?.kind !== "order") return;
  const newPrice = priceFor({ brands: 3, credits: 3000 }, "INR", "month", ENV);
  const order = h.tables.billing_orders[0];
  const apply = order.apply as Record<string, unknown>;
  assert.equal(apply.priceMinor, newPrice.totalMinor);
  assert.equal(apply.taxMinor, newPrice.taxMinor);

  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.id = "pay_upgrade_invoice";
  payment.amount = result.checkout.amountMinor;
  payment.order_id = String(order.provider_order_id);
  payment.currency = "INR";
  const sync = syncRecorder();
  await applyCapturedPayment(h.admin, {
    accountId: String(account.id),
    payment,
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(account.brands, 3);
  assert.equal(account.credits_per_month, 3000);
  assert.equal(account.pending_brands, null);
  assert.equal(account.pending_credits, null);
  assert.equal(account.pending_effective_at, null);
  assert.equal(account.price_minor, newPrice.totalMinor);
  assert.equal(account.tax_minor, newPrice.taxMinor);
  const stored = await h.store.get(String(account.id));
  assert.ok(stored);
  const due = renewalDueAmount(stored, ENV);
  assert.equal(due.amountMinor, newPrice.totalMinor);
  assert.equal(due.taxMinor, newPrice.taxMinor);
  assert.equal(due.brands, 3);
  assert.equal(due.credits, 3000);
});

test("applyCapturedPayment retries scheduleRenewalQuantity on a duplicate upgrade payment", async () => {
  const h = createHarness();
  const account = seedBase(
    h,
    { brands: 2, credits_per_month: 1000, price_minor: 830720, tax_minor: 126720 },
    { activeSub: true },
  );
  h.seedOrder(String(account.id), {
    kind: "upgrade",
    provider_order_id: "order_upgrade_dup",
    amount_minor: 155760,
    tax_minor: 23760,
    currency: "INR",
    status: "paid",
    applied_at: NOW_ISO,
    apply: {
      brands: 2,
      credits: 1000,
      extraCredits: 0,
      priceMinor: 830720,
      taxMinor: 126720,
    },
  });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.id = "pay_upgrade_dup";
  payment.amount = 155760;
  payment.order_id = "order_upgrade_dup";
  payment.currency = "INR";
  const rzp = fakeRazorpay();
  await applyCapturedPayment(h.admin, {
    accountId: String(account.id),
    payment,
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: syncRecorder().fn,
  });
  assert.deepEqual(rzp.calls.updateSubscription, [
    { id: "sub_00000000000001", quantity: 8, schedule_change_at: "cycle_end" },
  ]);
  assert.equal(h.tables.billing_subscriptions[0].quantity, 8);
  assert.equal(h.tables.billing_subscriptions[0].brands, 2);
  assert.equal(h.tables.billing_subscriptions[0].credits, 1000);
});

test("scheduleRenewalQuantity is idempotent for card and UPI subscriptions", async () => {
  const card = createHarness();
  const cardAccount = seedBase(card, { brands: 2, credits_per_month: 1000 }, { activeSub: true });
  const cardRzp = fakeRazorpay();
  await scheduleRenewalQuantity(card.admin, {
    accountId: String(cardAccount.id),
    env: ENV,
    razorpay: cardRzp.client,
    store: card.store,
    now: NOW,
  });
  await scheduleRenewalQuantity(card.admin, {
    accountId: String(cardAccount.id),
    env: ENV,
    razorpay: cardRzp.client,
    store: card.store,
    now: NOW,
  });
  assert.equal(cardRzp.calls.updateSubscription?.length, 1);
  assert.equal(card.tables.billing_subscriptions.length, 1);
  assert.equal(card.tables.billing_subscriptions[0].quantity, 8);
  assert.equal(card.tables.billing_subscriptions[0].brands, 2);
  assert.equal(card.tables.billing_subscriptions[0].credits, 1000);

  const upi = createHarness();
  const upiAccount = seedBase(upi, { brands: 2, credits_per_month: 1000 }, { activeSub: true });
  upi.tables.billing_subscriptions[0].payment_method = "upi";
  const upiRzp = fakeRazorpay();
  await scheduleRenewalQuantity(upi.admin, {
    accountId: String(upiAccount.id),
    env: ENV,
    razorpay: upiRzp.client,
    store: upi.store,
    now: NOW,
  });
  await scheduleRenewalQuantity(upi.admin, {
    accountId: String(upiAccount.id),
    env: ENV,
    razorpay: upiRzp.client,
    store: upi.store,
    now: NOW,
  });
  assert.equal(upiRzp.calls.createSubscription?.length, 1);
  assert.equal(
    upi.tables.billing_subscriptions.filter((row) => row.replaces_id === upi.tables.billing_subscriptions[0].id).length,
    1,
  );
  assert.equal(upiAccount.reauth_subscription_id, "sub_new_00000001");
});

test("applyCapturedPayment handles deferred renewal and stale subscription charge results without error", async () => {
  const deferredHarness = createHarness();
  const invoiceAccount = seedBase(deferredHarness, {
    billing_mode: "invoice",
    current_period_end: PERIOD_END,
  });
  deferredHarness.seedOrder(String(invoiceAccount.id), {
    kind: "renewal",
    provider_order_id: "order_deferred",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  deferredHarness.rpcHandlers.billing_apply_order_paid = () => ({
    duplicate: false,
    deferred: true,
    account_id: String(invoiceAccount.id),
    kind: "renewal",
  });
  const deferredPayment = clone(fixture<RzpPayment>("payment.json"));
  deferredPayment.id = "pay_deferred";
  deferredPayment.amount = 519200;
  deferredPayment.order_id = "order_deferred";
  deferredPayment.currency = "INR";
  const deferredSync = syncRecorder();
  await applyCapturedPayment(deferredHarness.admin, {
    accountId: String(invoiceAccount.id),
    payment: deferredPayment,
    env: ENV,
    razorpay: fakeRazorpay().client,
    store: deferredHarness.store,
    now: NOW,
    syncSpendLimits: deferredSync.fn,
  });
  assert.equal(deferredSync.calls.length, 0);
  assert.equal(invoiceAccount.current_period_end, PERIOD_END);

  const staleHarness = createHarness();
  const subAccount = seedBase(staleHarness, { status: "active" }, { activeSub: true });
  staleHarness.rpcHandlers.billing_apply_subscription_charge = () => ({
    duplicate: false,
    stale: true,
    account_id: String(subAccount.id),
    granted: 0,
  });
  const stalePayment = clone(fixture<RzpPayment>("payment.json"));
  stalePayment.id = "pay_stale";
  stalePayment.amount = 519200;
  stalePayment.currency = "INR";
  stalePayment.subscription_id = "sub_00000000000001";
  const oldEntity = {
    ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription),
    id: "sub_00000000000001",
    current_start: 1764547200,
    current_end: 1767225600,
  };
  const staleSync = syncRecorder();
  await applyCapturedPayment(staleHarness.admin, {
    accountId: String(subAccount.id),
    payment: stalePayment,
    subscription: oldEntity,
    env: ENV,
    razorpay: fakeRazorpay().client,
    store: staleHarness.store,
    now: NOW,
    syncSpendLimits: staleSync.fn,
  });
  assert.equal(staleSync.calls.length, 0);
  assert.equal(staleHarness.tables.billing_subscriptions[0].current_end, PERIOD_END);
});

test("confirmCheckout handles a deferred renewal order without error", async () => {
  const h = createHarness();
  const account = seedBase(h, { billing_mode: "invoice", current_period_end: PERIOD_END });
  h.seedOrder(String(account.id), {
    kind: "renewal",
    provider_order_id: "order_confirm_defer",
    amount_minor: 519200,
    tax_minor: 79200,
    currency: "INR",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  h.rpcHandlers.billing_apply_order_paid = () => ({
    duplicate: false,
    deferred: true,
    account_id: String(account.id),
    kind: "renewal",
  });
  const payment = clone(fixture<RzpPayment>("payment.json"));
  payment.id = "pay_confirm_defer";
  payment.amount = 519200;
  payment.order_id = "order_confirm_defer";
  payment.currency = "INR";
  const rzp = fakeRazorpay({
    async fetchPayment(id) {
      return { ...payment, id };
    },
  });
  const signature = hmac(
    ENV.RAZORPAY_KEY_SECRET,
    "order_confirm_defer|pay_confirm_defer",
  );
  const sync = syncRecorder();
  const overview = await confirmCheckout(h.admin, {
    userId: "user_owner",
    brandKey: "acme",
    payload: {
      kind: "order",
      orderId: "order_confirm_defer",
      paymentId: "pay_confirm_defer",
      signature,
    },
    env: ENV,
    razorpay: rzp.client,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync.fn,
  });
  assert.equal(overview.managed, true);
  assert.equal(sync.calls.length, 0);
});
