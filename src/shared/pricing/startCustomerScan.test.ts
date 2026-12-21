import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../http/errors.ts";
import { DuplicateScanError } from "../../server/duplicateScan.js";
import { startCustomerScan } from "./startCustomerScan.ts";

const BRAND = "brand-a";
const JOB_ID = "0c2a4b1e-8d1f-4f35-9b5e-2e0c6f1a7d90";

const PANEL = { id: "panel-1", artifact_key: "default", state: "approved", payload: { prompts: [1, 2, 3], context: { country: "IN" } } };

function scanQuote(over: Record<string, unknown> = {}) {
  return {
    action: "ai_visibility.scan.run",
    currency: "USD",
    totalUsd: 24,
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
    priceVersion: "2026-10-21.1",
    quotedAt: "2026-10-22T10:00:00.000Z",
    inputsHash: "a".repeat(64),
    engineAnswers: { chatgpt: 30, perplexity: 30 },
    ...over,
  };
}

function managedState() {
  return {
    managed: true,
    accountId: "acct-1",
    slot: "active",
    canSpend: true,
    balance: { available: 500, held: 0, planRemaining: 500, topupRemaining: 0, nextExpiry: null },
    account: { id: "acct-1", status: "active", trialScanUsed: false },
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

function fakeCharge(credits: number, calls: string[]) {
  return {
    holdId: "credit-hold-1",
    credits,
    async complete() {
      calls.push("complete");
    },
    async refund(reason: string) {
      calls.push(`refund:${reason}`);
    },
    async attach(subject: { kind: string; id: string }) {
      calls.push(`attach:${subject.kind}:${subject.id}`);
    },
  };
}

function harness(overrides: {
  billingState?: any;
  startScanCharge?: (admin: any, i: any) => Promise<any>;
  createScanJob?: (args: any) => Promise<any>;
  recordApproval?: (admin: any, args: any) => Promise<any>;
} = {}) {
  const { admin, deletes, rpcs } = fakeAdmin();
  const events: string[] = [];
  const reserveCalls: any[] = [];
  const releaseCalls: any[] = [];
  const startCalls: any[] = [];
  const approvalCalls: any[] = [];
  const kept: Array<() => Promise<unknown> | void> = [];
  const chargeCalls: string[] = [];
  const deps: any = {
    repairWorkflowStore: () => ({
      list: async () => [PANEL],
    }),
    randomUUID: () => JOB_ID,
    reserveSpend: async (args: any) => {
      events.push("reserve");
      reserveCalls.push(args);
      return { holdId: "hold-1", existing: false };
    },
    releaseSpend: async (holdId: string, reason: string) => {
      events.push(`release:${reason}`);
      releaseCalls.push({ holdId, reason });
      return true;
    },
    createScanJob: async (args: any) => {
      events.push("create");
      if (overrides.createScanJob) return overrides.createScanJob(args);
      return { jobId: args.jobId };
    },
    recordApproval: async (a: any, args: any) => {
      events.push("approval");
      approvalCalls.push(args);
      if (overrides.recordApproval) return overrides.recordApproval(a, args);
      return "approval-1";
    },
    keepAlive: (work: any) => {
      events.push("keepAlive");
      kept.push(work);
    },
    runScanChunk: async () => {
      events.push("run");
    },
    getBillingState: async () => overrides.billingState ?? { managed: false },
    startScanCharge: async (a: any, i: any) => {
      events.push("startScanCharge");
      startCalls.push(i);
      if (overrides.startScanCharge) return overrides.startScanCharge(a, i);
      return { managed: true, included: true, credits: 0, charge: null };
    },
  };
  const args: any = {
    admin,
    brandKey: BRAND,
    userId: "user-1",
    quote: scanQuote(),
    approvedMaxUsd: 25,
    source: "dialog",
    brandDisplayName: "Brand A",
    url: "https://brand-a.test",
    env: { FEATURE_BILLING: "on" },
    now: new Date("2026-10-22T10:00:00.000Z"),
  };
  return {
    admin,
    deletes,
    rpcs,
    events,
    reserveCalls,
    releaseCalls,
    startCalls,
    approvalCalls,
    kept,
    chargeCalls,
    args,
    deps,
  };
}

test("startCustomerScan: billing off makes no credit calls and keeps today's flow", async () => {
  const h = harness({ billingState: { managed: false } });
  const res = await startCustomerScan(h.args, h.deps);
  assert.equal(res.jobId, JOB_ID);
  assert.equal(res.approvedMaxUsd, 25);
  assert.equal(res.quotedUsd, 24);
  assert.deepEqual(h.events, ["reserve", "create", "approval", "keepAlive"]);
  assert.equal(h.kept.length, 1);
  assert.equal(h.startCalls.length, 0);
  assert.equal(h.releaseCalls.length, 0);
  assert.equal(h.deletes.length, 0);
});

test("startCustomerScan: included scan claims the allowance without holding credits", async () => {
  const h = harness({
    billingState: managedState(),
    startScanCharge: async () => ({
      managed: true,
      included: true,
      credits: 0,
      charge: null,
    }),
  });
  const res = await startCustomerScan(h.args, h.deps);
  assert.equal(res.jobId, JOB_ID);
  assert.equal(h.startCalls.length, 1);
  assert.equal(h.startCalls[0].brandKey, BRAND);
  assert.equal(h.startCalls[0].scanJobId, JOB_ID);
  assert.deepEqual(h.startCalls[0].engineAnswers, { chatgpt: 30, perplexity: 30 });
  assert.equal(h.startCalls[0].questions, 30);
  assert.equal(h.startCalls[0].now, h.args.now);
  assert.deepEqual(h.startCalls[0].env, { FEATURE_BILLING: "on" });
  assert.equal(h.startCalls[0].state.accountId, "acct-1");
  assert.deepEqual(h.events, ["reserve", "startScanCharge", "create", "approval", "keepAlive"]);
  assert.equal(h.kept.length, 1);
  assert.equal(h.deletes.length, 0);
});

test("startCustomerScan: extra scan holds credits attached to the scan_job", async () => {
  const calls: string[] = [];
  const charge = fakeCharge(60, calls);
  const h = harness({
    billingState: managedState(),
    startScanCharge: async () => ({
      managed: true,
      included: true,
      credits: 60,
      charge,
    }),
  });
  const res = await startCustomerScan({ ...h.args, quote: scanQuote({ totalUsd: 30 }) }, h.deps);
  assert.equal(res.quotedUsd, 30);
  assert.equal(h.startCalls.length, 1);
  assert.equal(h.startCalls[0].scanJobId, JOB_ID);
  assert.equal(charge.holdId, "credit-hold-1");
  assert.equal(charge.credits, 60);
  assert.deepEqual(calls, [], "successful start leaves the charge for the settle sweeper");
  assert.equal(h.events.includes("create"), true);
});

test("startCustomerScan: a 402 credit refusal releases the spend hold with credits_refused and creates no job", async () => {
  const h = harness({
    billingState: managedState(),
    startScanCharge: async () => {
      throw new AppError(402, "insufficient_credits", "You need 60 credits for this. You have 10.", {
        recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
        details: { required: 60, available: 10 },
      });
    },
  });
  await assert.rejects(
    () => startCustomerScan(h.args, h.deps),
    (err: any) => err instanceof AppError && err.status === 402 && err.code === "insufficient_credits",
  );
  assert.deepEqual(h.events, ["reserve", "startScanCharge", "release:credits_refused"]);
  assert.deepEqual(h.releaseCalls, [{ holdId: "hold-1", reason: "credits_refused" }]);
  assert.equal(h.events.includes("create"), false);
  assert.equal(h.deletes.length, 0);
});

test("startCustomerScan: scan row creation failure refunds the charge, unclaims the included scan and releases the spend hold", async () => {
  const calls: string[] = [];
  const h = harness({
    billingState: managedState(),
    startScanCharge: async () => ({
      managed: true,
      included: true,
      credits: 60,
      charge: fakeCharge(60, calls),
    }),
    createScanJob: async () => {
      throw new Error("db down");
    },
  });
  await assert.rejects(
    () => startCustomerScan(h.args, h.deps),
    (err: any) => err instanceof AppError && err.status === 500 && err.code === "internal_error",
  );
  assert.deepEqual(h.releaseCalls, [{ holdId: "hold-1", reason: "scan_create_failed" }]);
  assert.deepEqual(h.rpcs, [{ name: "billing_unclaim_included_scan", args: { p_scan_job: JOB_ID } }]);
  assert.equal(h.deletes.length, 0);
  assert.deepEqual(calls, ["refund:scan_create_failed"]);
  assert.equal(h.events.includes("approval"), false);
  assert.equal(h.events.includes("keepAlive"), false);
});

test("startCustomerScan: DuplicateScanError refunds the charge with scan_already_running and unclaims", async () => {
  const events: string[] = [];
  const h = harness({
    billingState: managedState(),
    startScanCharge: async () => ({
      managed: true,
      included: true,
      credits: 60,
      charge: {
        holdId: "credit-hold-1",
        credits: 60,
        async complete() {
          events.push("complete");
        },
        async refund(reason: string) {
          events.push(`refund:${reason}`);
        },
        async attach() {},
      },
    }),
    createScanJob: async () => {
      throw new DuplicateScanError("already running");
    },
  });
  await assert.rejects(
    () => startCustomerScan(h.args, h.deps),
    (err: any) => err instanceof AppError && err.code === "scan_already_running",
  );
  assert.deepEqual(h.releaseCalls, [{ holdId: "hold-1", reason: "scan_already_running" }]);
  assert.deepEqual(h.rpcs, [{ name: "billing_unclaim_included_scan", args: { p_scan_job: JOB_ID } }]);
  assert.equal(h.deletes.length, 0);
  assert.deepEqual(events, ["refund:scan_already_running"]);
});
