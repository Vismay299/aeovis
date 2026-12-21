import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAccountStore } from "./accounts.ts";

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

const ACCOUNT_ROW = {
  id: "acc-1",
  owner_user_id: "user-1",
  status: "active",
  billing_mode: "subscription",
  currency: "INR",
  billing_interval: "month",
  brands: 2,
  credits_per_month: 3000,
  price_minor: 1038400,
  tax_minor: 158400,
  current_period_start: "2026-12-01T00:00:00.000Z",
  current_period_end: "2027-01-01T00:00:00.000Z",
  next_grant_at: null,
  pending_brands: 3,
  pending_credits: 4000,
  pending_effective_at: "2027-01-01T00:00:00.000Z",
  reauth_subscription_id: "sub_new",
  cancel_at_period_end: false,
  trial_scan_used: true,
  billing_email: "owner@acme.example",
  billing_name: "Acme Pvt Ltd",
  billing_country: "IN",
  gstin: "27AAAAA0000A1Z5",
  comp_note: null,
  credits_low_notified_at: null,
  created_at: "2026-11-20T10:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
};

test("createAccountStore.accountIdForBrand calls billing_account_for_brand and returns account id or null", async () => {
  const first = fakeAdmin({ rpc: () => ({ data: "acc-1" }) });
  assert.equal(await createAccountStore(first.admin).accountIdForBrand("acme"), "acc-1");
  assert.deepEqual(first.rpcCalls, [
    { name: "billing_account_for_brand", args: { p_brand: "acme" } },
  ]);

  const none = fakeAdmin({ rpc: () => ({ data: null }) });
  assert.equal(await createAccountStore(none.admin).accountIdForBrand("ghost"), null);
});

test("get and getByOwner map every account column to camelCase", async () => {
  const byId = fakeAdmin({ query: () => ({ data: ACCOUNT_ROW }) });
  const account = await createAccountStore(byId.admin).get("acc-1");
  assert.deepEqual(account, {
    id: "acc-1",
    ownerUserId: "user-1",
    status: "active",
    billingMode: "subscription",
    currency: "INR",
    interval: "month",
    brands: 2,
    creditsPerMonth: 3000,
    priceMinor: 1038400,
    taxMinor: 158400,
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
    nextGrantAt: null,
    pendingBrands: 3,
    pendingCredits: 4000,
    pendingEffectiveAt: "2027-01-01T00:00:00.000Z",
    reauthSubscriptionId: "sub_new",
    cancelAtPeriodEnd: false,
    trialScanUsed: true,
    billingEmail: "owner@acme.example",
    billingName: "Acme Pvt Ltd",
    billingCountry: "IN",
    gstin: "27AAAAA0000A1Z5",
    compNote: null,
    creditsLowNotifiedAt: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  });
  assert.deepEqual(byId.queries[0], {
    table: "billing_accounts",
    action: "select",
    columns: "*",
    filters: [{ col: "id", op: "eq", value: "acc-1" }],
    terminal: "maybeSingle",
  });

  const byOwner = fakeAdmin({ query: () => ({ data: { ...ACCOUNT_ROW, status: "trial", billing_mode: null, currency: null, billing_interval: null } }) });
  const trial = await createAccountStore(byOwner.admin).getByOwner("user-1");
  assert.equal(trial?.status, "trial");
  assert.equal(trial?.billingMode, null);
  assert.equal(trial?.currency, null);
  assert.equal(trial?.interval, null);
  assert.deepEqual(byOwner.queries[0].filters, [{ col: "owner_user_id", op: "eq", value: "user-1" }]);

  const missing = fakeAdmin({ query: () => ({ data: null }) });
  assert.equal(await createAccountStore(missing.admin).get("acc-x"), null);
});

test("update sends snake_case columns through billing_accounts", async () => {
  const fake = fakeAdmin({ query: () => ({ data: null }) });
  await createAccountStore(fake.admin).update("acc-1", {
    status: "halted",
    next_grant_at: "2027-01-01T00:00:00.000Z",
  });
  assert.deepEqual(fake.queries[0], {
    table: "billing_accounts",
    action: "update",
    filters: [{ col: "id", op: "eq", value: "acc-1" }],
    payload: { status: "halted", next_grant_at: "2027-01-01T00:00:00.000Z" },
    terminal: "await",
  });
});

test("workspaces reads slot rows with the brand's display name, oldest first", async () => {
  const fake = fakeAdmin({
    query: () => ({
      data: [
        {
          brand_key: "acme",
          slot_state: "active",
          attached_at: "2026-12-01T00:00:00.000Z",
          customer_brands: { display_name: "Acme" },
        },
        {
          brand_key: "acme-2",
          slot_state: "over_limit",
          attached_at: "2026-12-02T00:00:00.000Z",
          customer_brands: [{ display_name: "Acme Two" }],
        },
      ],
    }),
  });
  const list = await createAccountStore(fake.admin).workspaces("acc-1");
  assert.deepEqual(list, [
    { brandKey: "acme", displayName: "Acme", slotState: "active", attachedAt: "2026-12-01T00:00:00.000Z" },
    { brandKey: "acme-2", displayName: "Acme Two", slotState: "over_limit", attachedAt: "2026-12-02T00:00:00.000Z" },
  ]);
  assert.equal(fake.queries[0].table, "billing_account_workspaces");
  assert.equal(
    fake.queries[0].columns,
    "brand_key, slot_state, attached_at, customer_brands(display_name)",
  );
  assert.deepEqual(fake.queries[0].filters, [{ col: "account_id", op: "eq", value: "acc-1" }]);
  assert.deepEqual(fake.queries[0].order, { col: "attached_at", ascending: true });
});

test("slotFor returns the slot state or null, and chooseActiveBrands/setSlotStates call their RPCs", async () => {
  const active = fakeAdmin({ query: () => ({ data: { slot_state: "active" } }) });
  assert.equal(await createAccountStore(active.admin).slotFor("acme"), "active");
  assert.deepEqual(active.queries[0].filters, [{ col: "brand_key", op: "eq", value: "acme" }]);

  const over = fakeAdmin({ query: () => ({ data: { slot_state: "over_limit" } }) });
  assert.equal(await createAccountStore(over.admin).slotFor("acme-2"), "over_limit");

  const missing = fakeAdmin({ query: () => ({ data: null }) });
  assert.equal(await createAccountStore(missing.admin).slotFor("ghost"), null);

  const calls = fakeAdmin({ rpc: () => ({ data: null }) });
  const store = createAccountStore(calls.admin);
  await store.chooseActiveBrands("acc-1", ["acme", "acme-2"]);
  await store.setSlotStates("acc-1");
  assert.deepEqual(calls.rpcCalls, [
    {
      name: "billing_choose_active_brands",
      args: { p_account: "acc-1", p_brands: ["acme", "acme-2"] },
    },
    { name: "billing_set_slot_states", args: { p_account: "acc-1" } },
  ]);
});

test("balance maps the RPC jsonb and defaults missing fields to zero", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: {
        available: 940,
        held: 60,
        plan_remaining: 800,
        topup_remaining: 140,
        next_expiry: "2027-01-01T00:00:00.000Z",
      },
    }),
  });
  assert.deepEqual(await createAccountStore(fake.admin).balance("acc-1"), {
    available: 940,
    held: 60,
    planRemaining: 800,
    topupRemaining: 140,
    nextExpiry: "2027-01-01T00:00:00.000Z",
  });
  assert.deepEqual(fake.rpcCalls, [{ name: "billing_account_balance", args: { p_account: "acc-1" } }]);

  const empty = fakeAdmin({ rpc: () => ({ data: null }) });
  assert.deepEqual(await createAccountStore(empty.admin).balance("acc-1"), {
    available: 0,
    held: 0,
    planRemaining: 0,
    topupRemaining: 0,
    nextExpiry: null,
  });
});

test("grant, adjust and hold call their RPCs with the spec's named arguments", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_grant_credits") return { data: { bucket_id: "b-1", created: true } };
      if (name === "billing_adjust_credits") return { data: { available: 1234 } };
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-1", existing: false, available: 500 } };
      }
      return undefined;
    },
  });
  const store = createAccountStore(fake.admin);

  assert.deepEqual(
    await store.grant({
      accountId: "acc-1",
      source: "plan",
      credits: 1000,
      ref: "sub:pay_1",
      expiresAt: "2027-01-01T00:00:00.000Z",
    }),
    { bucketId: "b-1", created: true },
  );
  assert.deepEqual(
    await store.grant({
      accountId: "acc-1",
      source: "adjustment",
      credits: 50,
      ref: "adj:1",
      expiresAt: "2027-12-01T00:00:00.000Z",
      periodStart: "2026-12-01T00:00:00.000Z",
      note: "support credit",
    }),
    { bucketId: "b-1", created: true },
  );
  assert.deepEqual(
    await store.adjust({ accountId: "acc-1", delta: -20, note: "goodwill fix", ref: "adj:2" }),
    { available: 1234 },
  );
  assert.deepEqual(
    await store.hold({
      accountId: "acc-1",
      brandKey: "acme",
      action: "keywords.research.run",
      credits: 30,
      idempotencyKey: "idem-1",
      subject: { kind: "job", id: "job-1" },
    }),
    { granted: true, holdId: "h-1", existing: false, available: 500 },
  );
  assert.deepEqual(
    await store.hold({
      accountId: "acc-1",
      brandKey: "acme",
      action: "keywords.research.run",
      credits: 30,
      idempotencyKey: "idem-2",
    }),
    { granted: true, holdId: "h-1", existing: false, available: 500 },
  );

  assert.deepEqual(fake.rpcCalls, [
    {
      name: "billing_grant_credits",
      args: {
        p_account: "acc-1",
        p_source: "plan",
        p_credits: 1000,
        p_ref: "sub:pay_1",
        p_expires_at: "2027-01-01T00:00:00.000Z",
        p_period_start: null,
        p_note: null,
      },
    },
    {
      name: "billing_grant_credits",
      args: {
        p_account: "acc-1",
        p_source: "adjustment",
        p_credits: 50,
        p_ref: "adj:1",
        p_expires_at: "2027-12-01T00:00:00.000Z",
        p_period_start: "2026-12-01T00:00:00.000Z",
        p_note: "support credit",
      },
    },
    {
      name: "billing_adjust_credits",
      args: { p_account: "acc-1", p_delta: -20, p_note: "goodwill fix", p_ref: "adj:2" },
    },
    {
      name: "billing_hold_credits",
      args: {
        p_account: "acc-1",
        p_brand: "acme",
        p_action: "keywords.research.run",
        p_credits: 30,
        p_idempotency: "idem-1",
        p_subject_kind: "job",
        p_subject_id: "job-1",
      },
    },
    {
      name: "billing_hold_credits",
      args: {
        p_account: "acc-1",
        p_brand: "acme",
        p_action: "keywords.research.run",
        p_credits: 30,
        p_idempotency: "idem-2",
        p_subject_kind: null,
        p_subject_id: null,
      },
    },
  ]);
});

test("hold reports a refusal reason and insufficient available credits", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: { granted: false, reason: "insufficient_credits", existing: false, available: 12 },
    }),
  });
  const result = await createAccountStore(fake.admin).hold({
    accountId: "acc-1",
    brandKey: "acme",
    action: "keywords.research.run",
    credits: 30,
    idempotencyKey: "idem-1",
  });
  assert.deepEqual(result, {
    granted: false,
    holdId: null,
    existing: false,
    available: 12,
    reason: "insufficient_credits",
  });
});

test("attach, settle, claimIncludedScan, settleSubjectHolds, expire and grants call their RPCs", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_attach_hold") return { data: true };
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_settle_hold") {
        return { data: { status: "debited", debited: 40, released: 10 } };
      }
      if (name === "billing_settle_subject_holds") {
        return { data: { debited: 2, released: 1, unclaimed: 1 } };
      }
      if (name === "billing_expire_credits") return { data: 7 };
      if (name === "billing_monthly_grants") return { data: 3 };
      return undefined;
    },
  });
  const store = createAccountStore(fake.admin);

  assert.equal(await store.attach("h-1", { kind: "scan_job", id: "scan-1" }), true);
  assert.deepEqual(await store.settle("h-1", 40), { status: "debited", debited: 40, released: 10 });
  await store.settle("h-2", 0, "orphaned");
  assert.equal(
    await store.claimIncludedScan({
      brandKey: "acme",
      scanJobId: "scan-1",
      weekStart: "2026-12-21",
      trial: false,
    }),
    true,
  );
  assert.deepEqual(await store.settleSubjectHolds(), { debited: 2, released: 1, unclaimed: 1 });
  assert.deepEqual(await store.settleSubjectHolds(500), { debited: 2, released: 1, unclaimed: 1 });
  assert.equal(await store.expireCredits(new Date("2026-12-21T00:00:00.000Z")), 7);
  assert.equal(await store.monthlyGrants(new Date("2026-12-21T00:00:00.000Z")), 3);

  assert.deepEqual(fake.rpcCalls, [
    {
      name: "billing_attach_hold",
      args: { p_hold: "h-1", p_subject_kind: "scan_job", p_subject_id: "scan-1" },
    },
    { name: "billing_settle_hold", args: { p_hold: "h-1", p_credits_used: 40, p_reason: null } },
    { name: "billing_settle_hold", args: { p_hold: "h-2", p_credits_used: 0, p_reason: "orphaned" } },
    {
      name: "billing_claim_included_scan",
      args: {
        p_brand: "acme",
        p_scan_job: "scan-1",
        p_week_start: "2026-12-21",
        p_trial: false,
      },
    },
    { name: "billing_settle_subject_holds", args: { p_limit: 200 } },
    { name: "billing_settle_subject_holds", args: { p_limit: 500 } },
    { name: "billing_expire_credits", args: { p_now: "2026-12-21T00:00:00.000Z" } },
    { name: "billing_monthly_grants", args: { p_now: "2026-12-21T00:00:00.000Z" } },
  ]);
});

test("usage sums debit rows by action; recentLedger maps rows; listForOps and accountSpend map", async () => {
  const fake = fakeAdmin({
    query: (log) => {
      if (log.table === "credit_ledger" && log.limit === undefined) {
        return {
          data: [
            { action: "keywords.research.run", credits: 30 },
            { action: "domain.lookup.run", credits: 15 },
            { action: "keywords.research.run", credits: 30 },
          ],
        };
      }
      if (log.table === "credit_ledger") {
        return {
          data: [
            {
              kind: "debit",
              credits: 30,
              available_delta: 0,
              action: "keywords.research.run",
              brand_key: "acme",
              note: null,
              created_at: "2026-12-21T09:00:00.000Z",
            },
          ],
        };
      }
      if (log.table === "billing_accounts" && log.order) {
        return { data: [ACCOUNT_ROW] };
      }
      return undefined;
    },
    rpc: (name) => {
      if (name === "billing_account_spend") {
        return { data: [{ account_id: "acc-1", spent_usd: "12.5" }, { account_id: "acc-2", spent_usd: 3 }] };
      }
      return undefined;
    },
  });
  const store = createAccountStore(fake.admin);

  assert.deepEqual(await store.usage("acc-1", "2026-12-01T00:00:00.000Z"), [
    { action: "keywords.research.run", credits: 60 },
    { action: "domain.lookup.run", credits: 15 },
  ]);
  const usageQuery = fake.queries[0];
  assert.equal(usageQuery.table, "credit_ledger");
  assert.deepEqual(usageQuery.filters, [
    { col: "account_id", op: "eq", value: "acc-1" },
    { col: "kind", op: "eq", value: "debit" },
    { col: "created_at", op: "gte", value: "2026-12-01T00:00:00.000Z" },
  ]);

  assert.deepEqual(await store.recentLedger("acc-1", 25), [
    {
      kind: "debit",
      credits: 30,
      availableDelta: 0,
      action: "keywords.research.run",
      brandKey: "acme",
      note: null,
      createdAt: "2026-12-21T09:00:00.000Z",
    },
  ]);
  const ledgerQuery = fake.queries[1];
  assert.deepEqual(ledgerQuery.filters, [
    { col: "account_id", op: "eq", value: "acc-1" },
    { col: "kind", op: "eq", value: "debit" },
  ]);
  assert.deepEqual(ledgerQuery.order, { col: "created_at", ascending: false });
  assert.equal(ledgerQuery.limit, 25);

  const ops = await store.listForOps();
  assert.equal(ops.length, 1);
  assert.equal(ops[0].id, "acc-1");
  assert.deepEqual(fake.queries[2].order, { col: "created_at", ascending: false });

  const spend = await store.accountSpend("2026-12-01T00:00:00.000Z");
  assert.deepEqual([...spend.entries()], [["acc-1", 12.5], ["acc-2", 3]]);
  assert.deepEqual(fake.rpcCalls, [
    { name: "billing_account_spend", args: { p_default_since: "2026-12-01T00:00:00.000Z" } },
  ]);
});

test("database errors surface as thrown errors", async () => {
  const rpcFail = fakeAdmin({ rpc: () => ({ error: { message: "rpc boom" } }) });
  await assert.rejects(() => createAccountStore(rpcFail.admin).balance("acc-1"), /rpc boom/);

  const queryFail = fakeAdmin({ query: () => ({ error: { message: "select boom" } }) });
  await assert.rejects(() => createAccountStore(queryFail.admin).get("acc-1"), /select boom/);
  await assert.rejects(
    () => createAccountStore(queryFail.admin).update("acc-1", { status: "active" }),
    /select boom/,
  );
});

test("hold maps an idempotency_mismatch refusal", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: {
        granted: false,
        existing: true,
        hold_id: "h-existing",
        reason: "idempotency_mismatch",
        available: 470,
      },
    }),
  });
  const result = await createAccountStore(fake.admin).hold({
    accountId: "acc-1",
    brandKey: "acme",
    action: "keywords.research.run",
    credits: 200,
    idempotencyKey: "same-key",
  });
  assert.deepEqual(result, {
    granted: false,
    holdId: "h-existing",
    existing: true,
    available: 470,
    reason: "idempotency_mismatch",
  });
});

test("unclaimIncludedScan and applyDueRenewals call their RPCs", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_unclaim_included_scan") return { data: true };
      if (name === "billing_apply_due_renewals") return { data: 2 };
      return undefined;
    },
  });
  const store = createAccountStore(fake.admin);
  assert.equal(await store.unclaimIncludedScan("scan-9"), true);
  assert.equal(await store.applyDueRenewals(new Date("2026-12-21T00:00:00.000Z")), 2);
  assert.deepEqual(fake.rpcCalls, [
    { name: "billing_unclaim_included_scan", args: { p_scan_job: "scan-9" } },
    {
      name: "billing_apply_due_renewals",
      args: { p_now: "2026-12-21T00:00:00.000Z" },
    },
  ]);
});

test("credit job candidate queries return only the affected accounts", async () => {
  const fake = fakeAdmin({
    query: (log) => {
      if (log.table === "credit_buckets") {
        return {
          data: [
            { account_id: "acc-1" },
            { account_id: "acc-1" },
            { account_id: "acc-2" },
          ],
        };
      }
      if (log.table === "billing_accounts" && log.action === "select") {
        return {
          data: [
            {
              id: "paid-month",
              status: "active",
              billing_interval: "month",
              current_period_end: "2027-01-01T00:00:00.000Z",
              next_grant_at: "2026-12-21T00:00:00.000Z",
            },
            {
              id: "paid-year-blocked",
              status: "active",
              billing_interval: "year",
              current_period_end: "2027-01-01T00:00:00.000Z",
              next_grant_at: "2027-01-01T00:00:00.000Z",
            },
            {
              id: "paid-year-ok",
              status: "past_due",
              billing_interval: "year",
              current_period_end: "2027-01-01T00:00:00.000Z",
              next_grant_at: "2026-12-21T00:00:00.000Z",
            },
            {
              id: "comped-year",
              status: "comped",
              billing_interval: "year",
              current_period_end: "2026-12-01T00:00:00.000Z",
              next_grant_at: "2026-12-21T00:00:00.000Z",
            },
            {
              id: "paid-year-open",
              status: "active",
              billing_interval: "year",
              current_period_end: null,
              next_grant_at: "2026-12-21T00:00:00.000Z",
            },
          ],
        };
      }
      if (log.table === "billing_orders") {
        return {
          data: [
            { account_id: "acc-1", applied_at: null },
            { account_id: "acc-1", applied_at: "2026-12-21T00:00:00.000Z" },
            { account_id: "acc-2", applied_at: null },
          ],
        };
      }
      if (log.table === "billing_account_workspaces") {
        return {
          data: [
            { account_id: "acc-1", brand_key: "synced" },
            { account_id: "acc-1", brand_key: "missing-a" },
            { account_id: "acc-2", brand_key: "missing-b" },
            { account_id: "acc-3", brand_key: "missing-c" },
          ],
        };
      }
      if (log.table === "workspace_spend_limits") {
        return { data: [{ brand_key: "synced" }] };
      }
      return undefined;
    },
  });
  const store = createAccountStore(fake.admin);

  assert.deepEqual(
    await store.accountsWithExpiringCredits(new Date("2026-12-21T00:00:00.000Z")),
    ["acc-1", "acc-2"],
  );
  const bucketQuery = fake.queries.find((q) => q.table === "credit_buckets");
  assert.deepEqual(bucketQuery?.filters, [
    { col: "expires_at", op: "lte", value: "2026-12-21T00:00:00.000Z" },
    { col: "remaining", op: "gt", value: 0 },
  ]);

  assert.deepEqual(
    await store.accountsDueForMonthlyGrant(new Date("2026-12-21T00:00:00.000Z")),
    ["paid-month", "paid-year-ok", "comped-year", "paid-year-open"],
  );

  assert.deepEqual(await store.accountsWithUnappliedPaidRenewals(), ["acc-1", "acc-2"]);

  assert.deepEqual(await store.accountsMissingBillingSpendLimits(200), [
    { accountId: "acc-1", brandKeys: ["missing-a"] },
    { accountId: "acc-2", brandKeys: ["missing-b"] },
    { accountId: "acc-3", brandKeys: ["missing-c"] },
  ]);
  assert.deepEqual(await store.accountsMissingBillingSpendLimits(1), [
    { accountId: "acc-1", brandKeys: ["missing-a"] },
  ]);
});
