import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createMemoryJobStore } from "../jobs/memoryStore.ts";
import { listPeriodics } from "../jobs/periodic.ts";
import { getJobDefinition } from "../jobs/registry.ts";
import { runJob } from "../jobs/runner.ts";
import { enqueueSystemJob } from "../jobs/enqueue.ts";
import type { BillingFlagFn } from "./spendLimits.ts";
import {
  BILLING_CREDITS_PERIODIC,
  BILLING_CREDITS_TICK_KIND,
  registerBillingCreditJobs,
  resetBillingCreditJobDeps,
} from "./creditJobs.ts";

type Filter = { col: string; op: "eq" | "in" | "gte" | "lte" | "gt"; value: unknown };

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
        lte(col: string, value: unknown) {
          log.filters.push({ col, op: "lte", value });
          return builder;
        },
        gt(col: string, value: unknown) {
          log.filters.push({ col, op: "gt", value });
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

const AT = Date.parse("2026-12-21T09:15:30.000Z");

const ACCOUNTS = [
  { id: "acc-1", owner_user_id: "u-1", status: "active", brands: 1, credits_per_month: 1000 },
  { id: "acc-2", owner_user_id: "u-2", status: "exempt", brands: 1, credits_per_month: 0 },
];

const WORKSPACES: Record<string, unknown[]> = {
  "acc-1": [
    {
      brand_key: "acme",
      slot_state: "active",
      attached_at: "2026-12-01T00:00:00.000Z",
      customer_brands: { display_name: "Acme" },
    },
  ],
  "acc-2": [
    {
      brand_key: "pilot",
      slot_state: "active",
      attached_at: "2026-12-01T00:00:00.000Z",
      customer_brands: { display_name: "Pilot" },
    },
  ],
};

type CreditJobOptions = {
  settled?: unknown;
  expired?: number;
  granted?: number;
  renewalsApplied?: number;
  expiringAccounts?: Array<{ account_id: string }>;
  dueGrantAccounts?: Array<Record<string, unknown>>;
  renewalOrders?: Array<Record<string, unknown>>;
  accounts?: Array<Record<string, unknown>>;
  workspaces?: Record<string, unknown[]>;
  missingWorkspaces?: Array<Record<string, unknown>>;
  billingLimitBrands?: string[];
  topupRemaining?: number;
};

function creditJobAdmin(opts: CreditJobOptions = {}) {
  const accounts = opts.accounts ?? ACCOUNTS;
  const workspaces = opts.workspaces ?? WORKSPACES;
  const billingLimitBrands =
    opts.billingLimitBrands ??
    Object.values(workspaces)
      .flat()
      .map((row) => String((row as Record<string, unknown>).brand_key));
  return fakeAdmin({
    rpc: (name) => {
      if (name === "billing_settle_subject_holds") {
        return { data: opts.settled ?? { debited: 2, released: 1, unclaimed: 1 } };
      }
      if (name === "billing_expire_credits") return { data: opts.expired ?? 0 };
      if (name === "billing_monthly_grants") return { data: opts.granted ?? 0 };
      if (name === "billing_apply_due_renewals") return { data: opts.renewalsApplied ?? 0 };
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
    query: (log) => {
      if (log.table === "credit_buckets") {
        return { data: opts.expiringAccounts ?? [] };
      }
      if (log.table === "billing_orders") {
        return { data: opts.renewalOrders ?? [] };
      }
      if (log.table === "billing_accounts" && log.order) return { data: accounts };
      if (log.table === "billing_accounts" && log.terminal === "maybeSingle") {
        const id = log.filters.find((f) => f.col === "id")?.value;
        return { data: accounts.find((a) => a.id === id) ?? null };
      }
      if (log.table === "billing_accounts" && log.action === "select") {
        return { data: opts.dueGrantAccounts ?? [] };
      }
      if (log.table === "billing_account_workspaces") {
        if (typeof log.columns === "string" && !log.columns.includes("customer_brands")) {
          return { data: opts.missingWorkspaces ?? [] };
        }
        const accountId = String(log.filters.find((f) => f.col === "account_id")?.value ?? "");
        return { data: workspaces[accountId] ?? [] };
      }
      if (log.table === "workspace_spend_limits" && log.action === "select") {
        return { data: billingLimitBrands.map((brand_key) => ({ brand_key })) };
      }
      if (log.table === "workspace_spend_limits" && log.action === "upsert") {
        return { error: null };
      }
      return undefined;
    },
  });
}

async function runTick(
  admin: SupabaseClient,
  env: Record<string, string | undefined>,
  at = AT,
  isFeatureEnabled: BillingFlagFn = async () => true,
) {
  const store = createMemoryJobStore({ now: () => at });
  registerBillingCreditJobs({
    store,
    admin,
    env,
    now: () => new Date(at),
    selfContinue: () => undefined,
    isFeatureEnabled,
  });
  const { jobId } = await enqueueSystemJob(
    BILLING_CREDITS_TICK_KIND,
    {},
    { dedupeKey: `test:${at}` },
    { store, now: () => at, selfContinue: () => undefined },
  );
  await store.claimDue("test-owner", 1, 300, jobId);
  const claimed = await store.getJob(jobId);
  assert.ok(claimed);
  const outcome = await runJob(claimed, {
    store,
    owner: "test-owner",
    deadlineMs: at + 120_000,
    now: () => at,
    selfContinue: () => undefined,
  });
  if (outcome !== "completed") {
    console.log("DIAG steps", JSON.stringify([...store.steps.values()].map((s) => ({ name: s.name, status: s.status, error_code: s.error_code, error_message: s.error_message }))));
  }
  const job = await store.getJob(jobId);

  return { outcome, job, store, jobId };
}

test.afterEach(() => {
  resetBillingCreditJobDeps();
});

test("credit jobs register one periodic (60 s) and one tick job idempotently", () => {
  registerBillingCreditJobs();
  registerBillingCreditJobs();

  const periodics = listPeriodics().filter((p) => p.name === BILLING_CREDITS_PERIODIC);
  assert.equal(periodics.length, 1);
  assert.equal(periodics[0].everySeconds, 60);
  assert.equal(periodics[0].name, "billing.credits");

  const def = getJobDefinition(BILLING_CREDITS_TICK_KIND);
  assert.ok(def);
  assert.equal(BILLING_CREDITS_TICK_KIND, "billing.credits.tick");
});

test("the billing.credits periodic enqueues one billing.credits.tick per minute with a dedupe key", async () => {
  const store = createMemoryJobStore({ now: () => AT });
  registerBillingCreditJobs({ store, selfContinue: () => undefined });
  const periodic = listPeriodics().find((p) => p.name === BILLING_CREDITS_PERIODIC);
  assert.ok(periodic);

  const t0 = new Date(AT);
  const t30s = new Date(AT + 30_000);
  const t60s = new Date(AT + 60_000);
  await periodic.run(t0);
  await periodic.run(t30s);
  await periodic.run(t60s);

  const queued = [...store.jobs.values()].filter((j) => j.kind === BILLING_CREDITS_TICK_KIND);
  assert.equal(queued.length, 2);
  const minute0 = t0.toISOString().slice(0, 16);
  const minute1 = t60s.toISOString().slice(0, 16);
  assert.equal(queued[0].dedupe_key, `billing.credits:${minute0}`);
  assert.equal(queued[1].dedupe_key, `billing.credits:${minute1}`);
  assert.equal(queued[0].trigger, "system");
  assert.deepEqual(queued[0].payload, {});
});

test("billing.credits.tick settles holds, expires credits and grants monthly credits with DB steps", async () => {
  const fake = creditJobAdmin({ granted: 0, expired: 0 });
  const { outcome, job, store } = await runTick(fake.admin, { BILLING_PERPLEXITY_ANSWER_USD: "0.008" });

  assert.equal(outcome, "completed");
  assert.deepEqual(job?.result, {
    settled: { debited: 2, released: 1, unclaimed: 1 },
    expired: 0,
    granted: 0,
    renewalsApplied: 0,
    synced: 0,
    missingSynced: 0,
  });
  assert.deepEqual(fake.rpcCalls, [
    { name: "billing_settle_subject_holds", args: { p_limit: 500 } },
    { name: "billing_expire_credits", args: { p_now: new Date(AT).toISOString() } },
    { name: "billing_monthly_grants", args: { p_now: new Date(AT).toISOString() } },
    { name: "billing_apply_due_renewals", args: { p_now: new Date(AT).toISOString() } },
  ]);
  // No grants or expiries changed, so no account sync is run.
  assert.equal(fake.queries.some((q) => q.table === "workspace_spend_limits" && q.action === "upsert"), false);
  assert.equal(fake.queries.some((q) => q.table === "billing_accounts" && q.order), false);

  const stepNames = [...store.steps.values()]
    .filter((s) => s.job_id === job?.id)
    .map((s) => s.name);
  assert.deepEqual(stepNames, [
    "settle-subject-holds",
    "expire-credits",
    "monthly-grants",
    "apply-due-renewals",
    "sync-missing-spend-limits",
  ]);
});

test("billing.credits.tick re-syncs only the accounts whose monthly grants changed", async () => {
  const fake = creditJobAdmin({
    granted: 2,
    expired: 0,
    topupRemaining: 0,
    dueGrantAccounts: [{ id: "acc-1" }],
  });
  const env = { BILLING_PERPLEXITY_ANSWER_USD: "0.008" };
  const { outcome, job, store } = await runTick(fake.admin, env);

  assert.equal(outcome, "completed");
  assert.deepEqual(job?.result, {
    settled: { debited: 2, released: 1, unclaimed: 1 },
    expired: 0,
    granted: 2,
    renewalsApplied: 0,
    synced: 1,
    missingSynced: 0,
  });

  const upserts = fake.queries.filter((q) => q.table === "workspace_spend_limits" && q.action === "upsert");
  assert.equal(upserts.length, 1, "only the granted account's workspace is synced");
  const rows = upserts[0].payload as Array<Record<string, unknown>>;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].brand_key, "acme");
  assert.equal(rows[0].daily_cap_usd, null);
  assert.equal(rows[0].monthly_cap_usd, 6.66);
  assert.equal(rows[0].updated_by, "billing");
  assert.equal(
    fake.queries.some(
      (q) =>
        q.table === "workspace_spend_limits" &&
        q.action === "upsert" &&
        Array.isArray(q.payload) &&
        q.payload.some((r: any) => r.brand_key === "pilot"),
    ),
    false,
  );

  const stepNames = [...store.steps.values()]
    .filter((s) => s.job_id === job?.id)
    .map((s) => s.name);
  assert.deepEqual(stepNames, [
    "settle-subject-holds",
    "expire-credits",
    "monthly-grants",
    "apply-due-renewals",
    "sync-spend-limits",
    "sync-missing-spend-limits",
  ]);
});

test("billing.credits.tick re-syncs spend caps when top-up credits expire", async () => {
  const fake = creditJobAdmin({
    granted: 0,
    expired: 1,
    expiringAccounts: [{ account_id: "acc-1" }],
    topupRemaining: 0,
  });
  const { outcome, job } = await runTick(fake.admin, {});
  const result = (job?.result ?? {}) as Record<string, unknown>;
  assert.equal(outcome, "completed");
  assert.equal(result.expired, 1);
  assert.equal(result.granted, 0);
  assert.equal(result.synced, 1);
  const upsert = fake.queries.find((q) => q.table === "workspace_spend_limits" && q.action === "upsert");
  assert.ok(upsert, "the expired account's cap is re-synced without any grant");
  const rows = upsert.payload as Array<Record<string, unknown>>;
  assert.equal(rows[0].brand_key, "acme");
  assert.equal(rows[0].monthly_cap_usd, 5.85);
});

test("billing.credits.tick applies due renewals and syncs the affected accounts", async () => {
  const fake = creditJobAdmin({
    granted: 0,
    expired: 0,
    renewalsApplied: 1,
    renewalOrders: [
      { account_id: "acc-1", applied_at: null },
      { account_id: "acc-2", applied_at: "2026-12-20T00:00:00.000Z" },
    ],
  });
  const { outcome, job } = await runTick(fake.admin, {});
  const result = (job?.result ?? {}) as Record<string, unknown>;
  assert.equal(outcome, "completed");
  assert.equal(result.renewalsApplied, 1);
  assert.equal(result.synced, 1);
  assert.ok(
    fake.rpcCalls.some(
      (call) =>
        call.name === "billing_apply_due_renewals" &&
        call.args.p_now === new Date(AT).toISOString(),
    ),
  );
  const upsert = fake.queries.find((q) => q.table === "workspace_spend_limits" && q.action === "upsert");
  assert.ok(upsert);
  const rows = upsert.payload as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map((r) => r.brand_key), ["acme"]);
});

test("billing.credits.tick syncs lazily attached billing-enabled workspaces but never pilot workspaces", async () => {
  const accounts = [
    { id: "acc-1", owner_user_id: "u-1", status: "active", brands: 1, credits_per_month: 1000 },
    { id: "acc-trial", owner_user_id: "u-2", status: "trial", brands: 1, credits_per_month: 0 },
    { id: "acc-pilot", owner_user_id: "u-3", status: "trial", brands: 1, credits_per_month: 0 },
  ];
  const workspaces = {
    "acc-1": [
      {
        brand_key: "acme",
        slot_state: "active",
        attached_at: "2026-12-01T00:00:00.000Z",
        customer_brands: { display_name: "Acme" },
      },
    ],
    "acc-trial": [
      {
        brand_key: "lazy-trial",
        slot_state: "active",
        attached_at: "2026-12-01T00:00:00.000Z",
        customer_brands: { display_name: "Lazy Trial" },
      },
    ],
    "acc-pilot": [
      {
        brand_key: "pilot-brand",
        slot_state: "active",
        attached_at: "2026-12-01T00:00:00.000Z",
        customer_brands: { display_name: "Pilot" },
      },
    ],
  };
  const fake = creditJobAdmin({
    accounts,
    workspaces,
    billingLimitBrands: ["acme"],
    missingWorkspaces: [
      { account_id: "acc-trial", brand_key: "lazy-trial" },
      { account_id: "acc-pilot", brand_key: "pilot-brand" },
    ],
    granted: 0,
    expired: 0,
  });
  const flag: BillingFlagFn = async (_name, brandKey) =>
    brandKey === "acme" || brandKey === "lazy-trial";
  const { outcome, job } = await runTick(fake.admin, { BILLING_TRIAL_CAP_USD: "2" }, AT, flag);
  assert.equal(outcome, "completed");
  assert.equal(((job?.result ?? {}) as Record<string, unknown>).missingSynced, 1);
  const upserts = fake.queries.filter((q) => q.table === "workspace_spend_limits" && q.action === "upsert");
  assert.equal(upserts.length, 1);
  const rows = upserts[0].payload as Array<Record<string, unknown>>;
  assert.deepEqual(rows.map((r) => r.brand_key), ["lazy-trial"]);
  assert.equal(rows[0].monthly_cap_usd, 2);
  assert.equal(rows[0].updated_by, "billing");
});

test("billing.credits.tick never touches pilot workspaces when the billing flag is off", async () => {
  const fake = creditJobAdmin({
    granted: 1,
    expired: 1,
    expiringAccounts: [{ account_id: "acc-1" }],
    dueGrantAccounts: [{ id: "acc-1" }],
    missingWorkspaces: [{ account_id: "acc-2", brand_key: "pilot" }],
    billingLimitBrands: [],
  });
  const { outcome, job } = await runTick(fake.admin, {}, AT, async () => false);
  const result = (job?.result ?? {}) as Record<string, unknown>;
  assert.equal(outcome, "completed");
  assert.equal(result.synced, 0);
  assert.equal(result.missingSynced, 0);
  const upserts = fake.queries.filter((q) => q.table === "workspace_spend_limits" && q.action === "upsert");
  assert.equal(upserts.length, 0, "no spend cap is written while FEATURE_BILLING is off");
});
