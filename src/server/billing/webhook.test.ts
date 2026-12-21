import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountStore, BillingAccount } from "./accounts.ts";
import { handleRazorpayWebhook } from "./webhook.ts";
import type { RazorpayClient, RzpSubscription } from "./razorpay/client.ts";

function fixtureText(name: string): { text: string; json: Record<string, unknown> } {
  const url = new URL(`../../../tests/fixtures/f30/razorpay/${name}`, import.meta.url);
  const text = readFileSync(fileURLToPath(url), "utf8");
  return { text, json: JSON.parse(text) as Record<string, unknown> };
}

function fixture<T = Record<string, unknown>>(name: string): T {
  return fixtureText(name).json as T;
}

const ENV = {
  RAZORPAY_KEY_ID: "rzp_test_EXAMPLE_KEY",
  RAZORPAY_KEY_SECRET: "rzp_test_EXAMPLE_SECRET",
  RAZORPAY_WEBHOOK_SECRET: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
};
const WEBHOOK_SECRET = ENV.RAZORPAY_WEBHOOK_SECRET;
const NOW = new Date("2026-12-21T00:00:00.000Z");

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
    currency: (row.currency as BillingAccount["currency"]) ?? null,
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
  const tables: Record<string, Row[]> = {
    billing_accounts: [],
    billing_subscriptions: [],
    billing_orders: [],
    billing_payments: [],
    billing_webhook_events: [],
  };
  const rpcCalls: Array<{ name: string; args: Row }> = [];
  const rpcFailures = new Map<string, boolean>();
  const rpcResults: Record<string, unknown> = {};

  function rpcHandler(name: string, args: Row): unknown {
    if (rpcFailures.get(name)) throw new Error("db unavailable");
    if (Object.hasOwn(rpcResults, name)) return rpcResults[name];
    if (name === "billing_apply_subscription_charge") {
      const sub = tables.billing_subscriptions.find(
        (row) => row.provider_subscription_id === args.p_provider_subscription_id
      );
      if (!sub) throw new Error("subscription not found");
      if (
        tables.billing_payments.some(
          (row) => row.provider_payment_id === args.p_payment_id
        )
      ) {
        return { duplicate: true, account_id: sub.account_id, granted: 0 };
      }
      const account = tables.billing_accounts.find((row) => row.id === sub.account_id);
      if (!account) throw new Error("account not found");
      account.status = "active";
      account.billing_mode = "subscription";
      account.billing_interval = "month";
      account.currency = args.p_currency;
      account.brands = sub.brands;
      account.credits_per_month = sub.credits;
      account.current_period_start = args.p_period_start;
      account.current_period_end = args.p_period_end;
      tables.billing_payments.push({
        id: nextId("payrow"),
        account_id: sub.account_id,
        provider_payment_id: args.p_payment_id,
        order_id: null,
        subscription_id: sub.id,
        kind: "subscription_charge",
        amount_minor: args.p_amount_minor,
        tax_minor: args.p_tax_minor,
        currency: args.p_currency,
        status: "captured",
        method: args.p_method,
        period_start: args.p_period_start,
        period_end: args.p_period_end,
        created_at: NOW.toISOString(),
      });
      return { duplicate: false, account_id: sub.account_id, granted: sub.credits };
    }
    if (name === "billing_apply_order_paid") {
      const order = tables.billing_orders.find((row) => row.id === args.p_order);
      if (!order) throw new Error("order not found");
      const kind = String(order.kind);
      if (order.status === "paid") {
        return { duplicate: true, account_id: order.account_id, kind };
      }
      order.status = "paid";
      order.applied_at = NOW.toISOString();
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
        created_at: NOW.toISOString(),
      });
      const account = tables.billing_accounts.find((row) => row.id === order.account_id);
      if (!account) throw new Error("account not found");
      const apply = (order.apply ?? {}) as Row;
      if (kind === "first_period" || kind === "renewal") {
        account.status = "active";
        account.billing_mode = "invoice";
        account.billing_interval = apply.interval;
        account.currency = apply.currency;
        account.brands = apply.brands;
        account.credits_per_month = apply.credits;
        account.current_period_start = NOW.toISOString();
        account.current_period_end = "2027-01-21T00:00:00.000Z";
      } else if (kind === "upgrade") {
        account.brands = apply.brands;
        account.credits_per_month = apply.credits;
      }
      return { duplicate: false, account_id: order.account_id, kind };
    }
    throw new Error(`unknown rpc ${name}`);
  }

  const store = {
    async get(accountId: string) {
      const row = tables.billing_accounts.find((candidate) => candidate.id === accountId);
      return row ? toAccount(row) : null;
    },
    async update(accountId: string, patch: Row) {
      const row = tables.billing_accounts.find((candidate) => candidate.id === accountId);
      if (row) Object.assign(row, patch);
    },
  } as unknown as AccountStore;

  function exec(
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
    const matches = (row: Row) =>
      filters.every(([kind, col, value]) => {
        if (kind === "eq") return row[col] === value;
        if (kind === "neq") return row[col] !== value;
        if (kind === "not_is_null") return row[col] !== null && row[col] !== undefined;
        return String(row[col] ?? "") >= String(value);
      });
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
        if (table === "billing_webhook_events") {
          if (tables.billing_webhook_events.some((r) => r.event_id === row.event_id)) {
            return { data: null, error: { code: "23505", message: "duplicate event" } };
          }
          if (row.processed_at === undefined) row.processed_at = null;
          if (row.last_error === undefined) row.last_error = null;
          if (row.received_at === undefined) row.received_at = NOW.toISOString();
        }
        if (table === "billing_payments") {
          if (row.provider_payment_id) {
            if (tables.billing_payments.some((r) => r.provider_payment_id === row.provider_payment_id)) {
              return { data: null, error: { code: "23505", message: "duplicate payment" } };
            }
          }
          if (!row.id) row.id = nextId("payrow");
          if (!row.created_at) row.created_at = NOW.toISOString();
        }
        if (table === "billing_subscriptions" && !row.id) row.id = nextId("subrow");
        if (table === "billing_orders" && !row.id) row.id = nextId("ord");
        rows.push(row);
        if (selectCols) return { data: { ...row }, error: null };
      }
      return { data: null, error: null };
    }
    const patch = (payload ?? {}) as Row;
    for (const row of rows) {
      if (matches(row)) Object.assign(row, patch);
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
    const run = () => exec(table, op, payload, filters, orderSpec, limitN, mode, selectCols);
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
      neq(column: string, value: unknown) {
        filters.push(["neq", column, value]);
        return b;
      },
      not(column: string, operator: string, value: unknown) {
        if (operator !== "is" || value !== null) throw new Error(`unsupported not(${operator})`);
        filters.push(["not_is_null", column, null]);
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
      try {
        return Promise.resolve({ data: rpcHandler(name, args), error: null });
      } catch (err) {
        return Promise.resolve({ data: null, error: { message: String((err as Error).message) } });
      }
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
      current_period_start: "2026-12-01T00:00:00.000Z",
      current_period_end: "2026-12-31T00:00:00.000Z",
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
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
      ...overrides,
    };
    tables.billing_accounts.push(row);
    return row;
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
      current_start: "2026-12-01T00:00:00.000Z",
      current_end: "2026-12-31T00:00:00.000Z",
      charge_at: "2026-12-31T00:00:00.000Z",
      start_at: "2026-12-01T00:00:00.000Z",
      replaces_id: null,
      cancel_at_cycle_end: false,
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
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
      created_at: NOW.toISOString(),
      updated_at: NOW.toISOString(),
      ...overrides,
    };
    tables.billing_orders.push(row);
    return row;
  }

  return {
    admin,
    store,
    tables,
    rpcCalls,
    rpcFailures,
    rpcResults,
    seedAccount,
    seedSubscription,
    seedOrder,
    nextId,
  };
}

type Harness = ReturnType<typeof createHarness>;

function syncRecorder(failFirst = false) {
  const calls: string[] = [];
  let fail = failFirst;
  const fn = async (_admin: SupabaseClient, accountId: string) => {
    if (fail) {
      fail = false;
      throw new Error("sync failed");
    }
    calls.push(accountId);
    return { updated: 1 };
  };
  return { fn, calls };
}

function notifyRecorder() {
  const calls: Array<{ accountId: string; stage: string }> = [];
  return {
    calls,
    deps: {
      notifyPaymentFailed: async (_admin: SupabaseClient, accountId: string, stage: "retrying" | "halted") => {
        calls.push({ accountId, stage });
      },
    },
  };
}

function fakeRazorpay() {
  const calls: Record<string, unknown[]> = {};
  const client = {
    async cancelSubscription(id: string, input: unknown) {
      (calls.cancelSubscription ??= []).push({ id, ...(input as Row) });
      return { ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription), id, cancel_at_cycle_end: true };
    },
    async fetchSubscription(id: string) {
      (calls.fetchSubscription ??= []).push(id);
      return { ...(clone(fixture<RzpSubscription>("subscription.json")) as RzpSubscription), id };
    },
  } as unknown as RazorpayClient;
  return { client, calls };
}

async function post(
  h: Harness,
  rawBody: string,
  opts: {
    signature?: string | null;
    eventId?: string | null;
    sync?: ReturnType<typeof syncRecorder>["fn"];
    notify?: ReturnType<typeof notifyRecorder>["deps"];
    razorpay?: RazorpayClient;
  } = {}
) {
  const sync = opts.sync ?? syncRecorder().fn;
  const notify = opts.notify ?? notifyRecorder().deps;
  return handleRazorpayWebhook(h.admin, {
    rawBody,
    signature: opts.signature === undefined ? hmac(WEBHOOK_SECRET, rawBody) : opts.signature,
    eventId: opts.eventId === undefined ? "evt_test_1" : opts.eventId,
    env: ENV,
    razorpay: opts.razorpay,
    store: h.store,
    now: NOW,
    syncSpendLimits: sync,
    notify,
  });
}

// ---------------------------------------------------------------------------
// Signature and dedupe
// ---------------------------------------------------------------------------

test("webhook rejects a bad signature with 401 before parsing the body", async () => {
  const h = createHarness();
  const bad = await post(h, "{not json at all", { signature: "0".repeat(64), eventId: "evt_bad" });
  assert.equal(bad.status, 401);
  assert.equal(bad.body.code, "invalid_signature");
  assert.equal(h.tables.billing_webhook_events.length, 0, "no event is recorded for a bad signature");

  const missing = await post(h, "{}", { signature: null });
  assert.equal(missing.status, 401);
});

test("webhook answers 400 invalid_json for a validly signed non-JSON body", async () => {
  const h = createHarness();
  const out = await post(h, "{not json", { eventId: "evt_invalid_json" });
  assert.equal(out.status, 400);
  assert.equal(out.body.code, "invalid_json");
});

test("webhook verifies the HMAC of the raw body, not a re-serialised payload", async () => {
  const h = createHarness();
  const raw = fixtureText("webhook-order-paid.json").text;
  const reserialised = JSON.stringify(JSON.parse(raw));
  const out = await post(h, reserialised, { signature: hmac(WEBHOOK_SECRET, raw) });
  assert.equal(out.status, 401);
});

test("webhook dedupes on x-razorpay-event-id and marks processed events as 200 duplicates", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0 });
  h.seedSubscription(String(account.id), { status: "created", payment_method: null });
  h.seedOrder(String(account.id), { provider_order_id: "order_00000000000001" });
  const raw = fixtureText("webhook-order-paid.json").text;
  const sync = syncRecorder();

  const first = await post(h, raw, { eventId: "evt_order_1", sync: sync.fn });
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { ok: true });
  const row = h.tables.billing_webhook_events[0];
  assert.equal(row.event_id, "evt_order_1");
  assert.equal(row.event, "order.paid");
  assert.equal(row.attempts, 1);
  assert.equal(row.processed_at, NOW.toISOString());
  assert.equal(row.last_error, null);
  assert.equal(row.payload_sha256, createHash("sha256").update(raw, "utf8").digest("hex"));

  const second = await post(h, raw, { eventId: "evt_order_1", sync: sync.fn });
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { ok: true, duplicate: true });
  assert.equal(sync.calls.length, 1, "a duplicate event does not apply the payment again");
  assert.equal(h.tables.billing_webhook_events[0].attempts, 1);
});

test("webhook uses sha256(rawBody) as the event id when x-razorpay-event-id is missing", async () => {
  const h = createHarness();
  const raw = JSON.stringify({ event: "some.unknown.event", payload: {} });
  const out = await post(h, raw, { eventId: null });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ignored: true });
  const expectedId = createHash("sha256").update(raw, "utf8").digest("hex");
  assert.equal(h.tables.billing_webhook_events[0].event_id, expectedId);
});

test("webhook returns 500 on processing errors, records the error, and retries on the next delivery", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0 });
  h.seedOrder(String(account.id), { provider_order_id: "order_00000000000001" });
  const raw = fixtureText("webhook-order-paid.json").text;

  // Pre-existing unprocessed event from an earlier failed attempt.
  h.tables.billing_webhook_events.push({
    event_id: "evt_retry",
    event: "order.paid",
    payload_sha256: createHash("sha256").update(raw, "utf8").digest("hex"),
    attempts: 1,
    last_error: null,
    received_at: NOW.toISOString(),
    processed_at: null,
  });
  const failingSync = async () => {
    throw new Error("db sync failed");
  };
  const errors: unknown[][] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args);
  };
  let failed;
  try {
    failed = await post(h, raw, { eventId: "evt_retry", sync: failingSync });
  } finally {
    console.error = original;
  }
  assert.equal(failed.status, 500);
  assert.equal(failed.body.code, "webhook_failed");
  const failedRow = h.tables.billing_webhook_events[0];
  assert.equal(failedRow.attempts, 2);
  assert.equal(failedRow.processed_at, null);
  assert.match(String(failedRow.last_error), /^processing_error:/);
  assert.equal(errors.length, 1);
  const logLine = errors[0].map(String).join(" ");
  assert.match(logLine, /evt_retry/);
  assert.ok(!logLine.includes("owner@acme.example"), "logs carry the event id and code only");
  assert.ok(!logLine.includes("pay_00000000000001"), "logs never carry the payment id or payload");

  // The order RPC did not complete? It did, then sync failed. The retry is
  // idempotent at every layer and returns 200, marking the event processed.
  const sync = syncRecorder();
  const retried = await post(h, raw, { eventId: "evt_retry", sync: sync.fn });
  assert.equal(retried.status, 200);
  const doneRow = h.tables.billing_webhook_events[0];
  assert.equal(doneRow.attempts, 3);
  assert.equal(doneRow.processed_at, NOW.toISOString());
  assert.equal(doneRow.last_error, null);
  assert.equal(sync.calls.length, 1);

  const duplicate = await post(h, raw, { eventId: "evt_retry", sync: sync.fn });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.body, { ok: true, duplicate: true });
  assert.equal(doneRow.attempts, 3);
});

test("webhook processing errors from Razorpay RPC failures return 500 with code only", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0 });
  h.seedOrder(String(account.id), { provider_order_id: "order_00000000000001" });
  h.rpcFailures.set("billing_apply_order_paid", true);
  const raw = fixtureText("webhook-order-paid.json").text;
  const original = console.error;
  const logged: string[] = [];
  console.error = (...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  };
  let out;
  try {
    out = await post(h, raw, { eventId: "evt_rpc_fail" });
  } finally {
    console.error = original;
  }
  assert.equal(out.status, 500);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /billing_unavailable/);
  assert.ok(!logged[0].includes("owner@acme.example"));
  const row = h.tables.billing_webhook_events[0];
  assert.equal(row.processed_at, null);
  assert.match(String(row.last_error), /billing_unavailable/);
});

// ---------------------------------------------------------------------------
// subscription events
// ---------------------------------------------------------------------------

test("subscription.charged applies the captured payment and updates the account and period", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0, current_period_start: null, current_period_end: null });
  h.seedSubscription(String(account.id), { status: "created", payment_method: null, current_start: null, current_end: null });
  const raw = fixtureText("webhook-subscription-charged.json").text;
  const sync = syncRecorder();

  const out = await post(h, raw, { eventId: "evt_charged", sync: sync.fn });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  const rpc = h.rpcCalls.find((call) => call.name === "billing_apply_subscription_charge");
  assert.ok(rpc);
  assert.equal(rpc.args.p_provider_subscription_id, "sub_00000000000001");
  assert.equal(rpc.args.p_payment_id, "pay_00000000000001");
  assert.equal(rpc.args.p_amount_minor, 519200);
  assert.equal(rpc.args.p_tax_minor, 79200);
  assert.equal(rpc.args.p_currency, "INR");
  assert.equal(rpc.args.p_method, "card");
  assert.equal(
    rpc.args.p_period_start,
    new Date(1766275200 * 1000).toISOString()
  );
  assert.equal(rpc.args.p_period_end, new Date(1768953600 * 1000).toISOString());
  assert.equal(account.status, "active");
  assert.equal(account.billing_mode, "subscription");
  assert.equal(sync.calls.length, 1);
  assert.equal(sync.calls[0], account.id);
  const subRow = h.tables.billing_subscriptions[0];
  assert.equal(subRow.current_start, new Date(1766275200 * 1000).toISOString());
  assert.equal(subRow.current_end, new Date(1768953600 * 1000).toISOString());
  assert.equal(subRow.payment_method, "card");
  assert.equal(h.tables.billing_payments.length, 1);
  assert.equal(h.tables.billing_webhook_events[0].processed_at, NOW.toISOString());
});

test("subscription.charged ignores a subscription that does not belong to any local account", async () => {
  const h = createHarness();
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-subscription-charged.json").text, {
    eventId: "evt_unmatched_charge",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ignored: true });
  assert.equal(sync.calls.length, 0);
  assert.equal(h.rpcCalls.length, 0);
});

test("subscription.pending marks the account past_due, keeps service, syncs caps and emails retrying", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "active" });
  const sync = syncRecorder();
  const notify = notifyRecorder();
  const out = await post(h, fixtureText("webhook-subscription-pending.json").text, {
    eventId: "evt_pending",
    sync: sync.fn,
    notify: notify.deps,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  assert.equal(account.status, "past_due");
  assert.equal(h.tables.billing_subscriptions[0].status, "pending");
  assert.deepEqual(sync.calls, [account.id]);
  assert.deepEqual(notify.calls, [{ accountId: account.id, stage: "retrying" }]);
});

test("subscription.halted halts the account, syncs caps to zero and emails the halted stage", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "active" });
  const sync = syncRecorder();
  const notify = notifyRecorder();
  const out = await post(h, fixtureText("webhook-subscription-halted.json").text, {
    eventId: "evt_halted",
    sync: sync.fn,
    notify: notify.deps,
  });
  assert.equal(out.status, 200);
  assert.equal(account.status, "halted");
  assert.equal(h.tables.billing_subscriptions[0].status, "halted");
  assert.deepEqual(sync.calls, [account.id]);
  assert.deepEqual(notify.calls, [{ accountId: account.id, stage: "halted" }]);
});

test("subscription.cancelled cancels the account when no other live subscription remains", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "active" });
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-subscription-cancelled.json").text, {
    eventId: "evt_cancelled",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.equal(account.status, "cancelled");
  assert.equal(h.tables.billing_subscriptions[0].status, "cancelled");
  assert.deepEqual(sync.calls, [account.id]);
});

test("subscription.cancelled for a replaced old subscription leaves the account active", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  const old = h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_old",
    status: "active",
    cancel_at_cycle_end: true,
  });
  h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_new",
    status: "authenticated",
    replaces_id: old.id,
  });
  const sync = syncRecorder();
  const raw = fixtureText("webhook-subscription-cancelled.json").text;
  const event = JSON.parse(raw) as Record<string, unknown>;
  const payload = event.payload as Record<string, Record<string, Row>>;
  payload.subscription.entity.id = "sub_old";
  const body = JSON.stringify(event);
  const out = await post(h, body, {
    signature: hmac(WEBHOOK_SECRET, body),
    eventId: "evt_old_cancelled",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.equal(account.status, "active");
  assert.equal(old.status, "cancelled");
  assert.equal(sync.calls.length, 0, "no cap change while the replacement is live");
});

test("a processed signed body replayed under a new event id is a duplicate (review F30-R2-F2)", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "active" });
  const sync = syncRecorder();
  const notify = notifyRecorder();
  const raw = fixtureText("webhook-subscription-halted.json").text;
  const first = await post(h, raw, { eventId: "evt_halt_1", sync: sync.fn, notify: notify.deps });
  assert.equal(first.status, 200);
  // The account is reactivated afterwards; replaying the old halt must not halt it again.
  account.status = "active";
  const replay = await post(h, raw, { eventId: "evt_halt_REPLAY", sync: sync.fn, notify: notify.deps });
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, { ok: true, duplicate: true });
  assert.equal(account.status, "active");
  assert.equal(notify.calls.length, 1, "the replay sends no second email");
  assert.equal(h.tables.billing_webhook_events.length, 1, "the replay is not recorded as a new event");
});

test("subscription.halted from a superseded subscription leaves the account alone (review F30-R2-F3)", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  const old = h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_old",
    status: "active",
    cancel_at_cycle_end: true,
  });
  h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_new",
    status: "authenticated",
    replaces_id: old.id,
  });
  const sync = syncRecorder();
  const notify = notifyRecorder();
  const event = JSON.parse(fixtureText("webhook-subscription-halted.json").text) as Record<string, unknown>;
  const payload = event.payload as Record<string, Record<string, Row>>;
  payload.subscription.entity.id = "sub_old";
  const body = JSON.stringify(event);
  const out = await post(h, body, {
    signature: hmac(WEBHOOK_SECRET, body),
    eventId: "evt_old_halted",
    sync: sync.fn,
    notify: notify.deps,
  });
  assert.equal(out.status, 200);
  assert.equal(old.status, "halted", "the old row still records its own state");
  assert.equal(account.status, "active");
  assert.equal(sync.calls.length, 0);
  assert.equal(notify.calls.length, 0);
});

test("subscription.authenticated without a replacement updates the row status", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "created" });
  const event = {
    event: "subscription.authenticated",
    payload: {
      subscription: {
        entity: {
          id: "sub_00000000000001",
          plan_id: "plan_00000000000001",
          status: "authenticated",
          current_start: 1766275200,
          current_end: 1768953600,
          short_url: "https://rzp.io/i/AUTH",
        },
      },
    },
  };
  const body = JSON.stringify(event);
  const out = await post(h, body, { eventId: "evt_auth" });
  assert.equal(out.status, 200);
  const row = h.tables.billing_subscriptions[0];
  assert.equal(row.status, "authenticated");
  assert.equal(row.current_start, new Date(1766275200 * 1000).toISOString());
  assert.equal(row.short_url, "https://rzp.io/i/AUTH");
  assert.equal(account.status, "active");
});

test("subscription.authenticated for a replacement cancels the replaced subscription at cycle end", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  const old = h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_old",
    status: "active",
  });
  const replacement = h.seedSubscription(String(account.id), {
    provider_subscription_id: "sub_new",
    status: "created",
    replaces_id: old.id,
    payment_method: null,
  });
  account.reauth_subscription_id = "sub_new";
  const rzp = fakeRazorpay();
  const event = {
    event: "subscription.authenticated",
    payload: {
      subscription: {
        entity: {
          id: "sub_new",
          plan_id: "plan_00000000000001",
          status: "authenticated",
          quantity: 8,
          current_start: 1768953600,
          current_end: 1771545600,
          short_url: "https://rzp.io/i/NEW",
        },
      },
    },
  };
  const body = JSON.stringify(event);
  const out = await post(h, body, { eventId: "evt_reauth", razorpay: rzp.client });
  assert.equal(out.status, 200);
  assert.deepEqual(rzp.calls.cancelSubscription, [
    { id: "sub_old", cancel_at_cycle_end: 1 },
  ]);
  assert.equal(old.cancel_at_cycle_end, true);
  assert.equal(replacement.status, "authenticated");
  assert.equal(replacement.quantity, 8);
});

test("subscription.paused pauses the row and subscription.resumed reactivates a halted account", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedSubscription(String(account.id), { status: "active" });
  const pausedBody = JSON.stringify({
    event: "subscription.paused",
    payload: {
      subscription: { entity: { id: "sub_00000000000001", plan_id: "p1", status: "paused" } },
    },
  });
  const pausedOut = await post(h, pausedBody, { eventId: "evt_paused" });
  assert.equal(pausedOut.status, 200);
  assert.equal(h.tables.billing_subscriptions[0].status, "paused");
  assert.equal(account.status, "active");

  account.status = "halted";
  const sync = syncRecorder();
  const resumedBody = JSON.stringify({
    event: "subscription.resumed",
    payload: {
      subscription: { entity: { id: "sub_00000000000001", plan_id: "p1", status: "active" } },
    },
  });
  const resumedOut = await post(h, resumedBody, { eventId: "evt_resumed", sync: sync.fn });
  assert.equal(resumedOut.status, 200);
  assert.equal(account.status, "active");
  assert.equal(h.tables.billing_subscriptions[0].status, "active");
  assert.deepEqual(sync.calls, [account.id]);
});

test("subscription.updated stores changed quantity and status from the entity but ignores creation-time notes", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active", brands: 2, credits_per_month: 2000 });
  h.seedSubscription(String(account.id), {
    status: "active",
    quantity: 8,
    brands: 2,
    credits: 2000,
  });
  const body = JSON.stringify({
    event: "subscription.updated",
    payload: {
      subscription: {
        entity: {
          id: "sub_00000000000001",
          plan_id: "plan_00000000000001",
          status: "active",
          quantity: 9,
          notes: { brands: "1", credits: "1000" },
        },
      },
    },
  });
  const out = await post(h, body, { eventId: "evt_updated" });
  assert.equal(out.status, 200);
  const row = h.tables.billing_subscriptions[0];
  assert.equal(row.quantity, 9);
  assert.equal(row.brands, 2, "stale creation-time notes must not revert the upgraded plan");
  assert.equal(row.credits, 2000);
});

// ---------------------------------------------------------------------------
// order, payment link, payment and refund events
// ---------------------------------------------------------------------------

test("order.paid applies the order payment for a first_period invoice order", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0, current_period_start: null, current_period_end: null });
  const order = h.seedOrder(String(account.id), {
    provider_order_id: "order_00000000000001",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-order-paid.json").text, {
    eventId: "evt_order_paid",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  const rpc = h.rpcCalls.find((call) => call.name === "billing_apply_order_paid");
  assert.ok(rpc);
  assert.equal(rpc.args.p_order, order.id);
  assert.equal(rpc.args.p_payment_id, "pay_00000000000001");
  assert.equal(rpc.args.p_method, "card");
  assert.equal(order.status, "paid");
  assert.equal(account.status, "active");
  assert.equal(account.billing_mode, "invoice");
  assert.deepEqual(sync.calls, [account.id]);
});

test("payment_link.paid applies the order linked through provider_payment_link_id", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active", billing_mode: "invoice" });
  const order = h.seedOrder(String(account.id), {
    kind: "renewal",
    provider_payment_link_id: "plink_00000000000001",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-payment-link-paid.json").text, {
    eventId: "evt_link_paid",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  const rpc = h.rpcCalls.find((call) => call.name === "billing_apply_order_paid");
  assert.ok(rpc);
  assert.equal(rpc.args.p_order, order.id);
  assert.equal(rpc.args.p_payment_id, "pay_00000000000003");
  assert.equal(rpc.args.p_method, "upi");
  assert.equal(order.status, "paid");
  assert.deepEqual(sync.calls, [account.id]);
});

test("payment.captured applies an order payment and ignores unrelated payments", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "trial", billing_mode: null, currency: null, billing_interval: null, credits_per_month: 0 });
  const order = h.seedOrder(String(account.id), { provider_order_id: "order_cap_1" });
  const payment = fixture<Row>("payment.json");
  const body = JSON.stringify({
    event: "payment.captured",
    payload: {
      payment: {
        entity: { ...payment, id: "pay_cap_1", order_id: "order_cap_1" },
      },
    },
  });
  const out = await post(h, body, { eventId: "evt_cap" });
  assert.equal(out.status, 200);
  assert.equal(order.status, "paid");
  assert.equal(account.status, "active");

  const unrelated = JSON.stringify({
    event: "payment.captured",
    payload: { payment: { entity: { ...payment, id: "pay_other", order_id: "order_other" } } },
  });
  const ignoredOut = await post(h, unrelated, { eventId: "evt_cap_other" });
  assert.equal(ignoredOut.status, 200);
  assert.deepEqual(ignoredOut.body, { ignored: true });
});

test("payment.failed records a failed payment row and does not move the account", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.seedOrder(String(account.id), { provider_order_id: "order_00000000000001" });
  const out = await post(h, fixtureText("webhook-payment-failed.json").text, {
    eventId: "evt_failed",
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  const row = h.tables.billing_payments.find(
    (candidate) => candidate.provider_payment_id === "pay_00000000000004"
  );
  assert.ok(row);
  assert.equal(row.status, "failed");
  assert.equal(row.kind, "order");
  assert.equal(row.amount_minor, 519200);
  assert.equal(account.status, "active");

  // A retry with a new event id of the same payment does not duplicate the row.
  const again = await post(h, fixtureText("webhook-payment-failed.json").text, {
    eventId: "evt_failed_2",
  });
  assert.equal(again.status, 200);
  assert.equal(
    h.tables.billing_payments.filter((candidate) => candidate.provider_payment_id === "pay_00000000000004")
      .length,
    1
  );
});

test("refund.processed marks the payment refunded without clawing back credits", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  h.tables.billing_payments.push({
    id: "payrow_1",
    account_id: account.id,
    provider_payment_id: "pay_00000000000001",
    kind: "subscription_charge",
    amount_minor: 519200,
    tax_minor: 79200,
    currency: "INR",
    status: "captured",
    created_at: NOW.toISOString(),
  });
  const body = JSON.stringify({
    event: "refund.processed",
    payload: {
      refund: { entity: { id: "rfnd_1", payment_id: "pay_00000000000001", amount: 519200 } },
      payment: { entity: { id: "pay_00000000000001" } },
    },
  });
  const out = await post(h, body, { eventId: "evt_refund" });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  assert.equal(h.tables.billing_payments[0].status, "refunded");

  const other = JSON.stringify({
    event: "refund.processed",
    payload: { refund: { entity: { id: "rfnd_2", payment_id: "pay_unknown" } } },
  });
  const ignoredOut = await post(h, other, { eventId: "evt_refund_other" });
  assert.equal(ignoredOut.status, 200);
  assert.deepEqual(ignoredOut.body, { ignored: true });
});

test("unknown events are ignored with 200 and still marked processed", async () => {
  const h = createHarness();
  const body = JSON.stringify({ event: "account.updated", payload: {} });
  const out = await post(h, body, { eventId: "evt_unknown" });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ignored: true });
  assert.equal(h.tables.billing_webhook_events[0].processed_at, NOW.toISOString());
  const again = await post(h, body, { eventId: "evt_unknown" });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body, { ok: true, duplicate: true });
});

test("order.paid handles a deferred early renewal result without error", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active", billing_mode: "invoice" });
  const order = h.seedOrder(String(account.id), {
    kind: "renewal",
    provider_order_id: "order_00000000000001",
    apply: { brands: 1, credits: 1000, interval: "month", currency: "INR" },
  });
  h.rpcResults.billing_apply_order_paid = {
    duplicate: false,
    deferred: true,
    account_id: account.id,
    kind: "renewal",
  };
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-order-paid.json").text, {
    eventId: "evt_order_deferred",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  const rpc = h.rpcCalls.find((call) => call.name === "billing_apply_order_paid");
  assert.equal(rpc?.args.p_order, order.id);
  assert.equal(order.status, "created", "the RPC result is authoritative for deferral");
  assert.equal(sync.calls.length, 0);
});

test("subscription.charged handles a stale out-of-order charge result without error", async () => {
  const h = createHarness();
  const account = h.seedAccount({ status: "active" });
  const sub = h.seedSubscription(String(account.id), {
    status: "active",
    current_start: "2026-12-01T00:00:00.000Z",
    current_end: "2026-12-31T00:00:00.000Z",
  });
  h.rpcResults.billing_apply_subscription_charge = {
    duplicate: false,
    stale: true,
    account_id: account.id,
    granted: 0,
  };
  const sync = syncRecorder();
  const out = await post(h, fixtureText("webhook-subscription-charged.json").text, {
    eventId: "evt_charged_stale",
    sync: sync.fn,
  });
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { ok: true });
  assert.equal(sub.current_end, "2026-12-31T00:00:00.000Z", "stale events do not regress the row");
  assert.equal(sync.calls.length, 0);
});
