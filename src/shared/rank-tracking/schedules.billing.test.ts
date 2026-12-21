import test from "node:test";
import assert from "node:assert/strict";
import {
  evaluateRankSchedule,
  startRankSchedule,
  listRankScheduleItems,
  runRankScheduleTick,
} from "./schedules.ts";
import { createMemoryRankTrackingRepository } from "./memoryRepository.ts";
import { AppError } from "../http/appError.ts";
import { planWindows } from "../schedule.ts";

const TICK_AT = new Date("2026-11-14T00:05:00.000Z");

async function dueConfig(
  repo: ReturnType<typeof createMemoryRankTrackingRepository>,
  brand: string,
  keywords: string[] = ["kw1"],
) {
  const cfg = await repo.insertConfig({
    brand_key: brand,
    domain: `${brand}.example`,
    location_code: 2840,
    language_code: "en",
    location_name: null,
    devices: "mobile",
    serp_depth: 10,
    schedule_interval: "weekly",
    is_active: true,
    next_check_at: new Date(TICK_AT.getTime() - 60_000).toISOString(),
    last_checked_at: null,
    last_skip_reason: null,
    last_skip_at: null,
    approved_max_usd: 10,
    approval_id: null,
    created_by: null,
  } as any);
  if (keywords.length) {
    await repo.addKeywords(brand, cfg.id, keywords.map((keyword) => ({ keyword })) as any);
  }
  return cfg;
}

function baseDeps(repo: ReturnType<typeof createMemoryRankTrackingRepository>, over: Record<string, any> = {}) {
  return {
    repo,
    isFeatureEnabled: async () => true,
    isBrandActive: async () => true,
    quote: async () => ({ totalUsd: 0.05, blocked: null }) as any,
    now: () => new Date(TICK_AT.getTime()),
    logger: { error: () => {}, warn: () => {} },
    ...over,
  } as any;
}

test("evaluateRankSchedule skips with the quote's credit block code", async () => {
  const repo = createMemoryRankTrackingRepository();
  await dueConfig(repo, "brand-a");
  const [item] = await listRankScheduleItems(repo, TICK_AT.toISOString(), 500);
  for (const code of ["subscription_required", "brand_slot_required", "insufficient_credits"]) {
    const deps = baseDeps(repo, {
      quote: async () =>
        ({
          totalUsd: 0.05,
          blocked: null,
          credits: { required: 10, included: false, blocked: { code, message: `blocked ${code}` } },
        }) as any,
    });
    const res = await evaluateRankSchedule(item, { run: null, missed: [], next: "" } as never, deps);
    assert.deepEqual(res, { skip: code }, code);
  }
});

test("evaluateRankSchedule blocks managed accounts that cannot spend with slot/subscription codes", async () => {
  const repo = createMemoryRankTrackingRepository();
  await dueConfig(repo, "brand-b");
  const [item] = await listRankScheduleItems(repo, TICK_AT.toISOString(), 500);
  for (const [slot, code] of [
    ["active", "subscription_required"],
    ["over_limit", "brand_slot_required"],
  ] as const) {
    const deps = baseDeps(repo, {
      admin: {},
      quote: async () =>
        ({ totalUsd: 0.05, blocked: null, credits: { required: 10, included: false, blocked: null } }) as any,
      getBillingState: async () => ({
        managed: true,
        accountId: "acct-1",
        slot,
        canSpend: false,
        account: { id: "acct-1", status: "active" },
        balance: { available: 100, held: 0, planRemaining: 100, topupRemaining: 0, nextExpiry: null },
      }),
    });
    const res = await evaluateRankSchedule(item, { run: null, missed: [], next: "" } as never, deps);
    assert.deepEqual(res, { skip: code }, slot);
  }
});

test("runRankScheduleTick blocks a config with insufficient_credits and advances it", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await dueConfig(repo, "brand-c");
  const deps = baseDeps(repo, {
    quote: async () =>
      ({
        totalUsd: 0.05,
        blocked: null,
        credits: { required: 10, included: false, blocked: { code: "insufficient_credits", message: "not enough" } },
      }) as any,
  });
  const ctx: any = {
    jobId: "tick-1",
    payload: { at: TICK_AT.toISOString() },
    step: { do: async (_name: string, _opts: any, fn: () => Promise<any>) => fn(), sleep: async () => {} },
  };
  const out = await runRankScheduleTick(TICK_AT, ctx, deps);
  assert.equal(out.started, 0);
  assert.deepEqual(out.skipped, { insufficient_credits: 1 });
  const after = await repo.getConfig("brand-c", cfg.id);
  assert.equal(after?.last_skip_reason, "insufficient_credits");
  assert.notEqual(after?.next_check_at, cfg.next_check_at);
});

test("startRankSchedule passes the evaluated quote to beginRankCheckRun", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await dueConfig(repo, "brand-d");
  const quote = { totalUsd: 0.05, blocked: null, units: [{ key: "checks", label: "checks", count: 1 }] };
  const begun: any[] = [];
  const deps = baseDeps(repo, {
    quote: async () => quote,
    beginRankCheckRun: async (...args: any[]) => {
      begun.push(args);
      return { ok: true, runId: "run-1", jobId: "job-1" };
    },
  });
  const [item] = await listRankScheduleItems(repo, TICK_AT.toISOString(), 500);
  const planWindowsResult = planWindows(item.observedNextRunAt, "weekly", TICK_AT.getTime());
  const plan = {
    run: planWindowsResult.run!,
    missed: planWindowsResult.missed,
    next: planWindowsResult.next,
  };
  const evaluation = await evaluateRankSchedule(item, plan, deps);
  assert.ok("start" in evaluation);
  const started = await startRankSchedule(item, plan, evaluation.start, deps);
  assert.deepEqual(started, { started: true });
  assert.equal(begun.length, 1);
  assert.equal(begun[0][1].trigger, "scheduled");
  assert.equal(begun[0][1].quote, quote);
  const after = await repo.getConfig("brand-d", cfg.id);
  assert.equal(after?.next_check_at, plan.next);
});

test("startRankSchedule records the billing refusal reason and advances the schedule", async () => {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await dueConfig(repo, "brand-e");
  const deps = baseDeps(repo, {
    beginRankCheckRun: async () => {
      throw new AppError(402, "insufficient_credits", "You need 4 credits for this. You have 0.");
    },
  });
  const [item] = await listRankScheduleItems(repo, TICK_AT.toISOString(), 500);
  const planWindowsResult = planWindows(item.observedNextRunAt, "weekly", TICK_AT.getTime());
  const plan = {
    run: planWindowsResult.run!,
    missed: planWindowsResult.missed,
    next: planWindowsResult.next,
  };
  const started = await startRankSchedule(
    item,
    plan,
    { approvedMaxUsd: 10, quote: { totalUsd: 0.05 } as any },
    deps,
  );
  assert.deepEqual(started, { started: false, reason: "insufficient_credits" });
  const after = await repo.getConfig("brand-e", cfg.id);
  assert.equal(after?.next_check_at, plan.next);
  assert.equal(after?.last_skip_reason, "insufficient_credits");
});
