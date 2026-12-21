import test from "node:test";
import assert from "node:assert/strict";
import { startExploreRun } from "./service.ts";
import { createMemoryExploreStore } from "./memoryStore.ts";
import { hashPrompt } from "./shape.ts";
import { AppError } from "../../shared/http/errors.ts";

const BRAND = "brand-1";
const USER = "user-1";
const NOW = new Date("2026-10-22T10:30:00.000Z");

const BODY = {
  prompt: "best running shoes",
  models: ["chatgpt"],
  webSearch: true,
  country: null,
  highlightBrand: "BrandX",
  fresh: false,
  maxUsd: 0.1,
};

function quote() {
  return {
    action: "ai_visibility.explore.run",
    currency: "USD",
    totalUsd: 0.09,
    expectedUsd: null,
    units: [
      { key: "models", label: "models", count: 1 },
      { key: "reused", label: "reused", count: 0 },
    ],
    lines: [],
    monthly: null,
    warnings: [],
    blocked: null,
    priceVersion: "v1",
    quotedAt: NOW.toISOString(),
    inputsHash: "b".repeat(64),
  } as any;
}

function managedState() {
  return {
    managed: true,
    accountId: "acct-1",
    slot: "active",
    canSpend: true,
    balance: { available: 500, held: 0, planRemaining: 500, topupRemaining: 0, nextExpiry: null },
    account: { id: "acct-1", status: "active" },
  };
}

function fakeCharge(events: string[]) {
  return {
    holdId: "credit-hold-1",
    credits: 40,
    async complete() {
      events.push("complete");
    },
    async refund(reason: string) {
      events.push(`refund:${reason}`);
    },
    async attach(subject: { kind: string; id: string }) {
      events.push(`attach:${subject.kind}:${subject.id}`);
    },
  };
}

function harness(over: Record<string, any> = {}) {
  const store = over.store ?? createMemoryExploreStore();
  const events: string[] = [];
  const approveCalls: any[][] = [];
  const reserveCalls: any[] = [];
  const releaseCalls: any[] = [];
  const beginCalls: any[] = [];
  const getStateCalls: any[] = [];
  const refundEvents: string[] = [];
  const charge = fakeCharge(refundEvents);
  const deps: any = {
    store,
    now: () => NOW,
    isFeatureEnabled: async () => true,
    rateLimits: {
      findActiveRun: async () => null,
      listUserRunsInWindow: async () => [],
      countWorkspaceRunsSince: async () => 0,
    },
    resolveRoutes: async () => [
      {
        model: "chatgpt",
        route: "dataforseo",
        modelName: "gpt-5.6-luna",
        reserveUsd: 0.09,
        skipped: null,
      },
    ],
    quote: async () => quote(),
    requireApprovedPrice: async (...args: any[]) => {
      approveCalls.push(args);
      return {
        approvedMaxUsd: args[3],
        quote: quote(),
        source: "dialog",
        credits: null,
        charge: null,
      };
    },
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
    enqueueJob: async () => {
      events.push("enqueue");
      return { jobId: "job-1", deduped: false };
    },
    recordApproval: async () => "approval-1",
    captureServerEvent: async () => {},
    getBillingState: async (...args: any[]) => {
      events.push("billingState");
      getStateCalls.push(args);
      return { managed: false };
    },
    beginCharge: async (_admin: any, i: any) => {
      events.push("beginCharge");
      beginCalls.push(i);
      return charge;
    },
    ...over,
  };
  return {
    deps,
    store,
    events,
    approveCalls,
    reserveCalls,
    releaseCalls,
    beginCalls,
    getStateCalls,
    refundEvents,
    charge,
  };
}

test("explore: billing off makes no credit charge and queues the run", async () => {
  const h = harness();
  const res = await startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps);
  assert.equal(res.status, "queued");
  assert.equal(res.jobId, "job-1");
  assert.equal(h.beginCalls.length, 0);
  assert.equal(h.approveCalls.length, 1);
  assert.deepEqual(h.approveCalls[0][4], { charge: false });
  assert.equal((await h.store.getRun(BRAND, res.runId))?.status, "queued");
});

test("explore: managed run begins a 40-credit charge attached to explore_run", async () => {
  const h = harness({ getBillingState: async () => managedState() });
  const res = await startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps);
  assert.equal(res.status, "queued");
  assert.equal(h.beginCalls.length, 1);
  assert.equal(h.beginCalls[0].brandKey, BRAND);
  assert.equal(h.beginCalls[0].accountId, "acct-1");
  assert.equal(h.beginCalls[0].action, "ai_visibility.explore.run");
  assert.equal(h.beginCalls[0].credits, 40);
  assert.equal(h.beginCalls[0].idempotencyKey, `explore:${res.runId}`);
  assert.deepEqual(h.beginCalls[0].subject, { kind: "explore_run", id: res.runId });
  assert.equal((await h.store.getRun(BRAND, res.runId))?.status, "queued");
  assert.deepEqual(h.refundEvents, []);
  assert.deepEqual(h.releaseCalls, []);
});

test("explore: a fully reused run costs 0 and never checks or holds credits", async () => {
  const store = createMemoryExploreStore();
  const promptHash = hashPrompt(BODY.prompt);
  store.seedObservation({
    id: "obs-reused-1",
    job_id: null,
    purpose: "explore",
    engine: "chatgpt",
    query: BODY.prompt,
    context: {
      explore_run_id: "prior-run-id",
      prompt_hash: promptHash,
      route: "dataforseo",
      model_name: "gpt-5.6-luna",
      web_search: "true",
      country: "",
    },
    config_version: "v1",
    circuit_key: "c1",
    state: "answered",
    attempt_count: 1,
    next_attempt_at: NOW.toISOString(),
    deadline_at: NOW.toISOString(),
    lease_token: null,
    lease_until: null,
    reason: null,
    result: { model_name: "gpt-5.6-luna", items: [] },
    observed_at: new Date(NOW.getTime() - 86_400_000).toISOString(),
    total_cost: 0.05,
    unknown_cost_calls: 0,
    created_at: NOW.toISOString(),
    brand_key: BRAND,
  } as any);
  let billingCalls = 0;
  const h = harness({
    store,
    getBillingState: async () => {
      billingCalls += 1;
      return managedState();
    },
    beginCharge: async () => {
      billingCalls += 1;
      throw new Error("must not charge a reused run");
    },
  });
  const res = await startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps);
  assert.equal(res.status, "completed");
  assert.equal(res.jobId, null);
  assert.equal(billingCalls, 0);
  assert.equal(h.beginCalls.length, 0);
});

test("explore: enqueue failure refunds the credit charge and releases the spend hold", async () => {
  const h = harness({
    getBillingState: async () => managedState(),
    enqueueJob: async () => {
      throw new Error("queue down");
    },
  });
  await assert.rejects(
    () => startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps),
    /queue down/,
  );
  assert.deepEqual(h.refundEvents, ["refund:explore_start_failed"]);
  assert.deepEqual(h.releaseCalls, [{ holdId: "hold-1", reason: "explore_start_failed" }]);
  assert.equal(h.store.runs.size, 0);
});

test("explore: single-active conflict refunds the credit charge with explore_already_running", async () => {
  const h = harness({
    getBillingState: async () => managedState(),
    enqueueJob: async () => {
      const err: any = new Error("already running");
      err.code = "job_already_running";
      throw err;
    },
  });
  await assert.rejects(
    () => startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps),
    (err: any) => err instanceof AppError && err.status === 409 && err.code === "explore_already_running",
  );
  assert.deepEqual(h.refundEvents, ["refund:explore_already_running"]);
  assert.deepEqual(h.releaseCalls, [{ holdId: "hold-1", reason: "explore_already_running" }]);
  assert.equal(h.store.runs.size, 0);
});

test("explore: credit refusal from beginCharge stops before any spend reserve or run row", async () => {
  const h = harness({
    getBillingState: async () => managedState(),
    beginCharge: async () => {
      throw new AppError(402, "insufficient_credits", "You need 40 credits for this. You have 10.", {
        recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
        details: { required: 40, available: 10 },
      });
    },
  });
  await assert.rejects(
    () => startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps),
    (err: any) => err instanceof AppError && err.status === 402 && err.code === "insufficient_credits",
  );
  assert.equal(h.reserveCalls.length, 0);
  assert.equal(h.store.runs.size, 0);
});

test("explore: spend reserve failure after the credit hold refunds the charge", async () => {
  const h = harness({
    getBillingState: async () => managedState(),
    reserveSpend: async () => {
      throw new Error("spend store down");
    },
  });
  await assert.rejects(
    () => startExploreRun({} as any, { brandKey: BRAND, userId: USER, body: BODY }, h.deps),
    /spend store down/,
  );
  assert.deepEqual(h.refundEvents, ["refund:explore_start_failed"]);
  assert.equal(h.store.runs.size, 0);
});
