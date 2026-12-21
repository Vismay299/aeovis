import test from "node:test";
import assert from "node:assert/strict";
import { beginRankCheckRun } from "./runGuards.ts";
import { createMemoryRankTrackingRepository } from "./memoryRepository.ts";
import { AppError } from "../http/appError.ts";

function managedState(over: Record<string, unknown> = {}) {
  return {
    managed: true,
    accountId: "acct-1",
    slot: "active",
    canSpend: true,
    balance: { available: 500, held: 0, planRemaining: 500, topupRemaining: 0, nextExpiry: null },
    account: { id: "acct-1", status: "active" },
    ...over,
  };
}

function rankQuote(checks: number) {
  return {
    action: "rank_tracking.check.run",
    currency: "USD",
    totalUsd: 0.05,
    expectedUsd: 0.05,
    units: [{ key: "checks", label: "checks", count: checks }],
    lines: [],
    monthly: null,
    warnings: [],
    blocked: null,
    priceVersion: "v1",
    quotedAt: "2026-11-14T00:00:00.000Z",
    inputsHash: "d".repeat(64),
  } as any;
}

async function config(repo: ReturnType<typeof createMemoryRankTrackingRepository>) {
  const cfg = await repo.insertConfig({
    brand_key: "brand-a",
    domain: "example.com",
    location_code: 2840,
    language_code: "en",
    location_name: null,
    devices: "mobile",
    serp_depth: 10,
    schedule_interval: "weekly",
    is_active: true,
    next_check_at: null,
    created_by: null,
  } as any);
  await repo.addKeywords("brand-a", cfg.id, [{ keyword: "kw1" }, { keyword: "kw2" }] as any);
  return cfg;
}

function fakeCharge(events: string[], credits: number) {
  return {
    holdId: "credit-hold-1",
    credits,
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

test("beginRankCheckRun: billing off makes no credit charge", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  let beginCalls = 0;
  const res = await beginRankCheckRun(
    { brandKey: "brand-a", userId: "u1" },
    { configId: cfg.id, trigger: "manual", approvedMaxUsd: 5, quote: rankQuote(2) },
    {
      repo,
      enqueueJob: async () => ({ jobId: "job-1", deduped: false }) as any,
      getBillingState: async () => ({ managed: false }) as any,
      beginCharge: async () => {
        beginCalls += 1;
        return null;
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(beginCalls, 0);
});

test("beginRankCheckRun: managed manual check charges live credits and attaches rank_check_run", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  const beginCalls: any[] = [];
  const events: string[] = [];
  const charge = fakeCharge(events, 4);
  const res = await beginRankCheckRun(
    { brandKey: "brand-a", userId: "u1" },
    { configId: cfg.id, trigger: "manual", keywordIds: [], approvedMaxUsd: 5, quote: rankQuote(2) },
    {
      repo,
      enqueueJob: async () => ({ jobId: "job-1", deduped: false }) as any,
      getBillingState: async () => managedState() as any,
      beginCharge: async (_admin: any, i: any) => {
        beginCalls.push(i);
        return charge as any;
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(beginCalls.length, 1);
  assert.equal(beginCalls[0].brandKey, "brand-a");
  assert.equal(beginCalls[0].accountId, "acct-1");
  assert.equal(beginCalls[0].action, "rank_tracking.check.run");
  assert.equal(beginCalls[0].credits, 4, "2 checks x 2 credits for live");
  if (res.ok) {
    assert.equal(beginCalls[0].subject.kind, "rank_check_run");
    assert.equal(beginCalls[0].subject.id, res.runId);
    assert.equal(beginCalls[0].idempotencyKey, `rank_check:${res.runId}`);
    const saved = await repo.getRun("brand-a", res.runId);
    assert.equal(saved?.status, "pending");
    assert.equal(saved?.method, "live");
  }
  assert.deepEqual(events, []);
});

test("beginRankCheckRun: managed scheduled check charges queued credits (1 per check)", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  const beginCalls: any[] = [];
  const res = await beginRankCheckRun(
    { brandKey: "brand-a", userId: null },
    { configId: cfg.id, trigger: "scheduled", approvedMaxUsd: 5, quote: rankQuote(3) },
    {
      repo,
      enqueueJob: async () => ({ jobId: "job-2", deduped: false }) as any,
      getBillingState: async () => managedState() as any,
      beginCharge: async (_admin: any, i: any) => {
        beginCalls.push(i);
        return fakeCharge([], i.credits) as any;
      },
    },
  );
  assert.equal(res.ok, true);
  assert.equal(beginCalls.length, 1);
  assert.equal(beginCalls[0].credits, 3, "3 checks x 1 credit for queued");
  assert.equal(beginCalls[0].action, "rank_tracking.check.run");
});

test("beginRankCheckRun: cannot-spend managed accounts refuse with the slot/subscription code before any run or charge", async () => {
  for (const { state, code } of [
    { state: managedState({ canSpend: false, slot: "active" }), code: "subscription_required" },
    { state: managedState({ canSpend: false, slot: "over_limit" }), code: "brand_slot_required" },
  ]) {
    const repo = createMemoryRankTrackingRepository();
    const cfg = await config(repo);
    let beginCalls = 0;
    await assert.rejects(
      () =>
        beginRankCheckRun(
          { brandKey: "brand-a", userId: "u1" },
          { configId: cfg.id, trigger: "manual", approvedMaxUsd: 5, quote: rankQuote(2) },
          {
            repo,
            enqueueJob: async () => ({ jobId: "job-1", deduped: false }) as any,
            getBillingState: async () => state as any,
            beginCharge: async () => {
              beginCalls += 1;
              return null;
            },
          },
        ),
      (err: any) => err instanceof AppError && err.status === 402 && err.code === code,
      code,
    );
    assert.equal(beginCalls, 0);
    assert.equal(repo.runs.size, 0);
  }
});

test("beginRankCheckRun: credit refusal throws 402 and creates no run row", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  await assert.rejects(
    () =>
      beginRankCheckRun(
        { brandKey: "brand-a", userId: "u1" },
        { configId: cfg.id, trigger: "manual", approvedMaxUsd: 5, quote: rankQuote(2) },
        {
          repo,
          enqueueJob: async () => ({ jobId: "job-1", deduped: false }) as any,
          getBillingState: async () => managedState() as any,
          beginCharge: async () => {
            throw new AppError(402, "insufficient_credits", "You need 4 credits for this. You have 0.", {
              recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
              details: { required: 4, available: 0 },
            });
          },
        },
      ),
    (err: any) => err instanceof AppError && err.status === 402 && err.code === "insufficient_credits",
  );
  assert.equal(repo.runs.size, 0);
});

test("beginRankCheckRun: enqueue failure refunds the credit charge and fails the run", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  const events: string[] = [];
  await assert.rejects(
    () =>
      beginRankCheckRun(
        { brandKey: "brand-a", userId: "u1" },
        { configId: cfg.id, trigger: "manual", approvedMaxUsd: 5, quote: rankQuote(2) },
        {
          repo,
          enqueueJob: async () => {
            throw new Error("queue down");
          },
          getBillingState: async () => managedState() as any,
          beginCharge: async (_admin: any, i: any) => fakeCharge(events, i.credits) as any,
        },
      ),
    /queue down/,
  );
  assert.deepEqual(events, ["refund:job_start_failed"]);
  const runs = [...repo.runs.values()];
  assert.equal(runs.length, 1);
  assert.equal(runs[0].status, "failed");
});

test("beginRankCheckRun: active-run collision refunds the attempt's charge and returns already_running", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await config(repo);
  await repo.tryCreateRun({
    brand_key: "brand-a",
    config_id: cfg.id,
    id: crypto.randomUUID(),
    trigger: "manual",
    method: "live",
    approved_max_usd: 5,
    keyword_ids: [],
    created_by: "u1",
  } as any);
  const events: string[] = [];
  const res = await beginRankCheckRun(
    { brandKey: "brand-a", userId: "u1" },
    { configId: cfg.id, trigger: "manual", approvedMaxUsd: 5, quote: rankQuote(2) },
    {
      repo,
      enqueueJob: async () => ({ jobId: "job-1", deduped: false }) as any,
      getBillingState: async () => managedState() as any,
      beginCharge: async (_admin: any, i: any) => fakeCharge(events, i.credits) as any,
    },
  );
  assert.equal(res.ok, false);
  if (!res.ok) assert.equal(res.reason, "already_running");
  assert.deepEqual(events, ["refund:rank_check_already_running"]);
  assert.equal([...repo.runs.values()].filter((r) => r.status === "pending").length, 1);
});
