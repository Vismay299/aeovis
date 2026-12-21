import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { monthlyCapUsd } from "../../shared/billing/providerBudget.ts";
import { syncSpendLimits, syncMissingSpendLimits } from "./spendLimits.ts";

const ALL_ON = { isFeatureEnabled: async () => true };

type Filter = { col: string; op: "eq" | "in" | "gte"; value: unknown };

type QueryLog = {
  table: string;
  action: "select" | "update" | "upsert";
  columns?: string;
  filters: Filter[];
  payload?: unknown;
  order?: { col: string; ascending?: boolean };
  limit?: number;
  terminal?: string;
  upsertOptions?: unknown;
};

type QueryResult = { data?: unknown; error?: { message: string } | null };

type Handlers = {
  rpc?: (name: string, args: Record<string, unknown>) => QueryResult | undefined;
  query?: (log: QueryLog) => QueryResult | undefined;
};

function fakeAdmin(handlers: Handlers = {}) {
  const rpcCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const queries: QueryLog[] = [];

  const admin = {
    async rpc(name: string, args: Record<string, unknown>) {
      rpcCalls.push({ name, args });
      const res = handlers.rpc?.(name, args) ?? {};
      return { data: res.data ?? null, error: res.error ?? null };
    },
    from(table: string) {
      const log: QueryLog = { table, action: "select", filters: [] };
      let pushed = false;
      const resolve = (terminal: string) => {
        log.terminal = terminal;
        if (!pushed) {
          pushed = true;
          queries.push(log);
        }
        const res = handlers.query?.(log) ?? {};
        return { data: res.data ?? null, error: res.error ?? null };
      };
      const builder = {
        select(columns?: string) {
          log.action = "select";
          log.columns = columns;
          return builder;
        },
        update(payload: unknown) {
          log.action = "update";
          log.payload = payload;
          return builder;
        },
        upsert(payload: unknown, opts?: unknown) {
          log.action = "upsert";
          log.payload = payload;
          log.upsertOptions = opts;
          return builder;
        },
        eq(col: string, value: unknown) {
          log.filters.push({ col, op: "eq", value });
          return builder;
        },
        in(col: string, value: unknown) {
          log.filters.push({ col, op: "in", value });
          return builder;
        },
        gte(col: string, value: unknown) {
          log.filters.push({ col, op: "gte", value });
          return builder;
        },
        order(col: string, opts?: { ascending?: boolean }) {
          log.order = { col, ascending: opts?.ascending };
          return builder;
        },
        limit(n: number) {
          log.limit = n;
          return builder;
        },
        maybeSingle() {
          return Promise.resolve(resolve("maybeSingle"));
        },
        single() {
          return Promise.resolve(resolve("single"));
        },
        then(onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
          return Promise.resolve(resolve("await")).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };

  return { admin: admin as unknown as SupabaseClient, rpcCalls, queries };
}

const WORKSPACES = [
  {
    brand_key: "acme",
    slot_state: "active",
    attached_at: "2026-12-01T00:00:00.000Z",
    customer_brands: { display_name: "Acme" },
  },
  {
    brand_key: "acme-two",
    slot_state: "over_limit",
    attached_at: "2026-12-02T00:00:00.000Z",
    customer_brands: { display_name: "Acme Two" },
  },
];

function accountRow(over: Record<string, unknown> = {}) {
  return {
    id: "acc-1",
    owner_user_id: "user-1",
    status: "active",
    brands: 2,
    credits_per_month: 1000,
    ...over,
  };
}

function syncFake(account: Record<string, unknown> | null, opts: {
  topupRemaining?: number;
  workspaces?: unknown[] | null;
  upsertError?: { message: string } | null;
} = {}) {
  return fakeAdmin({
    query: (log) => {
      if (log.table === "billing_accounts") return { data: account };
      if (log.table === "billing_account_workspaces") {
        return { data: opts.workspaces === undefined ? WORKSPACES : opts.workspaces };
      }
      if (log.table === "workspace_spend_limits") return { error: opts.upsertError ?? null };
      return undefined;
    },
    rpc: (name) => {
      if (name === "billing_account_balance") {
        return {
          data: {
            available: 0,
            held: 0,
            plan_remaining: 0,
            topup_remaining: opts.topupRemaining ?? 0,
            next_expiry: null,
          },
        };
      }
      return undefined;
    },
  });
}

test("syncSpendLimits never touches an exempt account", async () => {
  const fake = syncFake(accountRow({ status: "exempt" }));
  const result = await syncSpendLimits(fake.admin, "acc-1", {}, ALL_ON);
  assert.deepEqual(result, { updated: 0 });
  assert.equal(fake.queries.length, 1);
  assert.equal(fake.queries[0].table, "billing_accounts");
  assert.deepEqual(fake.rpcCalls, []);
});

test("syncSpendLimits returns zero when the account does not exist or has no workspaces", async () => {
  const missing = syncFake(null);
  assert.deepEqual(await syncSpendLimits(missing.admin, "acc-1", {}, ALL_ON), { updated: 0 });
  assert.equal(missing.queries.length, 1);

  const empty = syncFake(accountRow(), { workspaces: [] });
  assert.deepEqual(await syncSpendLimits(empty.admin, "acc-1", {}, ALL_ON), { updated: 0 });
  assert.equal(empty.queries.length, 2);
  assert.deepEqual(empty.rpcCalls, []);
  assert.equal(empty.queries.some((q) => q.table === "workspace_spend_limits"), false);
});

test("syncSpendLimits writes the provider-budget monthly cap for active slots and 0 for over_limit", async () => {
  const env = { BILLING_PERPLEXITY_ANSWER_USD: "0.008" };
  const fake = syncFake(accountRow(), { topupRemaining: 500 });
  const result = await syncSpendLimits(fake.admin, "acc-1", env, ALL_ON);
  assert.deepEqual(result, { updated: 2 });

  const expectedCap = monthlyCapUsd({
    brands: 2,
    creditsPerMonth: 1000,
    topupCredits: 500,
    env,
  });
  assert.equal(expectedCap, 7.91);

  const upsert = fake.queries.find((q) => q.table === "workspace_spend_limits");
  assert.ok(upsert);
  assert.equal(upsert.action, "upsert");
  assert.deepEqual(upsert.upsertOptions, { onConflict: "brand_key" });
  const rows = upsert.payload as Array<Record<string, unknown>>;
  assert.equal(rows.length, 2);
  assert.equal(rows[0].brand_key, "acme");
  assert.equal(rows[0].daily_cap_usd, null);
  assert.equal(rows[0].monthly_cap_usd, 7.91);
  assert.equal(rows[0].updated_by, "billing");
  assert.equal(typeof rows[0].updated_at, "string");
  assert.equal(rows[1].brand_key, "acme-two");
  assert.equal(rows[1].daily_cap_usd, null);
  assert.equal(rows[1].monthly_cap_usd, 0);
  assert.equal(rows[1].updated_by, "billing");
});

test("syncSpendLimits includes top-up credits in the monthly cap", async () => {
  const withoutTopup = syncFake(accountRow(), { topupRemaining: 0 });
  await syncSpendLimits(withoutTopup.admin, "acc-1", {}, ALL_ON);
  const zeroRows = withoutTopup.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
  assert.equal(zeroRows[0].monthly_cap_usd, 5.85);

  const withTopup = syncFake(accountRow(), { topupRemaining: 1000 });
  await syncSpendLimits(withTopup.admin, "acc-1", {}, ALL_ON);
  const topupRows = withTopup.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
  assert.equal(topupRows[0].monthly_cap_usd, 8.35);
});

test("syncSpendLimits gives trial accounts BILLING_TRIAL_CAP_USD (default 2) and 0 to over-limit slots", async () => {
  const env = { BILLING_TRIAL_CAP_USD: "5" };
  const fake = syncFake(accountRow({ status: "trial" }));
  assert.deepEqual(await syncSpendLimits(fake.admin, "acc-1", env, ALL_ON), { updated: 2 });
  const rows = fake.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
  assert.equal(rows[0].monthly_cap_usd, 5);
  assert.equal(rows[1].monthly_cap_usd, 0);
  assert.equal(rows[0].updated_by, "billing");

  const defaultFake = syncFake(accountRow({ status: "trial" }));
  await syncSpendLimits(defaultFake.admin, "acc-1", {}, ALL_ON);
  const defaultRows = defaultFake.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
  assert.equal(defaultRows[0].monthly_cap_usd, 2);

  const invalidFake = syncFake(accountRow({ status: "trial" }));
  await syncSpendLimits(invalidFake.admin, "acc-1", { BILLING_TRIAL_CAP_USD: "not-a-number" }, ALL_ON);
  const invalidRows = invalidFake.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
  assert.equal(invalidRows[0].monthly_cap_usd, 2);
});

test("syncSpendLimits sets zero for halted and cancelled accounts", async () => {
  for (const status of ["halted", "cancelled"] as const) {
    const fake = syncFake(accountRow({ status }));
    assert.deepEqual(await syncSpendLimits(fake.admin, "acc-1", {}, ALL_ON), { updated: 2 });
    const rows = fake.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
    assert.equal(rows[0].monthly_cap_usd, 0, `${status} active-slot cap`);
    assert.equal(rows[1].monthly_cap_usd, 0, `${status} over-limit cap`);
  }
});

test("syncSpendLimits keeps the plan cap for active, past_due and comped accounts", async () => {
  const expected = monthlyCapUsd({ brands: 2, creditsPerMonth: 1000, topupCredits: 0, env: {} });
  for (const status of ["active", "past_due", "comped"] as const) {
    const fake = syncFake(accountRow({ status }));
    await syncSpendLimits(fake.admin, "acc-1", {}, ALL_ON);
    const rows = fake.queries.find((q) => q.table === "workspace_spend_limits")?.payload as Array<Record<string, unknown>>;
    assert.equal(rows[0].monthly_cap_usd, expected, `${status} active-slot cap`);
    assert.equal(rows[1].monthly_cap_usd, 0, `${status} over-limit cap`);
  }
});

test("syncSpendLimits surfaces an upsert failure", async () => {
  const fake = syncFake(accountRow(), { upsertError: { message: "write failed" } });
  await assert.rejects(syncSpendLimits(fake.admin, "acc-1", {}, ALL_ON), /write failed/);
});

test("syncSpendLimits never touches a workspace whose billing flag is off", async () => {
  const fake = syncFake(accountRow());
  const result = await syncSpendLimits(fake.admin, "acc-1", {}, {
    isFeatureEnabled: async () => false,
  });
  assert.deepEqual(result, { updated: 0 });
  assert.equal(fake.queries.some((q) => q.table === "workspace_spend_limits"), false);
  assert.deepEqual(fake.rpcCalls, [], "no balance read or write for disabled workspaces");
});

test("syncSpendLimits writes only billing-enabled workspaces in an allowlisted rollout", async () => {
  const fake = syncFake(accountRow());
  const checked: string[] = [];
  const result = await syncSpendLimits(fake.admin, "acc-1", {}, {
    isFeatureEnabled: async (_name, brandKey) => {
      checked.push(brandKey);
      return brandKey === "acme-two";
    },
  });
  assert.deepEqual(result, { updated: 1 });
  assert.deepEqual(checked.sort(), ["acme", "acme-two"]);
  const upsert = fake.queries.find((q) => q.table === "workspace_spend_limits");
  assert.ok(upsert);
  const rows = upsert.payload as Array<Record<string, unknown>>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brand_key, "acme-two", "the pilot workspace is left untouched");
  assert.equal(rows[0].monthly_cap_usd, 0);
});

test("syncMissingSpendLimits syncs lazily attached billing-enabled workspaces up to 200 accounts per tick", async () => {
  const groups = Array.from({ length: 205 }, (_, index) => ({
    accountId: `acc-${String(index + 1).padStart(3, "0")}`,
    brandKeys: [`brand-${index + 1}`],
  }));
  groups.unshift({ accountId: "pilot", brandKeys: ["pilot-brand"] });
  const upsertedBrands: string[] = [];
  const admin = {
    async rpc() {
      return { data: null, error: null };
    },
    from() {
      const filters: Array<[string, unknown]> = [];
      let mode: "select" | "upsert" = "select";
      let payload: unknown = null;
      const builder = {
        select() {
          mode = "select";
          return builder;
        },
        eq(col: string, value: unknown) {
          filters.push([col, value]);
          return builder;
        },
        order() {
          return builder;
        },
        upsert(next: unknown) {
          mode = "upsert";
          payload = next;
          return builder;
        },
        maybeSingle() {
          return Promise.resolve({ data: null, error: null });
        },
        then(resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) {
          if (mode === "upsert") {
            for (const row of payload as Array<Record<string, unknown>>) {
              upsertedBrands.push(String(row.brand_key));
            }
            return Promise.resolve({ data: null, error: null }).then(resolve, reject);
          }
          return Promise.resolve({ data: null, error: null }).then(resolve, reject);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;

  // Stub just the store calls used by syncMissingSpendLimits/syncSpendLimits.
  const store = {
    async accountsMissingBillingSpendLimits(limit: number) {
      return groups.slice(0, limit);
    },
    async get(accountId: string) {
      return accountRow({ id: accountId, status: "trial" });
    },
    async workspaces(accountId: string) {
      const isPilot = accountId === "pilot";
      const brand = isPilot ? "pilot-brand" : `brand-${Number(accountId.slice(4))}`;
      return [
        {
          brandKey: brand,
          displayName: brand,
          slotState: "active" as const,
          attachedAt: "2026-12-01T00:00:00.000Z",
        },
      ];
    },
    async balance() {
      return { available: 0, held: 0, planRemaining: 0, topupRemaining: 0, nextExpiry: null };
    },
  };
  const result = await syncMissingSpendLimits(
    admin,
    { BILLING_TRIAL_CAP_USD: "2" },
    {
      store: store as never,
      isFeatureEnabled: async (_name, brandKey) => brandKey !== "pilot-brand",
    },
  );
  assert.deepEqual(result, { updated: 200 });
  assert.equal(upsertedBrands.length, 200);
  assert.equal(upsertedBrands.includes("pilot-brand"), false);
  assert.equal(upsertedBrands.includes("brand-1"), true);
  assert.equal(upsertedBrands.includes("brand-201"), false, "only 200 accounts per tick");
});
