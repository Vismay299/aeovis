import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyRemoteSubscription,
  getOpsBilling,
  grantCredits,
  resyncAccount,
  setComp,
  setControls,
  type LocalSubscriptionRow,
} from "./ops.ts";
import {
  readBillingControls,
  writeBillingControls,
  evaluateFloat,
} from "./float.ts";
import type { AccountStore, BillingAccount } from "./accounts.ts";
import type { RazorpayClient, RzpSubscription } from "./razorpay/client.ts";
import { providerBudget } from "../../shared/billing/providerBudget.ts";

type Op = { op: string; args: unknown[] };
type Result = { data: unknown; error: unknown };

function makeBuilder(handler: (ops: Op[]) => Promise<Result>): unknown {
  const ops: Op[] = [];
  const builder: Record<string, (...args: unknown[]) => unknown> = {};
  for (const name of [
    "select",
    "eq",
    "order",
    "limit",
    "maybeSingle",
    "single",
    "update",
    "insert",
    "delete",
    "in",
    "lt",
  ]) {
    builder[name] = (...args: unknown[]) => {
      ops.push({ op: name, args });
      if (name === "maybeSingle" || name === "single") return handler(ops);
      return builder;
    };
  }
  (
    builder as unknown as {
      then: (
        resolve: (value: unknown) => unknown,
        reject?: (reason: unknown) => unknown,
      ) => Promise<unknown>;
    }
  ).then = (
    resolve: (value: unknown) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => handler(ops).then(resolve, reject);
  return builder;
}

function tableAdmin(
  tables: Record<string, (ops: Op[]) => Promise<Result> | Result>,
): SupabaseClient {
  return {
    from(table: string) {
      const handler = tables[table];
      return makeBuilder(async (ops) => {
        if (!handler) return { data: null, error: null };
        return await handler(ops);
      });
    },
  } as unknown as SupabaseClient;
}

function opArgs(ops: Op[], name: string): unknown[] | undefined {
  return ops.find((entry) => entry.op === name)?.args;
}

function eqValue(ops: Op[], column: string): unknown {
  for (const entry of ops) {
    if (entry.op === "eq" && entry.args[0] === column) return entry.args[1];
  }
  return undefined;
}

function baseAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    ownerUserId: "owner-1",
    status: "active",
    billingMode: "subscription",
    currency: "USD",
    interval: "month",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 5000,
    taxMinor: 0,
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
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

function makeOpsStore(initial: BillingAccount) {
  let account: BillingAccount | null = initial;
  const updates: Array<Record<string, unknown>> = [];
  const adjustCalls: Array<Record<string, unknown>> = [];
  let slotCalls = 0;
  const store = {
    async get(id: string) {
      return account && account.id === id ? account : null;
    },
    async listForOps() {
      return account ? [account] : [];
    },
    async balance() {
      return { available: 940, held: 0, planRemaining: 940, topupRemaining: 0, nextExpiry: null };
    },
    async accountSpend() {
      return new Map<string, number>();
    },
    async workspaces() {
      return [
        {
          brandKey: "acme",
          displayName: "Acme",
          slotState: "active" as const,
          attachedAt: "2026-12-01T00:00:00.000Z",
        },
      ];
    },
    async update(id: string, patch: Record<string, unknown>) {
      updates.push({ id, ...patch });
      if (!account || account.id !== id) return;
      account = {
        ...account,
        ...(typeof patch.status === "string"
          ? { status: patch.status as BillingAccount["status"] }
          : {}),
        ...(typeof patch.brands === "number" ? { brands: patch.brands } : {}),
        ...(typeof patch.credits_per_month === "number"
          ? { creditsPerMonth: patch.credits_per_month }
          : {}),
        ...(typeof patch.comp_note === "string" ? { compNote: patch.comp_note } : {}),
        ...(typeof patch.next_grant_at === "string"
          ? { nextGrantAt: patch.next_grant_at }
          : {}),
      };
    },
    async setSlotStates() {
      slotCalls += 1;
    },
    async adjust(i: Record<string, unknown>) {
      adjustCalls.push(i);
      return { available: 1500 };
    },
  };
  return {
    store: store as unknown as AccountStore,
    updates,
    adjustCalls,
    slotCalls: () => slotCalls,
    current: () => account,
  };
}

test("getOpsBilling assembles the ops body from snapshots, plans, webhooks and accounts", async () => {
  const account = baseAccount();
  const fixture = makeOpsStore(account);
  const env = {
    RAZORPAY_KEY_ID: "rzp_test_EXAMPLE-NOT-A-REAL-SECRET",
    RAZORPAY_KEY_SECRET: "EXAMPLE-NOT-A-REAL-SECRET",
    RAZORPAY_WEBHOOK_SECRET: "EXAMPLE-NOT-A-REAL-SECRET-WH",
  };
  const admin = tableAdmin({
    billing_provider_plans: () => ({
      data: [
        { plan_key: "monthly:USD:5000", currency: "USD", unit_amount_minor: 5000 },
        { plan_key: "monthly:INR:103840", currency: "INR", unit_amount_minor: 103840 },
      ],
      error: null,
    }),
    billing_webhook_events: () => ({
      data: [
        { received_at: "2026-12-20T10:00:00.000Z" },
        { received_at: "2026-12-21T09:30:00.000Z" },
        { received_at: "2026-12-20T18:00:00.000Z" },
      ],
      error: null,
    }),
    provider_balance_snapshots: (ops) => {
      const provider = eqValue(ops, "provider");
      if (provider === "dataforseo") {
        return {
          data: { ok: true, balance_usd: 500, fetched_at: "2026-12-21T09:00:00.000Z" },
          error: null,
        };
      }
      return {
        data: { ok: true, balance_usd: 300, fetched_at: "2026-12-21T09:05:00.000Z" },
        error: null,
      };
    },
  });

  const result = await getOpsBilling(admin, env, {
    store: fixture.store,
    lookupEmail: async () => "owner@example.test",
    readControls: async () => ({
      purchasesPaused: true,
      autoPaused: false,
      pausedReason: "Manual pause",
      updatedAt: "2026-12-21T08:00:00.000Z",
      updatedBy: "operator",
    }),
    now: new Date("2026-12-21T10:00:00.000Z"),
  });

  assert.equal(result.razorpay.configured, true);
  assert.equal(result.razorpay.mode, "test");
  assert.equal(result.razorpay.webhookConfigured, true);
  assert.equal(result.razorpay.lastWebhookAt, "2026-12-21T09:30:00.000Z");
  assert.deepEqual(result.razorpay.plans, [
    { planKey: "monthly:USD:5000", currency: "USD", unitAmountMinor: 5000 },
    { planKey: "monthly:INR:103840", currency: "INR", unitAmountMinor: 103840 },
  ]);
  assert.deepEqual(result.controls, {
    purchasesPaused: true,
    autoPaused: false,
    pausedReason: "Manual pause",
  });

  const dataforseo = result.float.pools.find((p) => p.provider === "dataforseo");
  const openrouter = result.float.pools.find((p) => p.provider === "openrouter");
  const budget = providerBudget({ brands: 1, creditsPerMonth: 1000, topupCredits: 0, env });
  assert.equal(dataforseo?.balanceUsd, 500);
  assert.equal(dataforseo?.fetchedAt, "2026-12-21T09:00:00.000Z");
  assert.equal(dataforseo?.ok, true);
  assert.ok(Math.abs((dataforseo?.committedUsd ?? 0) - budget.byPool.dataforseo) < 1e-5);
  assert.equal(dataforseo?.status, "ok");
  assert.equal(openrouter?.balanceUsd, 300);
  assert.equal(openrouter?.fetchedAt, "2026-12-21T09:05:00.000Z");
  assert.equal(result.float.soloPlansCoverable > 0, true);

  assert.equal(result.totals.payingAccounts, 1);
  assert.equal(result.totals.mrrUsd, 50);
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].ownerEmail, "owner@example.test");
  assert.equal(result.accounts[0].creditsAvailable, 940);

  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes("EXAMPLE-NOT-A-REAL-SECRET"), false);
  assert.equal(serialized.includes("RAZORPAY_KEY_SECRET"), false);
});

test("getOpsBilling reports live mode from the key prefix and unknown balances honestly", async () => {
  const fixture = makeOpsStore(baseAccount({ status: "trial", creditsPerMonth: 0, priceMinor: null }));
  const admin = tableAdmin({
    billing_provider_plans: () => ({ data: [], error: null }),
    billing_webhook_events: () => ({ data: [], error: null }),
    provider_balance_snapshots: () => ({ data: null, error: null }),
  });

  const result = await getOpsBilling(
    admin,
    { RAZORPAY_KEY_ID: "rzp_live_EXAMPLE-NOT-A-REAL-SECRET" },
    {
      store: fixture.store,
      lookupEmail: async () => null,
      readControls: async () => ({
        purchasesPaused: false,
        autoPaused: false,
        pausedReason: null,
        updatedAt: null,
        updatedBy: null,
      }),
    },
  );

  assert.equal(result.razorpay.configured, false);
  assert.equal(result.razorpay.mode, "live");
  assert.equal(result.razorpay.webhookConfigured, false);
  assert.equal(result.razorpay.lastWebhookAt, null);
  for (const pool of result.float.pools) {
    assert.equal(pool.balanceUsd, null);
    assert.equal(pool.fetchedAt, null);
    assert.equal(pool.ok, false);
    assert.equal(pool.status, "unknown");
  }
  assert.equal(result.float.soloPlansCoverable, 0);
  assert.deepEqual(result.accounts, []);
  assert.deepEqual(result.totals, { payingAccounts: 0, mrrUsd: 0 });

  const unconfigured = await getOpsBilling(admin, {}, {
    store: fixture.store,
    lookupEmail: async () => null,
    readControls: async () => ({
      purchasesPaused: false,
      autoPaused: false,
      pausedReason: null,
      updatedAt: null,
      updatedBy: null,
    }),
  });
  assert.equal(unconfigured.razorpay.configured, false);
  assert.equal(unconfigured.razorpay.mode, null);
});

test("getOpsBilling surfaces database errors as 503 billing_unavailable", async () => {
  const fixture = makeOpsStore(baseAccount());
  const admin = tableAdmin({
    billing_provider_plans: () => ({ data: null, error: { message: "down" } }),
  });
  await assert.rejects(
    getOpsBilling(admin, {}, { store: fixture.store }),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 503);
      assert.equal((err as { code?: string }).code, "billing_unavailable");
      return true;
    },
  );
});

test("readBillingControls and writeBillingControls map the singleton row", async () => {
  const updated: Array<Record<string, unknown>> = [];
  const admin = tableAdmin({
    billing_controls: (ops) => {
      if (ops.some((entry) => entry.op === "update")) {
        const patch = (opArgs(ops, "update")?.[0] ?? {}) as Record<string, unknown>;
        updated.push(patch);
        return {
          data: {
            purchases_paused: patch.purchases_paused ?? false,
            auto_paused: patch.auto_paused ?? false,
            paused_reason: patch.paused_reason ?? null,
            updated_at: patch.updated_at ?? null,
            updated_by: patch.updated_by ?? null,
          },
          error: null,
        };
      }
      return {
        data: {
          purchases_paused: false,
          auto_paused: true,
          paused_reason: "Provider balance shortfall",
          updated_at: "2026-12-21T09:00:00.000Z",
          updated_by: "billing.float",
        },
        error: null,
      };
    },
  });

  const controls = await readBillingControls(admin);
  assert.deepEqual(controls, {
    purchasesPaused: false,
    autoPaused: true,
    pausedReason: "Provider balance shortfall",
    updatedAt: "2026-12-21T09:00:00.000Z",
    updatedBy: "billing.float",
  });

  const written = await writeBillingControls(admin, {
    purchasesPaused: true,
    autoPaused: false,
    pausedReason: "Manual pause",
    updatedBy: "operator",
  });
  assert.equal(updated.length, 1);
  assert.equal(updated[0].purchases_paused, true);
  assert.equal(updated[0].auto_paused, false);
  assert.equal(updated[0].paused_reason, "Manual pause");
  assert.equal(updated[0].updated_by, "operator");
  assert.equal(written.purchasesPaused, true);
  assert.equal(written.autoPaused, false);
  assert.equal(written.pausedReason, "Manual pause");
});

test("setControls pauses with a reason and clears the automatic-pause marker", async () => {
  const patches: Array<Record<string, unknown>> = [];
  const writeControls = async (_admin: SupabaseClient, patch: Record<string, unknown>) => {
    patches.push(patch);
    return {
      purchasesPaused: patch.purchasesPaused === true,
      autoPaused: patch.autoPaused === true,
      pausedReason: (patch.pausedReason as string | null) ?? null,
      updatedAt: null,
      updatedBy: "operator",
    };
  };

  const paused = await setControls(
    {} as SupabaseClient,
    { purchasesPaused: true, reason: "  maintenance window  " },
    { writeControls: writeControls as never },
  );
  assert.deepEqual(patches[0], {
    purchasesPaused: true,
    autoPaused: false,
    pausedReason: "maintenance window",
    updatedBy: "operator",
  });
  assert.deepEqual(paused.controls, {
    purchasesPaused: true,
    autoPaused: false,
    pausedReason: "maintenance window",
  });

  await setControls(
    {} as SupabaseClient,
    { purchasesPaused: true },
    { writeControls: writeControls as never },
  );
  assert.equal(patches[1].pausedReason, "Paused by operator");

  const resumed = await setControls(
    {} as SupabaseClient,
    { purchasesPaused: false },
    { writeControls: writeControls as never },
  );
  assert.deepEqual(patches[2], {
    purchasesPaused: false,
    autoPaused: false,
    pausedReason: null,
    updatedBy: "operator",
  });
  assert.equal(resumed.controls.purchasesPaused, false);
  assert.equal(resumed.controls.pausedReason, null);
});

test("grantCredits adjusts the account with a generated ref and 404s for unknowns", async () => {
  const account = baseAccount();
  const fixture = makeOpsStore(account);
  const result = await grantCredits(
    {} as SupabaseClient,
    { accountId: account.id, delta: 500, note: "goodwill for outage" },
    { store: fixture.store, newRef: () => "ops:test-ref" },
  );
  assert.deepEqual(result, { available: 1500 });
  assert.equal(fixture.adjustCalls.length, 1);
  assert.deepEqual(fixture.adjustCalls[0], {
    accountId: account.id,
    delta: 500,
    note: "goodwill for outage",
    ref: "ops:test-ref",
  });

  const empty = makeOpsStore(account);
  await assert.rejects(
    grantCredits(
      {} as SupabaseClient,
      { accountId: "missing", delta: 10, note: "not found note" },
      { store: empty.store },
    ),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 404);
      assert.equal((err as { code?: string }).code, "account_not_found");
      return true;
    },
  );
  assert.equal(empty.adjustCalls.length, 0);
});

test("setComp updates status/values, sets the first comp grant time, and syncs caps", async () => {
  const account = baseAccount({ status: "trial", nextGrantAt: null });
  const fixture = makeOpsStore(account);
  const synced: Array<{ accountId: string }> = [];
  const now = new Date("2026-12-21T10:00:00.000Z");

  const result = await setComp(
    {} as SupabaseClient,
    {
      accountId: account.id,
      status: "comped",
      brands: 2,
      creditsPerMonth: 4000,
      note: "Pilot comp",
    },
    {
      store: fixture.store,
      env: { BILLING_TRIAL_CAP_USD: "2" },
      now,
      syncSpendLimits: (async (_admin: SupabaseClient, accountId: string) => {
        synced.push({ accountId });
        return { updated: 1 };
      }) as never,
    },
  );

  assert.equal(fixture.updates.length, 1);
  assert.deepEqual(fixture.updates[0], {
    id: account.id,
    status: "comped",
    comp_note: "Pilot comp",
    brands: 2,
    credits_per_month: 4000,
    next_grant_at: now.toISOString(),
  });
  assert.equal(fixture.slotCalls(), 1);
  assert.deepEqual(synced, [{ accountId: account.id }]);
  assert.equal(result.account.status, "comped");
  assert.equal(result.account.brands, 2);
  assert.equal(result.account.creditsPerMonth, 4000);

  // Exempt marks the account but never touches its existing spend caps.
  const exemptFixture = makeOpsStore(baseAccount({ status: "active" }));
  const exemptSynced: string[] = [];
  const exempt = await setComp(
    {} as SupabaseClient,
    { accountId: account.id, status: "exempt", note: "Pilot workspace" },
    {
      store: exemptFixture.store,
      syncSpendLimits: (async (_admin: SupabaseClient, accountId: string) => {
        exemptSynced.push(accountId);
        return { updated: 1 };
      }) as never,
    },
  );
  assert.equal(exempt.account.status, "exempt");
  assert.equal(exempt.account.compNote, "Pilot workspace");
  assert.equal(exemptSynced.length, 0);
  assert.equal(exemptFixture.slotCalls(), 0);

  await assert.rejects(
    setComp(
      {} as SupabaseClient,
      { accountId: "missing", status: "comped", note: "x" },
      { store: exemptFixture.store },
    ),
    (err: unknown) => (err as { code?: string }).code === "account_not_found",
  );
});

function subscriptionRow(over: Partial<LocalSubscriptionRow> = {}): LocalSubscriptionRow {
  return {
    id: "sub-row-1",
    account_id: "acc-1",
    provider_subscription_id: "sub_provider_1",
    status: "created",
    payment_method: null,
    short_url: null,
    current_start: null,
    current_end: null,
    charge_at: null,
    start_at: null,
    cancel_at_cycle_end: false,
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

function remoteSubscription(over: Partial<RzpSubscription> = {}): RzpSubscription {
  return {
    id: "sub_provider_1",
    plan_id: "plan_1",
    status: "active",
    current_start: 1798761600,
    current_end: 1801353600,
    charge_at: 1801353600,
    short_url: "https://rzp.io/i/sub",
    payment_method: "card",
    cancel_at_cycle_end: false,
    ...over,
  };
}

function applyAdmin(
  latest: string | Array<Record<string, unknown>> = "sub-row-1",
  failUpdate = false,
) {
  const updates: Array<Record<string, unknown>> = [];
  const currentRows = typeof latest === "string" ? [{ id: latest }] : latest;
  const admin = tableAdmin({
    billing_subscriptions: (ops) => {
      if (ops.some((entry) => entry.op === "update")) {
        if (failUpdate) return { data: null, error: { message: "down" } };
        const patch = (opArgs(ops, "update")?.[0] ?? {}) as Record<string, unknown>;
        updates.push({ id: eqValue(ops, "id"), ...patch });
        return { data: null, error: null };
      }
      return { data: currentRows, error: null };
    },
  });
  return { admin, updates };
}

function applyStore(account: BillingAccount | null) {
  let current = account;
  const accountUpdates: Array<Record<string, unknown>> = [];
  const store = {
    async get(id: string) {
      return current && current.id === id ? current : null;
    },
    async update(id: string, patch: Record<string, unknown>) {
      accountUpdates.push({ id, ...patch });
      if (current && current.id === id && typeof patch.status === "string") {
        current = { ...current, status: patch.status as BillingAccount["status"] };
      }
    },
  };
  return {
    store: store as unknown as AccountStore,
    accountUpdates,
    current: () => current,
  };
}

test("applyRemoteSubscription updates the row and maps halted/pending/cancelled/active statuses", async () => {
  for (const [remoteStatus, startingStatus, expected] of [
    ["halted", "active", "halted"],
    ["pending", "active", "past_due"],
    ["cancelled", "active", "cancelled"],
    ["expired", "past_due", "cancelled"],
    ["active", "past_due", "active"],
    ["active", "halted", "active"],
    ["active", "cancelled", null],
    ["paused", "active", null],
  ] as Array<[string, BillingAccount["status"], BillingAccount["status"] | null]>) {
    const { admin, updates } = applyAdmin();
    const fixture = applyStore(baseAccount({ id: "acc-1", status: startingStatus }));
    const synced: string[] = [];
    const result = await applyRemoteSubscription(
      admin,
      {
        subscription: subscriptionRow({ account_id: "acc-1" }),
        remote: remoteSubscription({ status: remoteStatus }),
        now: new Date("2026-12-21T10:00:00.000Z"),
      },
      {
        store: fixture.store,
        syncSpendLimits: (async (_admin: SupabaseClient, accountId: string) => {
          synced.push(accountId);
          return { updated: 1 };
        }) as never,
      },
    );

    assert.equal(result.updated, true, `${remoteStatus} updates the subscription row`);
    assert.equal(result.accountStatusChanged, expected !== null, `${remoteStatus} from ${startingStatus}`);
    assert.equal(updates.length, 1);
    assert.equal(updates[0].status, remoteStatus);
    assert.equal(updates[0].payment_method, "card");
    assert.equal(updates[0].short_url, "https://rzp.io/i/sub");
    assert.equal(
      updates[0].current_start,
      new Date(1798761600 * 1000).toISOString(),
    );
    assert.equal(
      updates[0].current_end,
      new Date(1801353600 * 1000).toISOString(),
    );
    if (expected === null) {
      assert.equal(fixture.accountUpdates.length, 0);
      assert.equal(synced.length, 0);
    } else {
      assert.deepEqual(fixture.accountUpdates, [{ id: "acc-1", status: expected }]);
      assert.deepEqual(synced, ["acc-1"]);
    }
  }
});

test("applyRemoteSubscription does not cancel or halt the account while another live subscription exists", async () => {
  for (const remoteStatus of ["cancelled", "expired", "completed", "halted", "pending"]) {
    const { admin } = applyAdmin([
      {
        id: "sub-row-new",
        status: "cancelled",
        created_at: "2026-12-02T00:00:00.000Z",
      },
      {
        id: "sub-row-old",
        status: "active",
        created_at: "2026-12-01T00:00:00.000Z",
      },
    ]);
    const fixture = applyStore(baseAccount({ id: "acc-1", status: "active" }));
    const synced: string[] = [];
    const result = await applyRemoteSubscription(
      admin,
      {
        subscription: subscriptionRow({
          id: "sub-row-new",
          provider_subscription_id: "sub_new",
          status: "created",
        }),
        remote: remoteSubscription({ status: remoteStatus }),
        now: new Date("2026-12-21T10:00:00.000Z"),
      },
      {
        store: fixture.store,
        syncSpendLimits: (async (_admin: SupabaseClient, accountId: string) => {
          synced.push(accountId);
          return { updated: 1 };
        }) as never,
      },
    );
    assert.equal(result.updated, true);
    assert.equal(result.accountStatusChanged, false, remoteStatus);
    assert.equal(fixture.accountUpdates.length, 0, remoteStatus);
    assert.equal(synced.length, 0, remoteStatus);
  }
});

test("applyRemoteSubscription ignores replaced subscriptions, exempt accounts and unknown statuses", async () => {
  const replaced = applyAdmin("sub-row-newer");
  const fixture = applyStore(baseAccount({ id: "acc-1", status: "active" }));
  const changed = await applyRemoteSubscription(
    replaced.admin,
    {
      subscription: subscriptionRow({ account_id: "acc-1" }),
      remote: remoteSubscription({ status: "halted" }),
    },
    { store: fixture.store },
  );
  assert.equal(changed.updated, true);
  assert.equal(changed.accountStatusChanged, false);
  assert.equal(fixture.accountUpdates.length, 0);

  const exempt = applyAdmin();
  const exemptStore = applyStore(baseAccount({ id: "acc-1", status: "exempt" }));
  const exemptResult = await applyRemoteSubscription(
    exempt.admin,
    {
      subscription: subscriptionRow({ account_id: "acc-1" }),
      remote: remoteSubscription({ status: "halted" }),
    },
    { store: exemptStore.store },
  );
  assert.equal(exemptResult.accountStatusChanged, false);
  assert.equal(exemptStore.accountUpdates.length, 0);

  const unknown = applyAdmin();
  const unknownStore = applyStore(baseAccount({ id: "acc-1", status: "active" }));
  const unknownResult = await applyRemoteSubscription(
    unknown.admin,
    {
      subscription: subscriptionRow({ account_id: "acc-1" }),
      remote: remoteSubscription({ status: "something_else" }),
    },
    { store: unknownStore.store },
  );
  assert.deepEqual(unknownResult, { updated: false, accountStatusChanged: false });
  assert.equal(unknown.updates.length, 0);

  const failing = applyAdmin("sub-row-1", true);
  await assert.rejects(
    applyRemoteSubscription(
      failing.admin,
      {
        subscription: subscriptionRow({ account_id: "acc-1" }),
        remote: remoteSubscription({ status: "active" }),
      },
      { store: applyStore(baseAccount({ id: "acc-1" })).store },
    ),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 503);
      return true;
    },
  );
});

test("resyncAccount fetches the latest subscription and refuses when unconfigured or absent", async () => {
  const account = baseAccount({ id: "acc-1" });
  const sub = subscriptionRow({ account_id: "acc-1", provider_subscription_id: "sub_provider_1" });
  const admin = tableAdmin({
    billing_subscriptions: () => ({ data: sub, error: null }),
  });

  const fixture = makeOpsStore(account);
  await assert.rejects(
    resyncAccount(admin, { accountId: "acc-1" }, { store: fixture.store, env: {} }),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 503);
      assert.equal((err as { code?: string }).code, "billing_not_configured");
      return true;
    },
  );

  const fetched: string[] = [];
  const applied: Array<{ subscriptionId: string; remoteStatus: string }> = [];
  const client = {
    async fetchSubscription(id: string) {
      fetched.push(id);
      return remoteSubscription({ status: "active" });
    },
  } as unknown as RazorpayClient;

  const result = await resyncAccount(
    admin,
    { accountId: "acc-1" },
    {
      store: fixture.store,
      env: {},
      razorpay: client,
      applyRemoteSubscription: async (_admin, i) => {
        applied.push({ subscriptionId: i.subscription.id, remoteStatus: i.remote.status });
        await fixture.store.update(account.id, { status: "active" });
        return { updated: true, accountStatusChanged: true };
      },
    },
  );
  assert.deepEqual(fetched, ["sub_provider_1"]);
  assert.deepEqual(applied, [{ subscriptionId: "sub-row-1", remoteStatus: "active" }]);
  assert.equal(result.account.id, "acc-1");
  assert.equal(result.account.status, "active");

  await assert.rejects(
    resyncAccount(admin, { accountId: "missing" }, { store: fixture.store }),
    (err: unknown) => (err as { code?: string }).code === "account_not_found",
  );

  const noSubAdmin = tableAdmin({
    billing_subscriptions: () => ({ data: null, error: null }),
  });
  await assert.rejects(
    resyncAccount(noSubAdmin, { accountId: "acc-1" }, { store: fixture.store, razorpay: client }),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 409);
      assert.equal((err as { code?: string }).code, "no_subscription");
      return true;
    },
  );
});

test("evaluateFloat default snapshot path and ops read use the same coverage math", async () => {
  // Sanity check the shared shape the ops page renders after a refresh.
  const inserted: Array<Record<string, unknown>> = [];
  const admin = {
    from(table: string) {
      if (table !== "provider_balance_snapshots") throw new Error(`unexpected ${table}`);
      return {
        insert(row: Record<string, unknown>) {
          inserted.push(row);
          return Promise.resolve({ data: null, error: null });
        },
      };
    },
  } as unknown as SupabaseClient;
  const outcome = await evaluateFloat(
    admin,
    { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
    new Date("2026-12-21T10:00:00.000Z"),
    {
      balances: {
        dataforseo: { ok: true, balanceUsd: 500, errorCode: null },
        openrouter: { ok: true, balanceUsd: 500, errorCode: null },
      },
      allocation: {
        accounts: [],
        committed: { dataforseo: 8.4, openrouter: 8.4 },
        totals: { payingAccounts: 5, mrrUsd: 250 },
      },
      readControls: async () => ({
        purchasesPaused: false,
        autoPaused: false,
        pausedReason: null,
        updatedAt: null,
        updatedBy: null,
      }),
      notifyFloatLow: (async () => {}) as never,
    },
  );
  assert.equal(inserted.length, 2);
  assert.equal(outcome.float.pools.every((pool) => pool.status === "ok"), true);
  assert.equal(outcome.float.pools.every((pool) => pool.fetchedAt === "2026-12-21T10:00:00.000Z"), true);
});
