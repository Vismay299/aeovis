import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../../shared/http/appError.ts";
import {
  evaluateScheduledScan,
  startScheduledScan,
  type DueCustomerSchedule,
  type ScanStartContext,
} from "./aiVisibilitySchedules.ts";
import type { WindowPlan } from "./runDue.ts";

const NOW = new Date("2026-10-21T00:00:00.000Z");
const JOB_ID = "0c2a4b1e-8d1f-4f35-9b5e-2e0c6f1a7d90";

function makeRow(over: Partial<DueCustomerSchedule> = {}): DueCustomerSchedule {
  return {
    key: "offcult.in",
    observedNextRunAt: "2026-10-20T03:30:00.000Z",
    interval: "weekly",
    approvedMaxUsd: 25,
    userId: null,
    ...over,
  };
}

function makePlan(over: Partial<WindowPlan> = {}): WindowPlan {
  return {
    run: "2026-10-20T03:30:00.000Z",
    missed: [],
    next: "2026-10-27T03:30:00.000Z",
    ...over,
  };
}

function makeQuote(over: Record<string, unknown> = {}): any {
  return {
    action: "ai_visibility.scan.run",
    totalUsd: 20,
    expectedUsd: 15,
    units: [
      { key: "questions", label: "questions", count: 30 },
      { key: "engines", label: "engines", count: 2 },
      { key: "answers", label: "answers", count: 60 },
    ],
    lines: [],
    monthly: null,
    warnings: [],
    blocked: null,
    engineAnswers: { chatgpt: 30, perplexity: 30 },
    ...over,
  };
}

function managedState(over: Record<string, unknown> = {}): any {
  return {
    managed: true,
    accountId: "acct-1",
    slot: "active",
    canSpend: true,
    balance: { available: 500, held: 0, planRemaining: 500, topupRemaining: 0, nextExpiry: null },
    account: { id: "acct-1", status: "active", trialScanUsed: false },
    ...over,
  };
}

function fakeAdmin() {
  const deletes: Array<{ table: string; column?: string; value?: unknown }> = [];
  const rpcs: Array<{ name: string; args: unknown }> = [];
  const admin = {
    rpc(name: string, args: unknown) {
      rpcs.push({ name, args });
      return Promise.resolve({ data: true, error: null });
    },
    from(table: string) {
      if (table === "customer_brands") {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { is_active: true }, error: null }),
            }),
          }),
        };
      }
      return {
        delete() {
          const entry: { table: string; column?: string; value?: unknown } = { table };
          deletes.push(entry);
          return {
            eq(column: string, value: unknown) {
              entry.column = column;
              entry.value = value;
              return Promise.resolve({ error: null });
            },
          };
        },
      };
    },
  } as any;
  return { admin, deletes, rpcs };
}

function evalDeps(over: Record<string, unknown> = {}) {
  const events: string[] = [];
  const reserveCalls: any[] = [];
  const deps: any = {
    isFeatureEnabled: async () => true,
    dispatchControl: async () => ({ paused: false, brand_allowlist: null }),
    quote: async () => makeQuote(),
    dispatchBudget: () => ({ dayCap: null }),
    randomUUID: () => JOB_ID,
    reserveSpend: async (args: any) => {
      events.push("reserve");
      reserveCalls.push(args);
      return { holdId: "hold-1", existing: false };
    },
    getBillingState: async () => ({ managed: false }),
    ...over,
  };
  return { deps, events, reserveCalls };
}

function startDeps(over: Record<string, unknown> = {}) {
  const events: string[] = [];
  const releaseCalls: any[] = [];
  const rpcCalls: any[] = [];
  const blockCalls: any[] = [];
  const startCalls: any[] = [];
  const wakes: string[] = [];
  const deps: any = {
    now: () => NOW,
    env: { FEATURE_BILLING: "on", EXAMPLE_ONLY: "not-a-secret" },
    getBillingState: async () => ({ managed: false }),
    startScanCharge: async (_admin: any, i: any) => {
      events.push("startScanCharge");
      startCalls.push(i);
      return { managed: true, included: true, credits: 0, charge: null };
    },
    releaseSpend: async (holdId: string, reason: string) => {
      events.push(`release:${reason}`);
      releaseCalls.push({ holdId, reason });
      return true;
    },
    startWindowRpc: async (_admin: any, args: any) => {
      events.push("startWindow");
      rpcCalls.push(args);
      return { started: true };
    },
    blockWindowRpc: async (_admin: any, args: any) => {
      events.push(`block:${args.reason}`);
      blockCalls.push(args);
      return { blocked: true, reason: args.reason };
    },
    wakeScanWorker: (jobId: string) => {
      events.push("wake");
      wakes.push(jobId);
      return { fired: true, reason: null };
    },
    ...over,
  };
  return { deps, events, releaseCalls, rpcCalls, blockCalls, startCalls, wakes };
}

test("scheduled scan billing off makes no credit calls in evaluate or start", async () => {
  const { admin } = fakeAdmin();
  const ev = evalDeps();
  const evaluation = await evaluateScheduledScan(admin, makeRow(), makePlan(), ev.deps);
  assert.ok("start" in evaluation);
  assert.equal(evaluation.start.billingState?.managed, false);
  assert.equal(ev.reserveCalls.length, 1);

  const st = startDeps();
  const started = await startScheduledScan(admin, makeRow(), makePlan(), evaluation.start, st.deps);
  assert.deepEqual(started, { started: true });
  assert.equal(st.startCalls.length, 0);
  assert.deepEqual(st.events.filter((e) => e === "startScanCharge"), []);
  assert.equal(st.wakes[0], JOB_ID);
});

test("managed scheduled scan skips with the quote's credit block code before reserving spend", async () => {
  const { admin } = fakeAdmin();
  for (const code of ["subscription_required", "brand_slot_required", "insufficient_credits"]) {
    const ev = evalDeps({
      getBillingState: async () => managedState(),
      quote: async () =>
        makeQuote({
          credits: {
            required: 60,
            included: false,
            blocked: { code, message: `blocked ${code}` },
          },
        }),
    });
    const res = await evaluateScheduledScan(admin, makeRow(), makePlan(), ev.deps);
    assert.deepEqual(res, { skip: code }, code);
    assert.equal(ev.reserveCalls.length, 0, `${code}: no USD hold`);
  }
});

test("managed scheduled scan blocks when the account cannot spend and nothing is included", async () => {
  const { admin } = fakeAdmin();
  const cases = [
    { state: managedState({ canSpend: false, slot: "active" }), expected: "subscription_required" },
    { state: managedState({ canSpend: false, slot: "over_limit" }), expected: "brand_slot_required" },
  ];
  for (const { state, expected } of cases) {
    const ev = evalDeps({
      getBillingState: async () => state,
      quote: async () =>
        makeQuote({ credits: { required: 60, included: false, blocked: null } }),
    });
    const res = await evaluateScheduledScan(admin, makeRow(), makePlan(), ev.deps);
    assert.deepEqual(res, { skip: expected });
    assert.equal(ev.reserveCalls.length, 0);
  }
});

test("managed trial scheduled scan with an included scan proceeds and startScanCharge claims it", async () => {
  const { admin } = fakeAdmin();
  const ev = evalDeps({
    getBillingState: async () => managedState({ canSpend: false, slot: "active" }),
    quote: async () =>
      makeQuote({
        credits: { required: 0, included: true, includedReason: "trial_scan", blocked: null },
      }),
  });
  const evaluation = await evaluateScheduledScan(admin, makeRow(), makePlan(), ev.deps);
  assert.ok("start" in evaluation);
  assert.equal(ev.reserveCalls.length, 1);

  const st = startDeps();
  const res = await startScheduledScan(admin, makeRow(), makePlan(), evaluation.start, st.deps);
  assert.deepEqual(res, { started: true });
  assert.equal(st.startCalls.length, 1);
  assert.equal(st.startCalls[0].brandKey, "offcult.in");
  assert.equal(st.startCalls[0].scanJobId, JOB_ID);
  assert.equal(st.startCalls[0].questions, 30);
  assert.deepEqual(st.startCalls[0].engineAnswers, { chatgpt: 30, perplexity: 30 });
  assert.equal(st.startCalls[0].now, NOW);
  assert.equal(st.startCalls[0].state.accountId, "acct-1");
  assert.deepEqual(st.releaseCalls, []);
  assert.equal(st.wakes[0], JOB_ID);
});

test("managed extra scheduled scan holds credits attached to the scan_job and leaves them for the sweeper", async () => {
  const { admin } = fakeAdmin();
  const chargeEvents: string[] = [];
  const charge = {
    holdId: "credit-hold-1",
    credits: 42,
    async complete() {
      chargeEvents.push("complete");
    },
    async refund(reason: string) {
      chargeEvents.push(`refund:${reason}`);
    },
    async attach(subject: { kind: string; id: string }) {
      chargeEvents.push(`attach:${subject.kind}:${subject.id}`);
    },
  };
  const captured: any[] = [];
  const st = startDeps({
    getBillingState: async () => managedState(),
    startScanCharge: async (_admin: any, i: any) => {
      captured.push(i);
      return { managed: true, included: true, credits: 42, charge };
    },
  });
  const ctx: ScanStartContext = {
    jobId: JOB_ID,
    holdId: "hold-1",
    quote: makeQuote(),
    billingState: managedState(),
  };
  const res = await startScheduledScan(admin, makeRow(), makePlan(), ctx, st.deps);
  assert.deepEqual(res, { started: true });
  assert.equal(captured.length, 1);
  assert.equal(captured[0].scanJobId, JOB_ID);
  assert.deepEqual(chargeEvents, []);
  assert.deepEqual(st.releaseCalls, []);
});

test("scheduled scan credit refusal releases the spend hold, blocks the window with insufficient_credits and starts nothing", async () => {
  const { admin } = fakeAdmin();
  const st = startDeps({
    startScanCharge: async () => {
      throw new AppError(402, "insufficient_credits", "You need 42 credits for this. You have 10.", {
        recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
        details: { required: 42, available: 10 },
      });
    },
  });
  const ctx: ScanStartContext = {
    jobId: JOB_ID,
    holdId: "hold-1",
    quote: makeQuote(),
    billingState: managedState(),
  };
  const plan = makePlan();
  const res = await startScheduledScan(admin, makeRow(), plan, ctx, st.deps);
  assert.deepEqual(res, { started: false, reason: "insufficient_credits" });
  assert.deepEqual(st.releaseCalls, [{ holdId: "hold-1", reason: "credits_refused" }]);
  assert.equal(st.blockCalls.length, 1);
  assert.equal(st.blockCalls[0].reason, "insufficient_credits");
  assert.equal(st.blockCalls[0].brand, "offcult.in");
  assert.equal(st.rpcCalls.length, 0, "no scan_jobs row is created on a credit refusal");
  assert.equal(st.wakes.length, 0);
});

test("scheduled scan start failure after a credit charge refunds the charge, unclaims the included scan and releases the hold", async () => {
  const { admin, rpcs } = fakeAdmin();
  const refunds: string[] = [];
  const charge = {
    holdId: "credit-hold-1",
    credits: 42,
    async complete() {},
    async refund(reason: string) {
      refunds.push(reason);
    },
    async attach() {},
  };
  const st = startDeps({
    startScanCharge: async () => {
      return { managed: true, included: true, credits: 42, charge };
    },
    startWindowRpc: async () => {
      throw new Error("window rpc failed");
    },
  });
  const ctx: ScanStartContext = {
    jobId: JOB_ID,
    holdId: "hold-1",
    quote: makeQuote(),
    billingState: managedState(),
  };
  await assert.rejects(
    () => startScheduledScan(admin, makeRow(), makePlan(), ctx, st.deps),
    /window rpc failed/,
  );
  assert.deepEqual(refunds, ["schedule_start_failed"]);
  assert.deepEqual(rpcs, [{ name: "billing_unclaim_included_scan", args: { p_scan_job: JOB_ID } }]);
  assert.deepEqual(st.releaseCalls, [{ holdId: "hold-1", reason: "schedule_start_failed" }]);
});
