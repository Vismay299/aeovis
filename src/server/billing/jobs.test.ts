import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BILLING_BALANCES_PERIODIC,
  BILLING_BALANCES_TICK_KIND,
  BILLING_RECONCILE_PERIODIC,
  BILLING_RECONCILE_TICK_KIND,
  BILLING_RENEWALS_PERIODIC,
  BILLING_RENEWALS_TICK_KIND,
  registerBillingJobs,
  renewalIdempotencyKey,
  resetBillingJobDeps,
} from "./jobs.ts";
import type { AccountStore, BillingAccount } from "./accounts.ts";
import type { JobContext, StepOptions } from "../jobs/types.ts";
import { DB_STEP, READ_STEP, SINGLE_ATTEMPT } from "../jobs/stepConfigs.ts";
import { getJobDefinition } from "../jobs/registry.ts";
import { listPeriodics } from "../jobs/periodic.ts";
import type { JobStore } from "../jobs/store.ts";
import type { RazorpayClient } from "./razorpay/client.ts";
import type { LocalSubscriptionRow } from "./ops.ts";

const NOW = new Date("2026-12-21T10:00:00.000Z");
const DAY_MS = 86_400_000;

function isoAt(offsetMs: number): string {
  return new Date(NOW.getTime() + offsetMs).toISOString();
}

function baseAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "acc-1",
    ownerUserId: "owner-1",
    status: "active",
    billingMode: "invoice",
    currency: "USD",
    interval: "month",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 5000,
    taxMinor: 0,
    currentPeriodStart: isoAt(-30 * DAY_MS),
    currentPeriodEnd: isoAt(3 * DAY_MS),
    nextGrantAt: null,
    pendingBrands: null,
    pendingCredits: null,
    pendingEffectiveAt: null,
    reauthSubscriptionId: null,
    cancelAtPeriodEnd: false,
    trialScanUsed: false,
    billingEmail: null,
    billingName: null,
    billingCountry: null,
    gstin: null,
    compNote: null,
    creditsLowNotifiedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

function recordingCtx() {
  const steps: Array<{ name: string; opts: StepOptions }> = [];
  const ctx = {
    jobId: "job-1",
    brandKey: "",
    payload: {},
    trigger: "system",
    step: {
      async do<T>(name: string, opts: StepOptions, fn: () => Promise<T>): Promise<T> {
        steps.push({ name, opts });
        return await fn();
      },
      async sleep(): Promise<void> {},
    },
    async progress(): Promise<void> {},
  };
  return { ctx: ctx as unknown as JobContext<unknown>, steps };
}

test("jobs self-register three periodics and their tick kinds with expected intervals", () => {
  const periodics = listPeriodics();
  const byName = new Map(periodics.map((task) => [task.name, task]));
  assert.equal(byName.get(BILLING_BALANCES_PERIODIC)?.everySeconds, 600);
  assert.equal(byName.get(BILLING_RENEWALS_PERIODIC)?.everySeconds, 900);
  assert.equal(byName.get(BILLING_RECONCILE_PERIODIC)?.everySeconds, 3600);
  for (const kind of [
    BILLING_BALANCES_TICK_KIND,
    BILLING_RENEWALS_TICK_KIND,
    BILLING_RECONCILE_TICK_KIND,
  ]) {
    assert.ok(getJobDefinition(kind), `${kind} must be defined`);
  }
  // Re-registering is idempotent.
  assert.doesNotThrow(() => registerBillingJobs());
});

test("periodics enqueue one system job per window with a per-window dedupe key", async (t) => {
  t.after(() => resetBillingJobDeps());
  const enqueued: Array<Record<string, unknown>> = [];
  const continued: string[] = [];
  const fakeStore = {
    async enqueue(args: Record<string, unknown>) {
      enqueued.push(args);
      return { jobId: "job-new", deduped: false, conflictJobId: null };
    },
  } as unknown as JobStore;
  registerBillingJobs({
    store: fakeStore,
    selfContinue: (jobId: string) => {
      continued.push(jobId);
      return undefined;
    },
  });

  const tasks = new Map(listPeriodics().map((task) => [task.name, task]));
  const expected = [
    [BILLING_BALANCES_PERIODIC, BILLING_BALANCES_TICK_KIND, 600],
    [BILLING_RENEWALS_PERIODIC, BILLING_RENEWALS_TICK_KIND, 900],
    [BILLING_RECONCILE_PERIODIC, BILLING_RECONCILE_TICK_KIND, 3600],
  ] as const;

  for (const [periodicName, kind, everySeconds] of expected) {
    enqueued.length = 0;
    continued.length = 0;
    const task = tasks.get(periodicName);
    assert.ok(task, `${periodicName} registered`);
    await task.run(NOW);
    await task.run(new Date(NOW.getTime() + 30_000));
    await task.run(new Date(NOW.getTime() + everySeconds * 1000));
    assert.equal(enqueued.length, 3);
    assert.equal(enqueued[0].kind, kind);
    assert.equal(enqueued[0].trigger, "system");
    assert.equal(enqueued[0].brandKey, null);
    assert.deepEqual(enqueued[0].payload, {});
    const slot = Math.floor(NOW.getTime() / (everySeconds * 1000));
    assert.equal(enqueued[0].dedupeKey, `${periodicName}:${slot}`);
    assert.equal(enqueued[1].dedupeKey, enqueued[0].dedupeKey);
    assert.notEqual(enqueued[2].dedupeKey, enqueued[0].dedupeKey);
    assert.equal(continued.length, 3);
  }
});

test("billing.balances.tick fetches with READ_STEP, evaluates with DB_STEP and prunes old snapshots", async (t) => {
  t.after(() => resetBillingJobDeps());
  const pruned: Array<Record<string, unknown>> = [];
  let insertedSnapshotTable = "";
  const admin = {
    from(table: string) {
      insertedSnapshotTable = table;
      return {
        delete() {
          return {
            lt(column: string, value: string) {
              pruned.push({ table, column, value });
              return Promise.resolve({ data: null, error: null });
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;

  const fetchCalls: unknown[] = [];
  const evaluateCalls: unknown[] = [];
  const outcome = {
    float: {
      pools: [
        {
          provider: "dataforseo" as const,
          balanceUsd: 500,
          fetchedAt: NOW.toISOString(),
          ok: true,
          committedUsd: 10,
          headroomUsd: 490,
          status: "ok" as const,
        },
      ],
      soloPlansCoverable: 10,
    },
    controls: {
      purchasesPaused: true,
      autoPaused: true,
      pausedReason: "shortfall",
      updatedAt: null,
      updatedBy: "billing.float",
    },
    shortfall: false,
    accounts: [],
    totals: { payingAccounts: 1, mrrUsd: 50 },
    alertsSent: false,
  };

  registerBillingJobs({
    admin,
    env: { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
    now: () => NOW,
    fetchBalances: (async (i: unknown) => {
      fetchCalls.push(i);
      return {
        dataforseo: { ok: true, balanceUsd: 500, errorCode: null },
        openrouter: { ok: false, balanceUsd: null, errorCode: "timeout" },
      };
    }) as never,
    evaluateFloat: (async (...args: unknown[]) => {
      evaluateCalls.push(args);
      return outcome;
    }) as never,
  });

  const { ctx, steps } = recordingCtx();
  const def = getJobDefinition(BILLING_BALANCES_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);

  assert.equal(fetchCalls.length, 1);
  assert.deepEqual(fetchCalls[0], {
    env: { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
  });
  assert.equal(evaluateCalls.length, 1);
  const evalArgs = evaluateCalls[0] as unknown[];
  assert.equal(evalArgs[0], admin);
  assert.deepEqual(evalArgs[1], { BILLING_FLOAT_MIN_HEADROOM_USD: "25" });
  assert.equal(evalArgs[2], NOW);
  assert.deepEqual(evalArgs[3], {
    balances: {
      dataforseo: { ok: true, balanceUsd: 500, errorCode: null },
      openrouter: { ok: false, balanceUsd: null, errorCode: "timeout" },
    },
  });

  assert.equal(steps.length, 2);
  assert.deepEqual(
    steps.map((s) => [s.name, s.opts]),
    [
      ["fetch-balances", READ_STEP],
      ["evaluate-float", DB_STEP],
    ],
  );
  assert.equal(pruned.length, 1);
  assert.equal(pruned[0].table, "provider_balance_snapshots");
  assert.equal(pruned[0].column, "fetched_at");
  assert.equal(
    pruned[0].value,
    new Date(NOW.getTime() - 90 * DAY_MS).toISOString(),
  );
  assert.equal(insertedSnapshotTable, "provider_balance_snapshots");

  assert.deepEqual(result, {
    result: {
      float: outcome.float,
      shortfall: false,
      controls: { purchasesPaused: true, autoPaused: true },
    },
  });
  assert.equal(JSON.stringify(result).includes("owner"), false);
});

type OrderRow = Record<string, unknown>;

function renewalsAdmin(
  existing: Record<string, OrderRow>,
  opts: { paidUnapplied?: OrderRow[] } = {},
) {
  const orderInserts: OrderRow[] = [];
  const orderUpdates: Array<{ id: unknown; patch: OrderRow }> = [];
  const subUpdates: Array<{ accountId: unknown; statuses: unknown; patch: OrderRow }> = [];

  const admin = {
    from(table: string) {
      if (table === "billing_orders") {
        return {
          select() {
            const filters: Record<string, unknown> = {};
            const chain = {
              eq(column: string, value: unknown) {
                filters[column] = value;
                return chain;
              },
              async maybeSingle() {
                const key = String(filters.idempotency_key ?? "");
                return { data: existing[key] ?? null, error: null };
              },
              then(
                resolve: (v: unknown) => unknown,
                reject?: (e: unknown) => unknown,
              ) {
                const rows = (opts.paidUnapplied ?? []).filter((row) =>
                  Object.entries(filters).every(([col, value]) => row[col] === value),
                );
                return Promise.resolve({ data: rows, error: null }).then(resolve, reject);
              },
            };
            return chain;
          },
          insert(row: OrderRow) {
            orderInserts.push(row);
            return Promise.resolve({ data: null, error: null });
          },
          update(patch: OrderRow) {
            const filters: Record<string, unknown> = {};
            let recorded = false;
            const chain = {
              eq(column: string, value: unknown) {
                filters[column] = value;
                return chain;
              },
              then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
                if (!recorded) {
                  recorded = true;
                  orderUpdates.push({ id: filters.id, patch });
                }
                return Promise.resolve({ data: null, error: null }).then(resolve, reject);
              },
            };
            return chain;
          },
        };
      }
      if (table === "billing_subscriptions") {
        return {
          update(patch: OrderRow) {
            const filters: Record<string, unknown> = {};
            const chain = {
              eq(column: string, value: unknown) {
                filters[column] = value;
                return chain;
              },
              in(column: string, values: unknown) {
                filters[column] = values;
                subUpdates.push({
                  accountId: filters.account_id,
                  statuses: values,
                  patch,
                });
                return Promise.resolve({ data: null, error: null });
              },
            };
            return chain;
          },
        };
      }
      throw new Error(`unexpected table ${table}`);
    },
  } as unknown as SupabaseClient;

  return { admin, orderInserts, orderUpdates, subUpdates };
}

function mutableAccountsStore(initial: BillingAccount[]) {
  let accounts = initial.map((a) => ({ ...a }));
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const store = {
    async listForOps() {
      return accounts.map((a) => ({ ...a }));
    },
    async get(id: string) {
      const found = accounts.find((a) => a.id === id);
      return found ? { ...found } : null;
    },
    async update(id: string, patch: Record<string, unknown>) {
      updates.push({ id, patch });
      accounts = accounts.map((a) =>
        a.id === id && typeof patch.status === "string"
          ? { ...a, status: patch.status as BillingAccount["status"] }
          : a,
      );
    },
  };
  return { store: store as unknown as AccountStore, updates, accounts: () => accounts };
}

function fakeRazorpay(overrides: Partial<RazorpayClient> = {}) {
  const orders: Array<Record<string, unknown>> = [];
  const links: Array<Record<string, unknown>> = [];
  const client: RazorpayClient = {
    async createOrder(input: Record<string, unknown>) {
      orders.push(input);
      return {
        id: `order-provider-${String(input.receipt)}`,
        amount: Number(input.amount),
        currency: String(input.currency),
        receipt: String(input.receipt),
      };
    },
    async createPaymentLink(input: Record<string, unknown>) {
      links.push(input);
      return {
        id: `plink-${String(input.reference_id)}`,
        short_url: `https://rzp.io/i/${String(input.reference_id)}`,
      };
    },
    ...overrides,
  } as unknown as RazorpayClient;
  return { client, orders, links };
}

test("billing.renewals.tick creates invoice renewal links, halts unpaid accounts, cancels and syncs", async (t) => {
  t.after(() => resetBillingJobDeps());
  const dueIso = isoAt(3 * DAY_MS);
  const retryIso = isoAt(4 * DAY_MS);
  const paidIso = isoAt(2 * DAY_MS);
  const dueAccount = baseAccount({ id: "inv-due", currentPeriodEnd: dueIso });
  const paidOrderAccount = baseAccount({
    id: "inv-paid-order",
    currentPeriodEnd: paidIso,
  });
  const retryAccount = baseAccount({ id: "inv-retry", currentPeriodEnd: retryIso });
  const graceAccount = baseAccount({
    id: "inv-grace",
    currentPeriodEnd: isoAt(-5 * DAY_MS),
  });
  const cancelAccount = baseAccount({
    id: "cancel-due",
    cancelAtPeriodEnd: true,
    currentPeriodEnd: isoAt(-3600_000),
  });
  const farAccount = baseAccount({
    id: "inv-far",
    currentPeriodEnd: isoAt(30 * DAY_MS),
  });
  const subAccount = baseAccount({
    id: "sub-ok",
    billingMode: "subscription",
    currentPeriodEnd: isoAt(2 * DAY_MS),
  });

  const { admin, orderInserts, orderUpdates, subUpdates } = renewalsAdmin({
    [renewalIdempotencyKey("inv-paid-order", paidIso)]: {
      id: "order-paid-existing",
      status: "created",
      provider_order_id: "order-provider-paid",
      provider_payment_link_id: "plink-paid",
      short_url: "https://rzp.io/i/paid",
      amount_minor: 5000,
      currency: "USD",
      expires_at: isoAt(30 * DAY_MS),
    },
    [renewalIdempotencyKey("inv-retry", retryIso)]: {
      id: "order-retry-existing",
      status: "created",
      provider_order_id: null,
      provider_payment_link_id: null,
      short_url: null,
      amount_minor: 5000,
      currency: "USD",
      expires_at: isoAt(4 * DAY_MS + 3 * DAY_MS),
    },
  });

  const fixture = mutableAccountsStore([
    dueAccount,
    paidOrderAccount,
    retryAccount,
    graceAccount,
    cancelAccount,
    farAccount,
    subAccount,
  ]);
  const { client, orders, links } = fakeRazorpay();
  const renewed: Array<{ accountId: string; link: string }> = [];
  const failedNotices: Array<{ accountId: string; stage: string }> = [];
  const lowSweeps: string[] = [];
  const synced: string[] = [];

  registerBillingJobs({
    admin,
    accountStore: fixture.store,
    env: {},
    now: () => NOW,
    razorpay: client,
    newId: () => "order-new-1",
    ownerEmail: async () => "owner@example.test",
    notifyRenewalDue: (async (_admin: SupabaseClient, accountId: string, link: string) => {
      renewed.push({ accountId, link });
    }) as never,
    notifyPaymentFailed: (async (_admin: SupabaseClient, accountId: string, stage: string) => {
      failedNotices.push({ accountId, stage });
    }) as never,
    notifyCreditsLow: (async (_admin: SupabaseClient, accountId: string) => {
      lowSweeps.push(accountId);
    }) as never,
    syncSpendLimits: (async (_admin: SupabaseClient, accountId: string) => {
      synced.push(accountId);
      return { updated: 1 };
    }) as never,
  });

  const { ctx, steps } = recordingCtx();
  const def = getJobDefinition(BILLING_RENEWALS_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);

  // Cancellation happens for cancel-at-period-end past period end.
  const cancelStep = steps.find((s) => s.name === "cancel:cancel-due");
  assert.ok(cancelStep);
  assert.equal(cancelStep.opts, DB_STEP);
  assert.deepEqual(
    fixture.updates.find((u) => u.id === "cancel-due")?.patch,
    { status: "cancelled" },
  );
  assert.equal(subUpdates.length, 1);
  assert.equal(subUpdates[0].accountId, "cancel-due");
  assert.equal(subUpdates[0].patch.status, "cancelled");

  // Invoice renewal order + payment link for inv-due.
  const prepare = steps.find((s) => s.name === "renewal-prepare:inv-due");
  const link = steps.find((s) => s.name === "renewal-link:inv-due");
  const save = steps.find((s) => s.name === "renewal-save:inv-due");
  assert.equal(prepare?.opts, DB_STEP);
  assert.equal(link?.opts, SINGLE_ATTEMPT);
  assert.equal(save?.opts, DB_STEP);
  assert.equal(link?.opts.billed, true);
  assert.equal(link?.opts.retries, 0);

  const dueInsert = orderInserts.find((row) => row.account_id === "inv-due");
  assert.ok(dueInsert);
  assert.equal(dueInsert.id, "order-new-1");
  assert.equal(dueInsert.kind, "renewal");
  assert.equal(dueInsert.amount_minor, 5000);
  assert.equal(dueInsert.tax_minor, 0);
  assert.equal(dueInsert.currency, "USD");
  assert.equal(dueInsert.status, "created");
  assert.deepEqual(dueInsert.apply, {
    brands: 1,
    credits: 1000,
    interval: "month",
    currency: "USD",
  });
  assert.equal(dueInsert.idempotency_key, `renewal:inv-due:${dueIso}`);
  assert.equal(dueInsert.expires_at, new Date(Date.parse(dueIso) + 3 * DAY_MS).toISOString());

  const dueOrderCall = orders.find((o) => o.receipt === "order-new-1");
  assert.ok(dueOrderCall);
  assert.equal(dueOrderCall.amount, 5000);
  assert.equal(dueOrderCall.currency, "USD");
  assert.deepEqual(dueOrderCall.notes, {
    account_id: "inv-due",
    order_id: "order-new-1",
    kind: "renewal",
  });
  const dueLinkCall = links.find((l) => l.reference_id === "order-new-1");
  assert.ok(dueLinkCall);
  assert.equal(dueLinkCall.amount, 5000);
  assert.deepEqual(dueLinkCall.notify, { email: true, sms: false });
  assert.equal(dueLinkCall.reminder_enable, true);
  assert.equal((dueLinkCall.customer as { email?: string }).email, "owner@example.test");
  assert.equal(dueLinkCall.expire_by, Math.floor(Date.parse(String(dueInsert.expires_at)) / 1000));

  const dueUpdate = orderUpdates.find((u) => u.id === "order-new-1");
  assert.ok(dueUpdate);
  assert.equal(dueUpdate.patch.provider_order_id, "order-provider-order-new-1");
  assert.equal(dueUpdate.patch.provider_payment_link_id, "plink-order-new-1");
  assert.equal(dueUpdate.patch.short_url, "https://rzp.io/i/order-new-1");
  assert.deepEqual(renewed, [
    { accountId: "inv-due", link: "https://rzp.io/i/order-new-1" },
    { accountId: "inv-retry", link: "https://rzp.io/i/order-retry-existing" },
  ]);

  // Existing order with a link is skipped.
  assert.equal(steps.some((s) => s.name === "renewal-link:inv-paid-order"), false);
  assert.equal(orderInserts.some((row) => row.account_id === "inv-paid-order"), false);

  // Existing created order without a link is reused instead of duplicated.
  assert.equal(orderInserts.some((row) => row.account_id === "inv-retry"), false);
  const retryOrderCall = orders.find((o) => o.receipt === "order-retry-existing");
  assert.ok(retryOrderCall);
  const retryUpdate = orderUpdates.find((u) => u.id === "order-retry-existing");
  assert.ok(retryUpdate);
  assert.equal(retryUpdate.patch.provider_payment_link_id, "plink-order-retry-existing");

  // Past-grace invoice account is halted and its open renewal orders expire.
  const haltStep = steps.find((s) => s.name === "halt:inv-grace");
  assert.equal(haltStep?.opts, DB_STEP);
  assert.deepEqual(
    fixture.updates.find((u) => u.id === "inv-grace")?.patch,
    { status: "halted" },
  );
  assert.deepEqual(failedNotices, [{ accountId: "inv-grace", stage: "halted" }]);
  const expireUpdate = orderUpdates.find(
    (u) => u.patch.status === "expired",
  );
  assert.ok(expireUpdate);

  // Accounts outside the window are untouched.
  assert.equal(steps.some((s) => s.name.startsWith("renewal-prepare:inv-far")), false);
  assert.equal(steps.some((s) => s.name.startsWith("renewal-prepare:sub-ok")), false);

  // Credit-low sweep covers current active/past_due/comped accounts only.
  assert.deepEqual(lowSweeps.sort(), [
    "inv-due",
    "inv-far",
    "inv-paid-order",
    "inv-retry",
    "sub-ok",
  ]);

  // Changed accounts (cancelled + halted) got their spend caps synced.
  assert.deepEqual(synced.sort(), ["cancel-due", "inv-grace"]);

  assert.deepEqual(result.status, "completed");
  assert.deepEqual(result.result, {
    renewalsCreated: 2,
    halted: 1,
    cancelled: 1,
    creditsChecked: 5,
    limitsSynced: 2,
    failures: [],
  });
});

test("billing.renewals.tick treats a paid-but-unapplied renewal as paid (no second link, no halt)", async (t) => {
  t.after(() => resetBillingJobDeps());
  const windowAccount = baseAccount({ id: "inv-paid-window", currentPeriodEnd: isoAt(2 * DAY_MS) });
  const overdueAccount = baseAccount({ id: "inv-paid-overdue", currentPeriodEnd: isoAt(-5 * DAY_MS) });
  const { admin, orderInserts } = renewalsAdmin(
    {},
    {
      paidUnapplied: [
        { account_id: "inv-paid-window", kind: "renewal", status: "paid", applied_at: null },
        { account_id: "inv-paid-overdue", kind: "renewal", status: "paid", applied_at: null },
      ],
    },
  );
  const fixture = mutableAccountsStore([windowAccount, overdueAccount]);
  const { client, orders, links } = fakeRazorpay();
  const failedNotices: string[] = [];
  const renewed: string[] = [];

  registerBillingJobs({
    admin,
    accountStore: fixture.store,
    env: {},
    now: () => NOW,
    razorpay: client,
    ownerEmail: async () => "owner@example.test",
    notifyRenewalDue: (async (_admin: SupabaseClient, accountId: string) => {
      renewed.push(accountId);
    }) as never,
    notifyPaymentFailed: (async (_admin: SupabaseClient, accountId: string, stage: string) => {
      failedNotices.push(`${accountId}:${stage}`);
    }) as never,
    notifyCreditsLow: (async () => {}) as never,
    syncSpendLimits: (async () => ({ updated: 1 })) as never,
  });

  const { ctx, steps } = recordingCtx();
  const def = getJobDefinition(BILLING_RENEWALS_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);

  assert.equal(steps.some((s) => s.name.startsWith("renewal-prepare:")), false);
  assert.equal(steps.some((s) => s.name.startsWith("renewal-link:")), false);
  assert.equal(steps.some((s) => s.name.startsWith("halt:")), false);
  assert.equal(orderInserts.length, 0, "no second renewal order is created");
  assert.equal(orders.length, 0);
  assert.equal(links.length, 0);
  assert.equal(renewed.length, 0);
  assert.equal(failedNotices.length, 0);
  assert.equal(fixture.updates.length, 0, "neither account is halted");
  assert.deepEqual(result, {
    status: "completed",
    result: {
      renewalsCreated: 0,
      halted: 0,
      cancelled: 0,
      creditsChecked: 2,
      limitsSynced: 0,
      failures: [],
    },
  });
});

test("billing.renewals.tick isolates a Razorpay failure into a partial result", async (t) => {
  t.after(() => resetBillingJobDeps());
  const account = baseAccount({ id: "inv-fail", currentPeriodEnd: isoAt(2 * DAY_MS) });
  const { admin, orderInserts } = renewalsAdmin({});
  const fixture = mutableAccountsStore([account]);
  const { client, links } = fakeRazorpay({
    async createOrder() {
      const err = Object.assign(new Error("provider down"), {
        status: 502,
        code: "payment_provider_error",
      });
      throw err;
    },
  });

  registerBillingJobs({
    admin,
    accountStore: fixture.store,
    env: {},
    now: () => NOW,
    razorpay: client,
    newId: () => "order-fail-1",
    ownerEmail: async () => null,
    notifyRenewalDue: (async () => {}) as never,
    notifyPaymentFailed: (async () => {}) as never,
    notifyCreditsLow: (async () => {}) as never,
    syncSpendLimits: (async () => ({ updated: 0 })) as never,
  });

  const { ctx } = recordingCtx();
  const def = getJobDefinition(BILLING_RENEWALS_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);

  assert.equal(orderInserts.length, 1);
  assert.equal(links.length, 0);
  assert.equal(result.status, "partial");
  assert.deepEqual((result.result as { failures: string[] }).failures, [
    "renewal:inv-fail",
  ]);
});

function reconcileAdmin(staleRows: LocalSubscriptionRow[]) {
  const query: Record<string, unknown> = {};
  const admin = {
    from(table: string) {
      if (table !== "billing_subscriptions") throw new Error(`unexpected table ${table}`);
      const chain = {
        select(columns: string) {
          query.columns = columns;
          return chain;
        },
        in(column: string, values: unknown) {
          query[`in:${column}`] = values;
          return chain;
        },
        lt(column: string, value: unknown) {
          query[`lt:${column}`] = value;
          return chain;
        },
        order(column: string, opts: unknown) {
          query[`order:${column}`] = opts;
          return chain;
        },
        limit(value: number) {
          query.limit = value;
          return chain;
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          return Promise.resolve({ data: staleRows, error: null }).then(resolve, reject);
        },
      };
      return chain;
    },
  } as unknown as SupabaseClient;
  return { admin, query };
}

function staleRow(id: string, accountId: string): LocalSubscriptionRow {
  return {
    id,
    account_id: accountId,
    provider_subscription_id: `provider_${id}`,
    status: "active",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
  };
}

test("billing.reconcile.tick refreshes stale subscriptions and reports partial failures", async (t) => {
  t.after(() => resetBillingJobDeps());
  const rows = [staleRow("sub-row-1", "acc-1"), staleRow("sub-row-2", "acc-2"), staleRow("sub-row-3", "acc-3")];
  const { admin, query } = reconcileAdmin(rows);
  const fetched: string[] = [];
  const applied: Array<{ subscriptionId: string; remoteStatus: string; accountId: string }> = [];
  const client = {
    async fetchSubscription(id: string) {
      fetched.push(id);
      if (id === "provider_sub-row-3") {
        const err = Object.assign(new Error("down"), {
          status: 502,
          code: "payment_provider_error",
        });
        throw err;
      }
      return { id, plan_id: "plan_1", status: id === "provider_sub-row-1" ? "active" : "halted" };
    },
  } as unknown as RazorpayClient;
  const fixture = mutableAccountsStore([baseAccount({ id: "acc-1", status: "past_due" })]);

  registerBillingJobs({
    admin,
    accountStore: fixture.store,
    env: {},
    now: () => NOW,
    razorpay: client,
    applyRemoteSubscription: (async (_admin: SupabaseClient, i: Record<string, unknown>) => {
      const sub = i.subscription as LocalSubscriptionRow;
      const remote = i.remote as { status: string };
      applied.push({
        subscriptionId: sub.id,
        remoteStatus: remote.status,
        accountId: sub.account_id,
      });
      return { updated: true, accountStatusChanged: true };
    }) as never,
  });

  const { ctx, steps } = recordingCtx();
  const def = getJobDefinition(BILLING_RECONCILE_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);

  assert.deepEqual(query["in:status"], [
    "created",
    "authenticated",
    "active",
    "pending",
    "halted",
  ]);
  assert.equal(
    query["lt:updated_at"],
    new Date(NOW.getTime() - 6 * 60 * 60 * 1000).toISOString(),
  );
  assert.equal(query.limit, 50);
  assert.equal(JSON.stringify(query.columns).includes("apply"), false);

  assert.deepEqual(fetched, [
    "provider_sub-row-1",
    "provider_sub-row-2",
    "provider_sub-row-3",
  ]);
  assert.deepEqual(applied, [
    { subscriptionId: "sub-row-1", remoteStatus: "active", accountId: "acc-1" },
    { subscriptionId: "sub-row-2", remoteStatus: "halted", accountId: "acc-2" },
  ]);

  assert.equal(
    steps.find((s) => s.name === "reconcile-fetch:sub-row-1")?.opts,
    READ_STEP,
  );
  assert.equal(
    steps.find((s) => s.name === "reconcile-apply:sub-row-1")?.opts,
    DB_STEP,
  );

  assert.equal(result.status, "partial");
  assert.deepEqual(result.result, { checked: 3, updated: 2, failed: 1 });
});

test("billing.reconcile.tick does no provider work when nothing is stale", async (t) => {
  t.after(() => resetBillingJobDeps());
  const { admin } = reconcileAdmin([]);
  let fetched = false;
  registerBillingJobs({
    admin,
    env: {},
    now: () => NOW,
    razorpay: {
      async fetchSubscription() {
        fetched = true;
        throw new Error("should not fetch");
      },
    } as unknown as RazorpayClient,
  });
  const { ctx, steps } = recordingCtx();
  const def = getJobDefinition(BILLING_RECONCILE_TICK_KIND);
  assert.ok(def);
  const result = await def.handler(ctx);
  assert.equal(fetched, false);
  assert.deepEqual(steps.map((s) => s.name), []);
  assert.equal(result.status, "completed");
  assert.deepEqual(result.result, { checked: 0, updated: 0, failed: 0 });
});
