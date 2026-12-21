import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assembleOpsFloat,
  computeAllocation,
  evaluateFloat,
  fetchProviderBalances,
} from "./float.ts";
import type { AccountStore, BillingAccount } from "./accounts.ts";
import { providerBudget } from "../../shared/billing/providerBudget.ts";

function baseAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "acc-1",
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

type StoreFixture = {
  accounts: BillingAccount[];
  balances: Record<string, { available: number; topupRemaining: number }>;
  spend: Record<string, number>;
  workspaces: Record<
    string,
    Array<{ brandKey: string; displayName: string; slotState: "active" | "over_limit"; attachedAt: string }>
  >;
};

function fakeStore(fixture: StoreFixture): AccountStore {
  const store = {
    async listForOps() {
      return fixture.accounts;
    },
    async balance(accountId: string) {
      const b = fixture.balances[accountId] ?? { available: 0, topupRemaining: 0 };
      return {
        available: b.available,
        held: 0,
        planRemaining: b.available,
        topupRemaining: b.topupRemaining,
        nextExpiry: null,
      };
    },
    async accountSpend() {
      return new Map(Object.entries(fixture.spend));
    },
    async workspaces(accountId: string) {
      return fixture.workspaces[accountId] ?? [];
    },
  };
  return store as unknown as AccountStore;
}

function snapshotAdmin(failInsert = false) {
  const inserted: Array<Record<string, unknown>> = [];
  const admin = {
    from(table: string) {
      if (table !== "provider_balance_snapshots") {
        throw new Error(`unexpected table ${table}`);
      }
      return {
        insert(row: Record<string, unknown>) {
          if (failInsert) return Promise.resolve({ data: null, error: { message: "boom" } });
          inserted.push(row);
          return Promise.resolve({ data: null, error: null });
        },
      };
    },
  } as unknown as SupabaseClient;
  return { admin, inserted };
}

function controls(over: Record<string, unknown> = {}) {
  return {
    purchasesPaused: false,
    autoPaused: false,
    pausedReason: null as string | null,
    updatedAt: null as string | null,
    updatedBy: null as string | null,
    ...over,
  };
}

test("fetchProviderBalances reads DataForSEO money.balance and OpenRouter credits", async () => {
  let openRouterUrl = "";
  let openRouterAuth = "";
  const result = await fetchProviderBalances({
    env: {
      LLM_BASE_URL: "https://llm.example.test/v1/",
      LLM_API_KEY: "sk-test-EXAMPLE-NOT-A-REAL-SECRET",
    },
    fetchUserData: async () => ({ money: { balance: 500.25 } }),
    fetch: (async (url: string | URL | Request, init?: RequestInit) => {
      openRouterUrl = String(url);
      openRouterAuth = String(
        (init?.headers as Record<string, string> | undefined)?.authorization ?? "",
      );
      return new Response(
        JSON.stringify({ data: { total_credits: 100, total_usage: 37.5 } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });

  assert.deepEqual(result.dataforseo, { ok: true, balanceUsd: 500.25, errorCode: null });
  assert.deepEqual(result.openrouter, { ok: true, balanceUsd: 62.5, errorCode: null });
  assert.equal(openRouterUrl, "https://llm.example.test/v1/credits");
  assert.equal(openRouterAuth, "Bearer sk-test-EXAMPLE-NOT-A-REAL-SECRET");
});

test("fetchProviderBalances hides provider bodies and maps failures to codes", async () => {
  const result = await fetchProviderBalances({
    env: { LLM_BASE_URL: "https://llm.example.test/v1", LLM_API_KEY: "sk-test-EXAMPLE" },
    fetchUserData: async () => {
      throw new Error("upstream said: ACCOUNT-BODY-SECRET balance is low");
    },
    fetch: (async () =>
      new Response("BODY-SECRET card ending 4242", { status: 401 })) as typeof fetch,
  });
  assert.deepEqual(result.dataforseo, {
    ok: false,
    balanceUsd: null,
    errorCode: "fetch_failed",
  });
  assert.deepEqual(result.openrouter, { ok: false, balanceUsd: null, errorCode: "http_401" });
  const text = JSON.stringify(result);
  assert.equal(text.includes("ACCOUNT-BODY-SECRET"), false);
  assert.equal(text.includes("BODY-SECRET"), false);
  assert.equal(text.includes("4242"), false);
  assert.equal(text.includes("sk-test-EXAMPLE"), false);
});

test("fetchProviderBalances keeps safe error codes and skips OpenRouter without a key", async () => {
  let fetched = false;
  const result = await fetchProviderBalances({
    env: { LLM_API_KEY: "" },
    fetchUserData: async () => {
      const err = Object.assign(new Error("nope"), { code: "dataforseo_auth_failed" });
      throw err;
    },
    fetch: (async () => {
      fetched = true;
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });
  assert.equal(result.dataforseo.errorCode, "dataforseo_auth_failed");
  assert.deepEqual(result.openrouter, {
    ok: false,
    balanceUsd: null,
    errorCode: "not_configured",
  });
  assert.equal(fetched, false);
});

test("fetchProviderBalances times out the OpenRouter request", async () => {
  const result = await fetchProviderBalances({
    env: { LLM_BASE_URL: "https://llm.example.test/v1", LLM_API_KEY: "sk-test-EXAMPLE" },
    fetchUserData: async () => ({ money: { balance: 1 } }),
    timeoutMs: 10,
    fetch: ((_url: string | URL | Request, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      })) as typeof fetch,
  });
  assert.deepEqual(result.openrouter, { ok: false, balanceUsd: null, errorCode: "timeout" });
});

test("fetchProviderBalances treats malformed balances as invalid_response", async () => {
  const result = await fetchProviderBalances({
    env: { LLM_BASE_URL: "https://llm.example.test/v1", LLM_API_KEY: "sk-test-EXAMPLE" },
    fetchUserData: async () => ({ money: { balance: null } }),
    fetch: (async () =>
      new Response(JSON.stringify({ data: { total_credits: "many", total_usage: 1 } }), {
        status: 200,
      })) as typeof fetch,
  });
  assert.equal(result.dataforseo.errorCode, "invalid_response");
  assert.equal(result.openrouter.errorCode, "invalid_response");
});

test("computeAllocation budgets paying accounts (including comped) and splits committed spend", async () => {
  const active = baseAccount({
    id: "acc-active",
    ownerUserId: "owner-a",
    status: "active",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 5000,
    currency: "USD",
    interval: "month",
  });
  const comped = baseAccount({
    id: "acc-comped",
    ownerUserId: "owner-b",
    status: "comped",
    brands: 2,
    creditsPerMonth: 2000,
    priceMinor: null,
    currency: "INR",
    interval: "month",
  });
  const trial = baseAccount({ id: "acc-trial", status: "trial" });
  const halted = baseAccount({ id: "acc-halted", status: "halted" });

  const env = {};
  const store = fakeStore({
    accounts: [active, comped, trial, halted],
    balances: {
      "acc-active": { available: 940, topupRemaining: 500 },
      "acc-comped": { available: 1500, topupRemaining: 0 },
    },
    spend: { "acc-active": 1.4224, "acc-comped": 0 },
    workspaces: {
      "acc-active": [
        { brandKey: "acme", displayName: "Acme", slotState: "active", attachedAt: "2026-12-01T00:00:00.000Z" },
      ],
      "acc-comped": [
        { brandKey: "beta", displayName: "Beta", slotState: "active", attachedAt: "2026-12-01T00:00:00.000Z" },
        { brandKey: "gamma", displayName: "Gamma", slotState: "over_limit", attachedAt: "2026-12-02T00:00:00.000Z" },
      ],
    },
  });

  const now = new Date("2026-12-21T10:00:00.000Z");
  const result = await computeAllocation({} as SupabaseClient, env, now, {
    store,
    lookupEmail: async (userId) => `${userId}@example.test`,
  });

  assert.equal(result.accounts.length, 2);
  const activeRow = result.accounts.find((row) => row.accountId === "acc-active");
  const compedRow = result.accounts.find((row) => row.accountId === "acc-comped");
  assert.ok(activeRow && compedRow);

  const activeBudget = providerBudget({
    brands: 1,
    creditsPerMonth: 1000,
    topupCredits: 500,
    env,
  });
  const compedBudget = providerBudget({
    brands: 2,
    creditsPerMonth: 2000,
    topupCredits: 0,
    env,
  });

  assert.equal(activeRow.ownerEmail, "owner-a@example.test");
  assert.equal(activeRow.creditsAvailable, 940);
  assert.equal(activeRow.budgetUsd, activeBudget.totalUsd);
  assert.equal(activeRow.spentUsd, 1.4224);
  assert.ok(Math.abs(activeRow.remainingUsd - (activeBudget.totalUsd - 1.4224)) < 1e-9);
  assert.deepEqual(activeRow.workspaces, [
    { brandKey: "acme", displayName: "Acme", slotState: "active" },
  ]);
  assert.equal(compedRow.remainingUsd, compedBudget.totalUsd);
  assert.deepEqual(
    compedRow.workspaces.map((w) => w.slotState),
    ["active", "over_limit"],
  );

  const activeRemaining = activeBudget.totalUsd - 1.4224;
  const activeTotal = activeBudget.byPool.dataforseo + activeBudget.byPool.openrouter;
  const compedTotal = compedBudget.byPool.dataforseo + compedBudget.byPool.openrouter;
  const expectedDataforseo =
    activeRemaining * (activeBudget.byPool.dataforseo / activeTotal) +
    compedBudget.totalUsd * (compedBudget.byPool.dataforseo / compedTotal);
  const expectedOpenrouter =
    activeRemaining * (activeBudget.byPool.openrouter / activeTotal) +
    compedBudget.totalUsd * (compedBudget.byPool.openrouter / compedTotal);
  assert.ok(Math.abs(result.committed.dataforseo - expectedDataforseo) < 1e-5);
  assert.ok(Math.abs(result.committed.openrouter - expectedOpenrouter) < 1e-5);
  assert.equal(result.totals.payingAccounts, 1);
  assert.equal(result.totals.mrrUsd, 50);
});

test("computeAllocation never reports negative remaining and skips trial/halted accounts", async () => {
  const active = baseAccount({ id: "acc-1", priceMinor: null });
  const store = fakeStore({
    accounts: [active, baseAccount({ id: "acc-2", status: "trial" })],
    balances: { "acc-1": { available: 10, topupRemaining: 0 } },
    spend: { "acc-1": 999 },
    workspaces: {},
  });
  const result = await computeAllocation(
    {} as SupabaseClient,
    {},
    new Date("2026-12-21T10:00:00.000Z"),
    { store, lookupEmail: async () => null },
  );
  assert.equal(result.accounts.length, 1);
  assert.equal(result.accounts[0].remainingUsd, 0);
  assert.equal(result.accounts[0].ownerEmail, null);
  assert.equal(result.totals.payingAccounts, 1);
  assert.equal(result.totals.mrrUsd, 0);
  assert.deepEqual(result.committed, { dataforseo: 0, openrouter: 0 });
});

test("evaluateFloat snapshots balances, auto-pauses on shortfall and alerts", async () => {
  const { admin, inserted } = snapshotAdmin();
  const writes: Array<Record<string, unknown>> = [];
  const alerts: unknown[] = [];
  let current = controls();
  const result = await evaluateFloat(
    admin,
    { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
    new Date("2026-12-21T10:00:00.000Z"),
    {
      balances: {
        dataforseo: { ok: true, balanceUsd: 5, errorCode: null },
        openrouter: { ok: true, balanceUsd: 100, errorCode: null },
      },
      allocation: {
        accounts: [],
        committed: { dataforseo: 10, openrouter: 10 },
        totals: { payingAccounts: 1, mrrUsd: 50 },
      },
      readControls: async () => current,
      writeControls: async (_admin, patch) => {
        writes.push(patch);
        current = controls({
          purchasesPaused: patch.purchasesPaused ?? current.purchasesPaused,
          autoPaused: patch.autoPaused ?? current.autoPaused,
          pausedReason: patch.pausedReason ?? null,
        });
        return current;
      },
      notifyFloatLow: (async (_admin: SupabaseClient, summary: unknown) => {
        alerts.push(summary);
      }) as typeof import("./notify.ts").notifyFloatLow,
    },
  );

  assert.equal(inserted.length, 2);
  assert.deepEqual(
    inserted.map((row) => [row.provider, row.ok, row.balance_usd, row.error_code]),
    [
      ["dataforseo", true, 5, null],
      ["openrouter", true, 100, null],
    ],
  );
  assert.equal(writes.length, 1);
  assert.equal(writes[0].purchasesPaused, true);
  assert.equal(writes[0].autoPaused, true);
  assert.match(String(writes[0].pausedReason), /dataforseo/i);
  assert.equal(result.controls.purchasesPaused, true);
  assert.equal(result.controls.autoPaused, true);
  assert.equal(result.shortfall, true);
  assert.equal(result.alertsSent, true);
  assert.equal(alerts.length, 1);

  const dataforseoPool = result.float.pools.find((p) => p.provider === "dataforseo");
  const openrouterPool = result.float.pools.find((p) => p.provider === "openrouter");
  assert.equal(dataforseoPool?.status, "short");
  assert.equal(dataforseoPool?.headroomUsd, -5);
  assert.equal(openrouterPool?.status, "ok");
  assert.equal(openrouterPool?.headroomUsd, 90);
  assert.equal(result.float.soloPlansCoverable, 0);
});

test("evaluateFloat auto-unpauses only a pause that was automatic", async () => {
  const balances = {
    dataforseo: { ok: true, balanceUsd: 500, errorCode: null },
    openrouter: { ok: true, balanceUsd: 500, errorCode: null },
  };
  const allocation = {
    accounts: [],
    committed: { dataforseo: 10, openrouter: 10 },
    totals: { payingAccounts: 1, mrrUsd: 50 },
  };

  const writes: Array<Record<string, unknown>> = [];
  const autoPausedResult = await evaluateFloat(
    snapshotAdmin().admin,
    {},
    new Date("2026-12-21T10:00:00.000Z"),
    {
      balances,
      allocation,
      readControls: async () =>
        controls({ purchasesPaused: true, autoPaused: true, pausedReason: "shortfall" }),
      writeControls: async (_admin, patch) => {
        writes.push(patch);
        return controls({ purchasesPaused: false, autoPaused: false, pausedReason: null });
      },
      notifyFloatLow: (async () => {}) as typeof import("./notify.ts").notifyFloatLow,
    },
  );
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], {
    purchasesPaused: false,
    autoPaused: false,
    pausedReason: null,
    updatedBy: "billing.float",
  });
  assert.equal(autoPausedResult.controls.purchasesPaused, false);
  assert.equal(autoPausedResult.shortfall, false);

  const manualWrites: Array<Record<string, unknown>> = [];
  await evaluateFloat(
    snapshotAdmin().admin,
    {},
    new Date("2026-12-21T10:00:00.000Z"),
    {
      balances,
      allocation,
      readControls: async () =>
        controls({ purchasesPaused: true, autoPaused: false, pausedReason: "operator" }),
      writeControls: async (_admin, patch) => {
        manualWrites.push(patch);
        return controls();
      },
      notifyFloatLow: (async () => {}) as typeof import("./notify.ts").notifyFloatLow,
    },
  );
  assert.equal(manualWrites.length, 0);
});

test("evaluateFloat never auto-unpauses while a pool balance is unknown or low", async () => {
  const allocation = {
    accounts: [],
    committed: { dataforseo: 10, openrouter: 10 },
    totals: { payingAccounts: 1, mrrUsd: 50 },
  };
  for (const openrouter of [
    { ok: false, balanceUsd: null, errorCode: "timeout" },
    { ok: true, balanceUsd: 20, errorCode: null },
  ]) {
    const writes: Array<Record<string, unknown>> = [];
    const outcome = await evaluateFloat(
      snapshotAdmin().admin,
      { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
      new Date("2026-12-21T10:00:00.000Z"),
      {
        balances: {
          dataforseo: { ok: true, balanceUsd: 500, errorCode: null },
          openrouter,
        },
        allocation,
        readControls: async () =>
          controls({ purchasesPaused: true, autoPaused: true, pausedReason: "shortfall" }),
        writeControls: async (_admin, patch) => {
          writes.push(patch);
          return controls();
        },
        notifyFloatLow: (async () => {}) as typeof import("./notify.ts").notifyFloatLow,
      },
    );
    assert.equal(writes.length, 0, JSON.stringify(openrouter));
    assert.equal(outcome.controls.purchasesPaused, true);
    assert.equal(outcome.controls.autoPaused, true);
  }
});

test("evaluateFloat respects BILLING_PAUSE_ON_SHORTFALL=off and alerts on low headroom", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const alerts: unknown[] = [];
  const result = await evaluateFloat(
    snapshotAdmin().admin,
    { BILLING_PAUSE_ON_SHORTFALL: "off", BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
    new Date("2026-12-21T10:00:00.000Z"),
    {
      balances: {
        dataforseo: { ok: true, balanceUsd: 10, errorCode: null },
        openrouter: { ok: false, balanceUsd: null, errorCode: "timeout" },
      },
      allocation: {
        accounts: [],
        committed: { dataforseo: 15, openrouter: 0 },
        totals: { payingAccounts: 1, mrrUsd: 0 },
      },
      readControls: async () => controls(),
      writeControls: async (_admin, patch) => {
        writes.push(patch);
        return controls();
      },
      notifyFloatLow: (async (_admin: SupabaseClient, summary: unknown) => {
        alerts.push(summary);
      }) as typeof import("./notify.ts").notifyFloatLow,
    },
  );
  assert.equal(writes.length, 0);
  assert.equal(alerts.length, 1);
  assert.equal(result.shortfall, true);
  assert.equal(result.alertsSent, true);
  const pool = result.float.pools.find((p) => p.provider === "openrouter");
  assert.equal(pool?.status, "unknown");
  assert.equal(pool?.balanceUsd, null);
  assert.equal(pool?.headroomUsd, null);
  assert.equal(result.float.soloPlansCoverable, 0);
});

test("evaluateFloat throws 503 when a snapshot write fails", async () => {
  const { admin } = snapshotAdmin(true);
  await assert.rejects(
    evaluateFloat(admin, {}, new Date("2026-12-21T10:00:00.000Z"), {
      balances: {
        dataforseo: { ok: true, balanceUsd: 1, errorCode: null },
        openrouter: { ok: true, balanceUsd: 1, errorCode: null },
      },
      allocation: {
        accounts: [],
        committed: { dataforseo: 0, openrouter: 0 },
        totals: { payingAccounts: 0, mrrUsd: 0 },
      },
      readControls: async () => controls(),
      writeControls: async () => controls(),
      notifyFloatLow: (async () => {}) as typeof import("./notify.ts").notifyFloatLow,
    }),
    (err: unknown) => {
      assert.equal((err as { status?: number }).status, 503);
      assert.equal((err as { code?: string }).code, "billing_unavailable");
      return true;
    },
  );
});

test("assembleOpsFloat computes soloPlansCoverable from the min known pool headroom", () => {
  const result = assembleOpsFloat({
    balances: {
      dataforseo: { ok: true, balanceUsd: 500, fetchedAt: "2026-12-21T10:00:00.000Z" },
      openrouter: { ok: true, balanceUsd: 500, fetchedAt: "2026-12-21T10:00:00.000Z" },
    },
    committed: { dataforseo: 10, openrouter: 10 },
    env: {},
  });
  const soloBudget = providerBudget({ brands: 1, creditsPerMonth: 1000, env: {} }).totalUsd;
  assert.equal(result.float.soloPlansCoverable, Math.floor(490 / soloBudget));
  assert.equal(result.shortfall, false);
  assert.equal(result.minHeadroomUsd, 25);

  const unknown = assembleOpsFloat({
    balances: {
      dataforseo: { ok: true, balanceUsd: 500, fetchedAt: "2026-12-21T10:00:00.000Z" },
      openrouter: { ok: false, balanceUsd: null, fetchedAt: null },
    },
    committed: { dataforseo: 10, openrouter: 0 },
    env: {},
  });
  assert.equal(unknown.float.soloPlansCoverable, 0);
  assert.equal(
    unknown.float.pools.find((p) => p.provider === "openrouter")?.status,
    "unknown",
  );
});
