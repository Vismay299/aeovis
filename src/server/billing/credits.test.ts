import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import type { PriceQuote } from "../../shared/pricing.ts";
import "../../shared/pricing/actions/index.ts";
import { estimateScanRun } from "../../shared/pricing/actions/scanRun.ts";
import {
  listPricedActionKeys,
  quote,
  requireApprovedPrice,
  type PricingContext,
} from "../../shared/pricing/pricedActions.ts";
import { RATE_CARD } from "../../shared/billing/rateCard.ts";
import type { BillingAccount, CreditBalance } from "./accounts.ts";
import { beginCharge, computeQuoteCredits, creditsRefusal, startScanCharge, type QuoteCredits } from "./credits.ts";
import type { BillingState } from "./state.ts";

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

const strictAdmin = new Proxy(
  {},
  {
    get() {
      throw new Error("credits must not touch the database here");
    },
  },
) as unknown as SupabaseClient;

const NOW = new Date("2026-12-23T15:30:00.000Z"); // Wednesday; ISO week starts 2026-12-21

function makeAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "acc-1",
    ownerUserId: "user-1",
    status: "active",
    billingMode: "subscription",
    currency: "INR",
    interval: "month",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 519200,
    taxMinor: 79200,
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
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

const BALANCE: CreditBalance = {
  available: 100,
  held: 0,
  planRemaining: 100,
  topupRemaining: 0,
  nextExpiry: "2027-01-01T00:00:00.000Z",
};

function managedState(
  over: {
    account?: Partial<BillingAccount>;
    balance?: Partial<CreditBalance>;
    slot?: "active" | "over_limit";
  } = {},
): BillingState {
  const account = makeAccount(over.account);
  return {
    managed: true,
    accountId: account.id,
    account,
    slot: over.slot ?? "active",
    balance: { ...BALANCE, ...over.balance },
    canSpend: true,
  };
}

type QuoteOver = Partial<PriceQuote> & { engineAnswers?: Record<string, number> };

function makeQuote(over: QuoteOver = {}): PriceQuote {
  return {
    action: "keywords.research.run",
    currency: "USD",
    totalUsd: 0,
    expectedUsd: null,
    units: [],
    lines: [],
    monthly: null,
    warnings: [],
    blocked: null,
    priceVersion: "test",
    quotedAt: "2026-12-21T00:00:00.000Z",
    inputsHash: "a".repeat(64),
    ...over,
  } as PriceQuote;
}

const scanQuote = (questions: number, engineAnswers: Record<string, number>, over: QuoteOver = {}) =>
  makeQuote({
    action: "ai_visibility.scan.run",
    totalUsd: 0,
    units: [
      { key: "questions", label: "questions", count: questions },
      { key: "engines", label: "engines", count: Object.keys(engineAnswers).length },
      { key: "answers", label: "answers", count: questions * Object.keys(engineAnswers).length },
    ],
    engineAnswers,
    ...over,
  });

const quoteJobs = (rows: unknown[]) =>
  fakeAdmin({
    query: (log) => {
      if (log.table === "jobs") return { data: rows };
      return undefined;
    },
  });

test("computeQuoteCredits returns null for an unmanaged workspace without touching the database", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote(),
    env: {},
    now: NOW,
    state: { managed: false },
  });
  assert.equal(result, null);
});

test("computeQuoteCredits prices a sync action from the rate card", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote({ totalUsd: 0.05 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 100 } }),
  });
  assert.deepEqual(result, {
    required: 30,
    included: false,
    includedReason: null,
    available: 100,
    sufficient: true,
    status: "active",
    blocked: null,
  });
});

test("computeQuoteCredits blocks insufficient_credits with the exact copy and details", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote({ totalUsd: 0.05 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 20 } }),
  });
  assert.equal(result?.required, 30);
  assert.equal(result?.available, 20);
  assert.equal(result?.sufficient, false);
  assert.deepEqual(result?.blocked, {
    code: "insufficient_credits",
    message: "You need 30 credits for this. You have 20.",
    recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
  });
  const refusal = creditsRefusal(result as QuoteCredits);
  assert.ok(refusal instanceof AppError);
  assert.equal(refusal.status, 402);
  assert.equal(refusal.code, "insufficient_credits");
  assert.equal(refusal.message, "You need 30 credits for this. You have 20.");
  assert.equal(refusal.recovery, "Buy more credits or raise your monthly credits in Settings → Billing.");
  assert.deepEqual(refusal.details, { required: 30, available: 20 });
});

test("computeQuoteCredits blocks subscription_required for halted and cancelled accounts", async () => {
  for (const status of ["halted", "cancelled"] as const) {
    const result = await computeQuoteCredits({
      admin: strictAdmin,
      brandKey: "acme",
      action: "keywords.research.run",
      input: {},
      quote: makeQuote({ totalUsd: 0.05 }),
      env: {},
      now: NOW,
      state: managedState({ account: { status }, balance: { available: 1000 } }),
    });
    assert.equal(result?.required, 30);
    assert.equal(result?.sufficient, true);
    assert.deepEqual(result?.blocked, {
      code: "subscription_required",
      message: "Your plan is not active.",
      recovery: "Choose a plan in Settings → Billing to keep running this.",
    });
  }
});

test("computeQuoteCredits blocks brand_slot_required for an over-limit workspace", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote({ totalUsd: 0.05 }),
    env: {},
    now: NOW,
    state: managedState({ slot: "over_limit", balance: { available: 1000 } }),
  });
  assert.deepEqual(result?.blocked, {
    code: "brand_slot_required",
    message: "This workspace is not covered by your plan.",
    recovery: "Add a brand to your plan or choose it as an active brand in Settings → Billing.",
  });
});

test("past_due and comped accounts may spend when the slot is active", async () => {
  for (const status of ["past_due", "comped"] as const) {
    const result = await computeQuoteCredits({
      admin: strictAdmin,
      brandKey: "acme",
      action: "keywords.research.run",
      input: {},
      quote: makeQuote({ totalUsd: 0.05 }),
      env: {},
      now: NOW,
      state: managedState({ account: { status } }),
    });
    assert.equal(result?.blocked, null);
    assert.equal(result?.sufficient, true);
  }
});

test("trial accounts get one included trial scan and are refused everything else", async () => {
  const trial = managedState({
    account: { status: "trial", trialScanUsed: false },
    balance: { available: 0 },
  });
  const included = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(10, { aio: 10, perplexity: 10 }),
    env: {},
    now: NOW,
    state: trial,
  });
  assert.deepEqual(included, {
    required: 0,
    included: true,
    includedReason: "trial_scan",
    available: 0,
    sufficient: true,
    status: "trial",
    blocked: null,
  });

  const used = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(10, { aio: 10, perplexity: 10 }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "trial", trialScanUsed: true } }),
  });
  assert.equal(used?.required, 110);
  assert.equal(used?.included, false);
  assert.equal(used?.includedReason, null);
  assert.deepEqual(used?.blocked, {
    code: "subscription_required",
    message: "Your free scan has been used.",
    recovery: "Choose a plan in Settings → Billing to keep running this.",
  });

  const other = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote({ totalUsd: 0.05 }),
    env: {},
    now: NOW,
    state: trial,
  });
  assert.equal(other?.required, 30);
  assert.deepEqual(other?.blocked, {
    code: "subscription_required",
    message: "Your plan is not active.",
    recovery: "Choose a plan in Settings → Billing to keep running this.",
  });

  const overLimit = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(10, { aio: 10 }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "trial" }, slot: "over_limit" }),
  });
  assert.equal(overLimit?.blocked?.code, "brand_slot_required");
});

test("free actions are never refused for the plan's status, but included weekly scans still need a plan", async () => {
  // A baseline site audit with no Lighthouse and no rendering costs 0 credits.
  const audit = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "site_audit.run",
    input: { maxPages: 50, lighthouse: false, renderJavaScript: false },
    quote: makeQuote({ totalUsd: 0, units: [{ key: "pages", label: "Pages", count: 50 }] }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "trial" }, balance: { available: 0 } }),
  });
  assert.equal(audit?.required, 0);
  assert.equal(audit?.blocked, null);

  // Approve-recurring saves (mode none) for a halted account are not refused either.
  const save = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.schedule.save",
    input: { scheduleInterval: "weekly" },
    quote: makeQuote({ totalUsd: 0.3 }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "halted" }, balance: { available: 0 } }),
  });
  assert.equal(save?.required, 0);
  assert.equal(save?.blocked, null);

  // A halted account's included weekly scan (0 credits) is still refused.
  const noRow = fakeAdmin({
    query: (log) => (log.table === "billing_included_scans" ? { data: null } : undefined),
  });
  const halted = await computeQuoteCredits({
    admin: noRow.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(10, { aio: 10 }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "halted" } }),
  });
  assert.equal(halted?.required, 0);
  assert.equal(halted?.blocked?.code, "subscription_required");
});

test("the weekly included scan covers the first 30 answers per engine and charges only the extra", async () => {
  const noRow = fakeAdmin({
    query: (log) => {
      if (log.table === "billing_included_scans") return { data: null };
      return undefined;
    },
  });
  const covered = await computeQuoteCredits({
    admin: noRow.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(20, { aio: 20, perplexity: 20 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 0 } }),
  });
  assert.deepEqual(covered, {
    required: 0,
    included: true,
    includedReason: "weekly_scan",
    available: 0,
    sufficient: true,
    status: "active",
    blocked: null,
    weeklyAllowance: { questions: 30, credits: 30 * 1 + 30 * 10 },
  });
  assert.equal(noRow.queries.length, 1);
  assert.equal(noRow.queries[0].table, "billing_included_scans");
  assert.deepEqual(noRow.queries[0].filters, [
    { col: "brand_key", op: "eq", value: "acme" },
    { col: "week_start", op: "eq", value: "2026-12-21" },
  ]);
  assert.equal(noRow.queries[0].terminal, "maybeSingle");

  const extraRow = fakeAdmin({
    query: (log) => {
      if (log.table === "billing_included_scans") return { data: null };
      return undefined;
    },
  });
  const extra = await computeQuoteCredits({
    admin: extraRow.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(35, { aio: 35, perplexity: 35 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 55 } }),
  });
  // 5 extra answers on aio (1 each) + 5 on perplexity (10 each) = 55
  assert.equal(extra?.required, 55);
  assert.equal(extra?.included, true);
  assert.equal(extra?.includedReason, "weekly_scan");
  assert.equal(extra?.available, 55);
  assert.equal(extra?.sufficient, true);
  assert.equal(extra?.blocked, null);
});

test("a second scan in the same week costs every answer in credits", async () => {
  const fake = fakeAdmin({
    query: (log) => {
      if (log.table === "billing_included_scans") return { data: { brand_key: "acme" } };
      return undefined;
    },
  });
  const result = await computeQuoteCredits({
    admin: fake.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: scanQuote(10, { aio: 10, perplexity: 2 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 20 } }),
  });
  assert.equal(result?.required, 30);
  assert.equal(result?.included, false);
  assert.equal(result?.includedReason, null);
  assert.equal(result?.sufficient, false);
  assert.equal(result?.blocked?.code, "insufficient_credits");
  assert.equal(result?.blocked?.message, "You need 30 credits for this. You have 20.");
});

test("weekly extra credits fall back to the answers unit when engineAnswers is absent", async () => {
  const fake = fakeAdmin({
    query: (log) => {
      if (log.table === "billing_included_scans") return { data: null };
      return undefined;
    },
  });
  const result = await computeQuoteCredits({
    admin: fake.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote: makeQuote({
      action: "ai_visibility.scan.run",
      units: [
        { key: "questions", label: "questions", count: 35 },
        { key: "engines", label: "engines", count: 2 },
        { key: "answers", label: "answers", count: 70 },
      ],
    }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 1000 } }),
  });
  // Unknown engines fall back to 10 credits each: 70 answers × 10 = 700 total,
  // extra 5 questions × 2 engines × 10 = 100.
  assert.equal(result?.required, 100);
  assert.equal(result?.included, true);
  assert.equal(result?.includedReason, "weekly_scan");
});

test("questions.setup.run is free once (first_setup) and 50 credits after a completed setup job", async () => {
  const first = quoteJobs([]);
  const free = await computeQuoteCredits({
    admin: first.admin,
    brandKey: "acme",
    action: "questions.setup.run",
    input: {},
    quote: makeQuote({ action: "questions.setup.run" }),
    env: {},
    now: NOW,
    state: managedState(),
  });
  assert.deepEqual(free, {
    required: 0,
    included: true,
    includedReason: "first_setup",
    available: 100,
    sufficient: true,
    status: "active",
    blocked: null,
  });
  assert.equal(first.queries[0].table, "jobs");
  assert.equal(first.queries[0].columns, "id");
  assert.deepEqual(first.queries[0].filters, [
    { col: "brand_key", op: "eq", value: "acme" },
    { col: "kind", op: "eq", value: "questions.setup" },
    { col: "status", op: "eq", value: "completed" },
  ]);
  assert.equal(first.queries[0].limit, 1);

  const later = quoteJobs([{ id: "job-1" }]);
  const paid = await computeQuoteCredits({
    admin: later.admin,
    brandKey: "acme",
    action: "questions.setup.run",
    input: {},
    quote: makeQuote({ action: "questions.setup.run" }),
    env: {},
    now: NOW,
    state: managedState(),
  });
  assert.equal(paid?.required, 50);
  assert.equal(paid?.included, false);
  assert.equal(paid?.includedReason, null);
  assert.equal(paid?.blocked, null);

  const short = quoteJobs([{ id: "job-1" }]);
  const refused = await computeQuoteCredits({
    admin: short.admin,
    brandKey: "acme",
    action: "questions.setup.run",
    input: {},
    quote: makeQuote({ action: "questions.setup.run" }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 49 } }),
  });
  assert.equal(refused?.blocked?.code, "insufficient_credits");
  assert.equal(refused?.blocked?.message, "You need 50 credits for this. You have 49.");

  const trialSetup = quoteJobs([]);
  const trial = await computeQuoteCredits({
    admin: trialSetup.admin,
    brandKey: "acme",
    action: "questions.setup.run",
    input: {},
    quote: makeQuote({ action: "questions.setup.run" }),
    env: {},
    now: NOW,
    state: managedState({ account: { status: "trial" } }),
  });
  // The first setup is free, so onboarding can run it during the trial.
  assert.equal(trial?.required, 0);
  assert.equal(trial?.includedReason, "first_setup");
  assert.equal(trial?.blocked, null);
});

test("custom and none entries still return a credit number for the UI", async () => {
  const custom = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "content.draft.run",
    input: { format: "geo_article" },
    quote: makeQuote({ action: "content.draft.run", totalUsd: 0.15 }),
    env: {},
    now: NOW,
    state: managedState(),
  });
  assert.equal(custom?.required, 60);

  const none = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.schedule.save",
    input: { panelKey: "default", scheduleInterval: "weekly" },
    quote: makeQuote({ action: "ai_visibility.schedule.save" }),
    env: {},
    now: NOW,
    state: managedState(),
  });
  assert.equal(none?.required, 0);
  assert.equal(none?.blocked, null);
});

test("beginCharge returns null for zero credits without a hold", async () => {
  const result = await beginCharge(strictAdmin, {
    brandKey: "acme",
    accountId: "acc-1",
    action: "keywords.research.run",
    credits: 0,
    idempotencyKey: "idem-0",
  });
  assert.equal(result, null);
});

test("beginCharge holds credits, completes, refunds and attaches idempotently", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-1", existing: false, available: 370 } };
      }
      if (name === "billing_settle_hold") {
        return { data: { status: "debited", debited: 30, released: 0 } };
      }
      if (name === "billing_attach_hold") return { data: true };
      return undefined;
    },
  });
  const charge = await beginCharge(fake.admin, {
    brandKey: "acme",
    accountId: "acc-1",
    action: "keywords.research.run",
    credits: 30,
    idempotencyKey: "idem-1",
  });
  assert.ok(charge);
  assert.equal(charge.holdId, "h-1");
  assert.equal(charge.credits, 30);
  assert.deepEqual(fake.rpcCalls[0], {
    name: "billing_hold_credits",
    args: {
      p_account: "acc-1",
      p_brand: "acme",
      p_action: "keywords.research.run",
      p_credits: 30,
      p_idempotency: "idem-1",
      p_subject_kind: null,
      p_subject_id: null,
    },
  });

  await charge.complete();
  await charge.complete();
  await charge.refund("job_failed");
  await charge.refund("job_failed");
  await charge.attach({ kind: "job", id: "job-1" });
  await charge.attach({ kind: "job", id: "job-1" });

  assert.deepEqual(fake.rpcCalls.slice(1), [
    { name: "billing_settle_hold", args: { p_hold: "h-1", p_credits_used: 30, p_reason: null } },
    { name: "billing_settle_hold", args: { p_hold: "h-1", p_credits_used: 30, p_reason: null } },
    { name: "billing_settle_hold", args: { p_hold: "h-1", p_credits_used: 0, p_reason: "job_failed" } },
    { name: "billing_settle_hold", args: { p_hold: "h-1", p_credits_used: 0, p_reason: "job_failed" } },
    { name: "billing_attach_hold", args: { p_hold: "h-1", p_subject_kind: "job", p_subject_id: "job-1" } },
    { name: "billing_attach_hold", args: { p_hold: "h-1", p_subject_kind: "job", p_subject_id: "job-1" } },
  ]);
});

test("beginCharge returns the existing hold for a repeated idempotency key", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: { granted: true, hold_id: "h-old", existing: true, available: 0 },
    }),
  });
  const charge = await beginCharge(fake.admin, {
    brandKey: "acme",
    accountId: "acc-1",
    action: "keywords.research.run",
    credits: 30,
    idempotencyKey: "same-key",
  });
  assert.equal(charge?.holdId, "h-old");
  assert.equal(charge?.credits, 30);
});

test("beginCharge throws 402 insufficient_credits with required and available when the hold is refused", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: { granted: false, reason: "insufficient_credits", existing: false, available: 12 },
    }),
  });
  await assert.rejects(
    beginCharge(fake.admin, {
      brandKey: "acme",
      accountId: "acc-1",
      action: "keywords.research.run",
      credits: 50,
      idempotencyKey: "idem-short",
    }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "insufficient_credits");
      assert.equal(err.message, "You need 50 credits for this. You have 12.");
      assert.equal(err.recovery, "Buy more credits or raise your monthly credits in Settings → Billing.");
      assert.deepEqual(err.details, { required: 50, available: 12 });
      return true;
    },
  );
});

test("startScanCharge is a no-op for unmanaged workspaces", async () => {
  const result = await startScanCharge(strictAdmin, {
    brandKey: "acme",
    scanJobId: "scan-1",
    engineAnswers: { aio: 10 },
    questions: 10,
    now: NOW,
    env: {},
    state: { managed: false },
  });
  assert.deepEqual(result, { managed: false, included: false, credits: 0, charge: null });
});

test("startScanCharge claims the trial scan once and waits for no credits", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "acme",
    scanJobId: "scan-1",
    engineAnswers: { aio: 30, perplexity: 30 },
    questions: 30,
    now: NOW,
    env: {},
    state: managedState({ account: { status: "trial", trialScanUsed: false }, balance: { available: 0 } }),
  });
  assert.deepEqual(result, { managed: true, included: true, credits: 0, charge: null });
  assert.deepEqual(fake.rpcCalls, [
    {
      name: "billing_claim_included_scan",
      args: { p_brand: "acme", p_scan_job: "scan-1", p_week_start: "2026-12-21", p_trial: true },
    },
  ]);
});

test("startScanCharge refuses a trial whose scan was already used, including a lost claim race", async () => {
  const alreadyUsed = fakeAdmin();
  await assert.rejects(
    startScanCharge(alreadyUsed.admin, {
      brandKey: "acme",
      scanJobId: "scan-1",
      engineAnswers: { aio: 10 },
      questions: 10,
      now: NOW,
      env: {},
      state: managedState({ account: { status: "trial", trialScanUsed: true } }),
    }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "subscription_required");
      assert.equal(err.message, "Your free scan has been used.");
      assert.equal(err.recovery, "Choose a plan in Settings → Billing to keep running this.");
      return true;
    },
  );
  assert.deepEqual(alreadyUsed.rpcCalls, []);

  const lostRace = fakeAdmin({
    rpc: () => ({ data: false }),
  });
  await assert.rejects(
    startScanCharge(lostRace.admin, {
      brandKey: "acme",
      scanJobId: "scan-1",
      engineAnswers: { aio: 10 },
      questions: 10,
      now: NOW,
      env: {},
      state: managedState({ account: { status: "trial", trialScanUsed: false } }),
    }),
    (err: unknown) =>
      err instanceof AppError &&
      err.status === 402 &&
      err.code === "subscription_required" &&
      err.message === "Your free scan has been used.",
  );
  assert.equal(lostRace.rpcCalls.length, 1);
});

test("startScanCharge refuses over-limit trial, halted/cancelled and over-limit active workspaces before claiming", async () => {
  const cases: Array<{
    state: BillingState;
    code: string;
    message: string;
  }> = [
    {
      state: managedState({ account: { status: "trial" }, slot: "over_limit" }),
      code: "brand_slot_required",
      message: "This workspace is not covered by your plan.",
    },
    {
      state: managedState({ account: { status: "halted" } }),
      code: "subscription_required",
      message: "Your plan is not active.",
    },
    {
      state: managedState({ account: { status: "cancelled" } }),
      code: "subscription_required",
      message: "Your plan is not active.",
    },
    {
      state: managedState({ slot: "over_limit" }),
      code: "brand_slot_required",
      message: "This workspace is not covered by your plan.",
    },
  ];
  for (const c of cases) {
    const fake = fakeAdmin();
    await assert.rejects(
      startScanCharge(fake.admin, {
        brandKey: "acme",
        scanJobId: "scan-1",
        engineAnswers: { aio: 10 },
        questions: 10,
        now: NOW,
        env: {},
        state: c.state,
      }),
      (err: unknown) => {
        assert.ok(err instanceof AppError);
        assert.equal(err.status, 402);
        assert.equal(err.code, c.code);
        assert.equal(err.message, c.message);
        return true;
      },
    );
    assert.deepEqual(fake.rpcCalls, []);
  }
});

test("startScanCharge claims the weekly allowance and holds only the extra questions with subject scan_job", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-scan", existing: false, available: 90 } };
      }
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "acme",
    scanJobId: "scan-1",
    engineAnswers: { aio: 35, gemini: 35 },
    questions: 35,
    now: NOW,
    env: {},
    state: managedState({ balance: { available: 100 } }),
  });
  assert.equal(result.managed, true);
  assert.equal(result.included, true);
  assert.equal(result.credits, 10);
  assert.equal(result.charge?.holdId, "h-scan");
  assert.equal(result.charge?.credits, 10);
  assert.deepEqual(fake.rpcCalls, [
    {
      name: "billing_claim_included_scan",
      args: { p_brand: "acme", p_scan_job: "scan-1", p_week_start: "2026-12-21", p_trial: false },
    },
    {
      name: "billing_hold_credits",
      args: {
        p_account: "acc-1",
        p_brand: "acme",
        p_action: "ai_visibility.scan.run",
        p_credits: 10,
        p_idempotency: "scan:scan-1",
        p_subject_kind: "scan_job",
        p_subject_id: "scan-1",
      },
    },
  ]);
});

test("startScanCharge with a covered weekly scan holds nothing", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "acme",
    scanJobId: "scan-2",
    engineAnswers: { aio: 20, perplexity: 20 },
    questions: 20,
    now: NOW,
    env: {},
    state: managedState(),
  });
  assert.equal(result.managed, true);
  assert.equal(result.included, true);
  assert.equal(result.credits, 0);
  assert.equal(result.charge, null);
  assert.equal(fake.rpcCalls.length, 1);
  assert.equal(fake.rpcCalls[0].name, "billing_claim_included_scan");
});

test("startScanCharge charges every answer when the week's included scan was already claimed", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: false };
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-full", existing: false, available: 70 } };
      }
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "acme",
    scanJobId: "scan-3",
    engineAnswers: { aio: 10, perplexity: 2 },
    questions: 10,
    now: NOW,
    env: {},
    state: managedState(),
  });
  assert.equal(result.included, false);
  assert.equal(result.credits, 30);
  assert.equal(result.charge?.holdId, "h-full");
  assert.equal(result.charge?.credits, 30);
  const hold = fake.rpcCalls.find((c) => c.name === "billing_hold_credits");
  assert.equal(hold?.args.p_credits, 30);
  assert.equal(hold?.args.p_subject_kind, "scan_job");
  assert.equal(hold?.args.p_subject_id, "scan-3");
});

test("beginCharge throws 409 duplicate_paid_call when the idempotency key was used for a different price", async () => {
  const fake = fakeAdmin({
    rpc: () => ({
      data: {
        granted: false,
        existing: true,
        hold_id: "h-old",
        reason: "idempotency_mismatch",
        available: 470,
      },
    }),
  });
  await assert.rejects(
    beginCharge(fake.admin, {
      brandKey: "acme",
      accountId: "acc-1",
      action: "keywords.research.run",
      credits: 200,
      idempotencyKey: "same-key",
    }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 409);
      assert.equal(err.code, "duplicate_paid_call");
      assert.equal(
        err.message,
        "This request was already started with a different price. Start it again.",
      );
      return true;
    },
  );
});

test("startScanCharge propagates a 402 insufficient_credits refusal for the remainder and unclaims the included scan", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_hold_credits") {
        return { data: { granted: false, reason: "insufficient_credits", existing: false, available: 5 } };
      }
      if (name === "billing_unclaim_included_scan") return { data: true };
      return undefined;
    },
  });
  await assert.rejects(
    startScanCharge(fake.admin, {
      brandKey: "acme",
      scanJobId: "scan-4",
      engineAnswers: { aio: 35, perplexity: 35 },
      questions: 35,
      now: NOW,
      env: {},
      state: managedState({ balance: { available: 5 } }),
    }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "insufficient_credits");
      assert.equal(err.message, "You need 55 credits for this. You have 5.");
      assert.deepEqual(err.details, { required: 55, available: 5 });
      return true;
    },
  );
  assert.deepEqual(fake.rpcCalls.map((c) => c.name), [
    "billing_claim_included_scan",
    "billing_hold_credits",
    "billing_unclaim_included_scan",
  ]);
  assert.deepEqual(fake.rpcCalls[2].args, { p_scan_job: "scan-4" });
});

test("startScanCharge unclaims the included scan when the remainder hold fails with a database error", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_hold_credits") return { error: { message: "hold write failed" } };
      if (name === "billing_unclaim_included_scan") return { data: true };
      return undefined;
    },
  });
  await assert.rejects(
    startScanCharge(fake.admin, {
      brandKey: "acme",
      scanJobId: "scan-err",
      engineAnswers: { aio: 35 },
      questions: 35,
      now: NOW,
      env: {},
      state: managedState(),
    }),
    /hold write failed/,
  );
  assert.deepEqual(fake.rpcCalls.map((c) => c.name), [
    "billing_claim_included_scan",
    "billing_hold_credits",
    "billing_unclaim_included_scan",
  ]);
  assert.deepEqual(fake.rpcCalls[2].args, { p_scan_job: "scan-err" });
});

test("startScanCharge and computeQuoteCredits share the extra-credit fallback for an empty engineAnswers object", async () => {
  const emptyAnswers = {} as Record<string, number>;
  const quote = makeQuote({
    action: "ai_visibility.scan.run",
    units: [
      { key: "questions", label: "questions", count: 35 },
      { key: "engines", label: "engines", count: 1 },
      { key: "answers", label: "answers", count: 35 },
    ],
    engineAnswers: emptyAnswers,
  });
  const quoteFake = fakeAdmin({
    query: (log) => (log.table === "billing_included_scans" ? { data: null } : undefined),
  });
  const quoted = await computeQuoteCredits({
    admin: quoteFake.admin,
    brandKey: "acme",
    action: "ai_visibility.scan.run",
    input: { panelKey: "default" },
    quote,
    env: {},
    now: NOW,
    state: managedState(),
  });
  assert.equal(quoted?.required, 50, "5 extra questions × 10 fallback credits");

  const scanFake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-empty", existing: false, available: 50 } };
      }
      return undefined;
    },
  });
  const result = await startScanCharge(scanFake.admin, {
    brandKey: "acme",
    scanJobId: "scan-empty",
    engineAnswers: emptyAnswers,
    questions: 35,
    now: NOW,
    env: {},
    state: managedState(),
  });
  assert.equal(result.included, true);
  assert.equal(result.credits, 50);
  const hold = scanFake.rpcCalls.find((c) => c.name === "billing_hold_credits");
  assert.equal(hold?.args.p_credits, 50);
});

test("startScanCharge allows past_due accounts with an active slot", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_claim_included_scan") return { data: true };
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "acme",
    scanJobId: "scan-5",
    engineAnswers: { aio: 30 },
    questions: 30,
    now: NOW,
    env: {},
    state: managedState({ account: { status: "past_due" } }),
  });
  assert.equal(result.managed, true);
  assert.equal(result.included, true);
  assert.equal(result.credits, 0);
});

test("startScanCharge without a state resolves the billing state from the admin client", async () => {
  const fake = fakeAdmin({
    rpc: (name) => {
      if (name === "billing_account_for_brand") return { data: "acc-1" };
      if (name === "billing_account_balance") {
        return {
          data: {
            available: 200,
            held: 0,
            plan_remaining: 200,
            topup_remaining: 0,
            next_expiry: null,
          },
        };
      }
      if (name === "billing_claim_included_scan") return { data: true };
      if (name === "billing_hold_credits") {
        return { data: { granted: true, hold_id: "h-9", existing: false, available: 195 } };
      }
      return undefined;
    },
    query: (log) => {
      if (log.table === "billing_accounts") {
        return {
          data: {
            id: "acc-1",
            owner_user_id: "user-1",
            status: "active",
            billing_mode: "subscription",
            currency: "INR",
            billing_interval: "month",
            brands: 1,
            credits_per_month: 1000,
          },
        };
      }
      if (log.table === "billing_account_workspaces") return { data: { slot_state: "active" } };
      return undefined;
    },
  });
  const result = await startScanCharge(fake.admin, {
    brandKey: "scan-default-brand",
    scanJobId: "scan-6",
    engineAnswers: { aio: 35 },
    questions: 35,
    now: NOW,
    env: { NODE_ENV: "production", FEATURE_BILLING: "on" },
  });
  assert.equal(result.managed, true);
  assert.equal(result.included, true);
  assert.equal(result.credits, 5);
  assert.equal(result.charge?.holdId, "h-9");
  assert.deepEqual(
    fake.rpcCalls.map((c) => c.name),
    ["billing_account_for_brand", "billing_account_balance", "billing_claim_included_scan", "billing_hold_credits"],
  );
});

// --- Integration with quote() / requireApprovedPrice() (F30-AC-12/13) ---

function managedAdmin(opts: {
  status?: string;
  available?: number;
  slot?: "active" | "over_limit";
  holdGranted?: boolean;
  holdAvailable?: number;
  setupCompleted?: boolean;
} = {}) {
  const status = opts.status ?? "active";
  const available = opts.available ?? 500;
  return fakeAdmin({
    rpc: (name) => {
      if (name === "billing_account_for_brand") return { data: "acc-1" };
      if (name === "billing_account_balance") {
        return {
          data: {
            available,
            held: 0,
            plan_remaining: available,
            topup_remaining: 0,
            next_expiry: null,
          },
        };
      }
      if (name === "billing_hold_credits") {
        if (opts.holdGranted === false) {
          return {
            data: {
              granted: false,
              reason: "insufficient_credits",
              existing: false,
              available: opts.holdAvailable ?? 0,
            },
          };
        }
        return { data: { granted: true, hold_id: "h-charge", existing: false, available } };
      }
      return undefined;
    },
    query: (log) => {
      if (log.table === "billing_accounts") {
        return {
          data: {
            id: "acc-1",
            owner_user_id: "user-1",
            status,
            billing_mode: "subscription",
            currency: "INR",
            billing_interval: "month",
            brands: 1,
            credits_per_month: 1000,
            trial_scan_used: false,
          },
        };
      }
      if (log.table === "billing_account_workspaces") {
        return { data: { slot_state: opts.slot ?? "active" } };
      }
      if (log.table === "billing_included_scans") return { data: null };
      if (log.table === "jobs") {
        const completedQuery = log.filters.some(
          (f) => f.col === "status" && f.op === "eq" && f.value === "completed",
        );
        if (completedQuery) return { data: opts.setupCompleted ? [{ id: "setup-job" }] : [] };
        return { data: null };
      }
      return undefined;
    },
  });
}

let brandSeq = 0;
const freshBrand = (prefix: string) => `${prefix}-${(brandSeq += 1)}.example`;

function billingContext(admin: SupabaseClient, brandKey: string, env: Record<string, string | undefined>): PricingContext {
  return { brandKey, admin, env: { NODE_ENV: "production", ...env }, now: NOW };
}

const MANAGED_ENV = { FEATURE_BILLING: "on" };

test("listPricedActionKeys returns every registered action, sorted, matching the rate card", () => {
  const keys = listPricedActionKeys();
  assert.ok(keys.length > 0);
  assert.deepEqual(keys, [...keys].sort());
  assert.deepEqual(keys, Object.keys(RATE_CARD).sort());
  assert.ok(keys.includes("questions.research.run"));
});

test("estimateScanRun returns engineAnswers as engine name to answer count", async () => {
  const ctx: PricingContext = {
    brandKey: "acme",
    admin: {} as SupabaseClient,
    env: { SCAN_PROBE_RESERVATION_USD: "0.2" },
    now: NOW,
  };
  const result = await estimateScanRun(ctx, { panelKey: "default" }, {
    listPanels: async () => [
      {
        artifact_key: "default",
        state: "approved",
        payload: { prompts: [{ text: "q1" }, { text: "q2" }] },
      },
    ],
    resolveEngines: () => ({
      configured: ["aio", "perplexity"],
      requested: ["aio", "perplexity"],
    }),
    engineStats: async () => [],
    dispatchControl: async () => null,
    daySpend: async () => 0,
    position: async () => null,
  });
  assert.deepEqual(result.engineAnswers, { aio: 2, perplexity: 2 });
});

test("quote attaches credits for a managed workspace and omits them when unmanaged", async () => {
  const unmanaged = await quote(
    "questions.research.run",
    billingContext(strictAdmin, freshBrand("quote-unmanaged"), { FEATURE_BILLING: "off" }),
    { keyword: "seo" },
  );
  assert.equal("credits" in unmanaged, false);

  const fake = managedAdmin({ status: "active", available: 500 });
  const managed = await quote(
    "questions.research.run",
    billingContext(fake.admin, freshBrand("quote-managed"), MANAGED_ENV),
    { keyword: "seo" },
  );
  assert.ok(managed.credits);
  assert.equal(managed.credits.required, 100);
  assert.equal(managed.credits.included, false);
  assert.equal(managed.credits.includedReason, null);
  assert.equal(managed.credits.available, 500);
  assert.equal(managed.credits.sufficient, true);
  assert.equal(managed.credits.status, "active");
  assert.equal(managed.credits.blocked, null);
  assert.equal(managed.action, "questions.research.run");
});

test("quote reports blocked credits without refusing the quote", async () => {
  const fake = managedAdmin({ status: "active", available: 50 });
  const q = await quote(
    "questions.research.run",
    billingContext(fake.admin, freshBrand("quote-blocked"), MANAGED_ENV),
    { keyword: "seo" },
  );
  assert.equal(q.credits?.required, 100);
  assert.equal(q.credits?.available, 50);
  assert.equal(q.credits?.sufficient, false);
  assert.equal(q.credits?.blocked?.code, "insufficient_credits");
  assert.equal(q.credits?.blocked?.message, "You need 100 credits for this. You have 50.");
  assert.equal(
    q.credits?.blocked?.recovery,
    "Buy more credits or raise your monthly credits in Settings → Billing.",
  );
});

test("requireApprovedPrice keeps unmanaged results and adds null credits and charge", async () => {
  const ctx = billingContext(strictAdmin, freshBrand("approve-unmanaged"), { FEATURE_BILLING: "off" });
  const approved = await requireApprovedPrice("questions.research.run", ctx, { keyword: "seo" }, undefined);
  assert.equal(approved.source, "implicit");
  assert.equal(approved.credits, null);
  assert.equal(approved.charge, null);
  assert.equal(approved.approvedMaxUsd, approved.quote.totalUsd);
  assert.equal("credits" in approved.quote, false);
});

test("requireApprovedPrice holds credits for a sync action and returns the charge", async () => {
  const fake = managedAdmin({ status: "active", available: 500 });
  const brandKey = freshBrand("approve-sync");
  const ctx = billingContext(fake.admin, brandKey, MANAGED_ENV);
  const approved = await requireApprovedPrice(
    "questions.research.run",
    ctx,
    { keyword: "seo" },
    1,
    { idempotencyKey: "idem-sync-1" },
  );
  assert.equal(approved.source, "dialog");
  assert.equal(approved.credits?.required, 100);
  assert.ok(approved.charge);
  assert.equal(approved.charge.holdId, "h-charge");
  assert.equal(approved.charge.credits, 100);

  const holds = fake.rpcCalls.filter((c) => c.name === "billing_hold_credits");
  assert.equal(holds.length, 1);
  assert.deepEqual(holds[0].args, {
    p_account: "acc-1",
    p_brand: brandKey,
    p_action: "questions.research.run",
    p_credits: 100,
    p_idempotency: "idem-sync-1",
    p_subject_kind: null,
    p_subject_id: null,
  });

  await approved.charge?.complete();
  const settle = fake.rpcCalls.find((c) => c.name === "billing_settle_hold");
  assert.deepEqual(settle?.args, { p_hold: "h-charge", p_credits_used: 100, p_reason: null });
});

test("requireApprovedPrice generates a key and respects charge:false and custom/none modes", async () => {
  const generated = managedAdmin({ status: "active", available: 500 });
  const brandKey = freshBrand("approve-generated");
  const first = await requireApprovedPrice(
    "questions.research.run",
    billingContext(generated.admin, brandKey, MANAGED_ENV),
    { keyword: "seo" },
    1,
  );
  assert.ok(first.charge);
  const hold = generated.rpcCalls.find((c) => c.name === "billing_hold_credits");
  assert.match(String(hold?.args.p_idempotency), /^questions\.research\.run:[0-9a-f-]{36}$/);

  const skipped = managedAdmin({ status: "active", available: 500 });
  const noCharge = await requireApprovedPrice(
    "questions.research.run",
    billingContext(skipped.admin, freshBrand("approve-no-charge"), MANAGED_ENV),
    { keyword: "seo" },
    1,
    { charge: false },
  );
  assert.equal(noCharge.charge, null);
  assert.equal(noCharge.credits?.required, 100);
  assert.equal(skipped.rpcCalls.some((c) => c.name === "billing_hold_credits"), false);

  const custom = managedAdmin({ status: "active", available: 500 });
  const customApproved = await requireApprovedPrice(
    "content.draft.run",
    billingContext(custom.admin, freshBrand("approve-custom"), MANAGED_ENV),
    { format: "geo_article" },
    1,
  );
  assert.equal(customApproved.credits?.required, 60);
  assert.equal(customApproved.charge, null);
  assert.equal(custom.rpcCalls.some((c) => c.name === "billing_hold_credits"), false);
});

test("requireApprovedPrice charges job-mode actions", async () => {
  const fake = managedAdmin({ status: "active", available: 500, setupCompleted: true });
  const brandKey = freshBrand("approve-job");
  const approved = await requireApprovedPrice(
    "questions.setup.run",
    billingContext(fake.admin, brandKey, MANAGED_ENV),
    {},
    1,
    { idempotencyKey: "idem-job-1" },
  );
  assert.equal(approved.credits?.required, 50);
  assert.equal(approved.credits?.included, false);
  assert.equal(approved.charge?.holdId, "h-charge");
  assert.equal(approved.charge?.credits, 50);
  const hold = fake.rpcCalls.find((c) => c.name === "billing_hold_credits");
  assert.equal(hold?.args.p_credits, 50);
  assert.equal(hold?.args.p_idempotency, "idem-job-1");
});

test("requireApprovedPrice refuses blocked quotes with 402 creditsRefusal", async () => {
  const trial = managedAdmin({ status: "trial" });
  await assert.rejects(
    requireApprovedPrice(
      "questions.research.run",
      billingContext(trial.admin, freshBrand("approve-trial"), MANAGED_ENV),
      { keyword: "seo" },
      1,
    ),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "subscription_required");
      assert.equal(err.message, "Your plan is not active.");
      assert.equal(err.recovery, "Choose a plan in Settings → Billing to keep running this.");
      assert.deepEqual(err.details, { required: 100, available: 500 });
      return true;
    },
  );

  const short = managedAdmin({ status: "active", available: 50 });
  await assert.rejects(
    requireApprovedPrice(
      "questions.research.run",
      billingContext(short.admin, freshBrand("approve-short"), MANAGED_ENV),
      { keyword: "seo" },
      1,
    ),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "insufficient_credits");
      assert.equal(err.message, "You need 100 credits for this. You have 50.");
      assert.deepEqual(err.details, { required: 100, available: 50 });
      return true;
    },
  );

  const race = managedAdmin({ status: "active", available: 500, holdGranted: false, holdAvailable: 7 });
  await assert.rejects(
    requireApprovedPrice(
      "questions.research.run",
      billingContext(race.admin, freshBrand("approve-race"), MANAGED_ENV),
      { keyword: "seo" },
      1,
    ),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 402);
      assert.equal(err.code, "insufficient_credits");
      assert.equal(err.message, "You need 100 credits for this. You have 7.");
      assert.deepEqual(err.details, { required: 100, available: 7 });
      return true;
    },
  );
});

test("computeQuoteCredits gives a schedule quote the credits each scheduled scan uses", async () => {
  const quoteFor = (questions: number) =>
    computeQuoteCredits({
      admin: strictAdmin,
      brandKey: "acme",
      action: "ai_visibility.schedule.save",
      input: { scheduleInterval: "weekly" },
      quote: scanQuote(questions, { chatgpt: questions, perplexity: questions }, {
        action: "ai_visibility.schedule.save",
      }),
      env: {},
      now: NOW,
      state: managedState({ balance: { available: 1000 } }),
    });

  // 30 questions: the weekly allowance covers the whole scheduled scan.
  const covered = await quoteFor(30);
  assert.equal(covered?.required, 0);
  assert.equal(covered?.blocked, null);
  assert.deepEqual(covered?.scheduledScan, { full: 30 * 1 + 30 * 10, includedWeekly: 0 });
  assert.deepEqual(covered?.weeklyAllowance, { questions: 30, credits: 30 * 1 + 30 * 10 });

  // 40 questions: the 10 extra questions per engine are charged each week.
  const extra = await quoteFor(40);
  assert.equal(extra?.required, 0);
  assert.deepEqual(extra?.scheduledScan, { full: 40 * 1 + 40 * 10, includedWeekly: 10 * 1 + 10 * 10 });
  assert.deepEqual(extra?.weeklyAllowance, { questions: 30, credits: 30 * 1 + 30 * 10 });
});

test("computeQuoteCredits adds no scheduledScan to other actions", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "keywords.research.run",
    input: {},
    quote: makeQuote({ totalUsd: 0.05 }),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 100 } }),
  });
  assert.equal("scheduledScan" in (result ?? {}), false);
});

test("computeQuoteCredits names the credits of each scheduled run for free tracker saves (qa13-2)", async () => {
  const base = { admin: strictAdmin, brandKey: "acme", env: {}, now: NOW, state: managedState({ balance: { available: 500 } }) };
  const snapshots = await computeQuoteCredits({
    ...base,
    action: "backlinks.snapshots.track",
    input: { interval: "weekly" },
    quote: makeQuote({
      action: "backlinks.snapshots.track",
      totalUsd: 0.024036,
      monthly: { interval: "weekly", runsPerMonth: 4, totalUsd: 0.096144 },
    }),
  });
  assert.equal(snapshots?.required, 0);
  // max(5, floorCredits(0.024036)) = max(5, 10) = 10, as backlinks/jobs.ts charges.
  assert.deepEqual(snapshots?.scheduledRun, { credits: 10, interval: "weekly", runsPerMonth: 4 });

  const ranks = await computeQuoteCredits({
    ...base,
    action: "rank_tracking.config.save",
    input: {},
    quote: makeQuote({
      action: "rank_tracking.config.save",
      totalUsd: 0.5,
      units: [
        { key: "keywords", label: "keywords", count: 25 },
        { key: "devices", label: "devices", count: 2 },
      ],
      monthly: { interval: "daily", runsPerMonth: 30, totalUsd: 15 },
    }),
  });
  // Scheduled checks run queued: 1 credit per keyword per device.
  assert.deepEqual(ranks?.scheduledRun, { credits: 50, interval: "daily", runsPerMonth: 30 });

  const manual = await computeQuoteCredits({
    ...base,
    action: "rank_tracking.config.save",
    input: {},
    quote: makeQuote({ action: "rank_tracking.config.save", monthly: null }),
  });
  assert.equal("scheduledRun" in (manual ?? {}), false);
});

test("computeQuoteCredits charges an explore quote only for the models it will ask", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "ai_visibility.explore.run",
    input: { models: ["chatgpt", "gemini", "perplexity"] },
    quote: makeQuote({
      action: "ai_visibility.explore.run",
      totalUsd: 0.13,
      units: [
        { key: "models", label: "models", count: 3 },
        { key: "reused", label: "reused answers", count: 0 },
      ],
      billableModels: ["chatgpt", "perplexity"],
    } as QuoteOver),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 500 } }),
  });
  assert.equal(result?.required, 60);
});

test("computeQuoteCredits names the follow-up page a backlink lookup also charges (qa13-1)", async () => {
  const quoteFor = (available: number) =>
    computeQuoteCredits({
      admin: strictAdmin,
      brandKey: "acme",
      action: "backlinks.lookup.run",
      input: {},
      quote: makeQuote({
        action: "backlinks.lookup.run",
        totalUsd: 0.087012,
        followUpCharges: [{ action: "backlinks.page", label: "the first 50 backlinks", usd: 0.0258 }],
      } as QuoteOver),
      env: {},
      now: NOW,
      state: managedState({ balance: { available } }),
    });
  const result = await quoteFor(500);
  // The lookup itself still charges 35; the rows page (charged separately as
  // backlinks.page) is max(1, ceil(0.0258 × 400)) = 11.
  assert.equal(result?.required, 35);
  assert.deepEqual(result?.alsoCharged, [{ label: "the first 50 backlinks", credits: 11 }]);
  assert.equal(result?.blocked, null);

  // 40 available covers the lookup but not the click: refuse before spending.
  const short = await quoteFor(40);
  assert.equal(short?.blocked?.code, "insufficient_credits");
});

test("computeQuoteCredits does not price a lookup's first page twice above the credit floor", async () => {
  const result = await computeQuoteCredits({
    admin: strictAdmin,
    brandKey: "acme",
    action: "backlinks.lookup.run",
    input: {},
    quote: makeQuote({
      action: "backlinks.lookup.run",
      // $0.15 of lookup work plus a $0.05 first page that backlinks.page charges itself.
      totalUsd: 0.2,
      followUpCharges: [{ action: "backlinks.page", label: "the first 50 backlinks", usd: 0.05 }],
    } as QuoteOver),
    env: {},
    now: NOW,
    state: managedState({ balance: { available: 1000 } }),
  });
  // Lookup: max(35, ceil(0.15 × 400)) = 60, not ceil(0.2 × 400) = 80.
  assert.equal(result?.required, 60);
  // Page: max(1, ceil(0.05 × 400)) = 20.
  assert.deepEqual(result?.alsoCharged, [{ label: "the first 50 backlinks", credits: 20 }]);
  assert.equal(result?.sufficient, true);
});
