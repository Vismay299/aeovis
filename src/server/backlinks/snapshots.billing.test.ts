import test from "node:test";
import assert from "node:assert/strict";
import { getJobDefinition } from "../jobs/registry.ts";
import { AppError } from "../../shared/http/appError.ts";
import {
  SNAPSHOTS_TICK_KIND,
  registerBacklinkSnapshotJobs,
  resetBacklinkSnapshotJobsDeps,
} from "./jobs.ts";
import type { DueSnapshotTarget } from "./snapshots.ts";

const NOW = new Date("2026-11-15T12:00:00.000Z");

function due(key: string): DueSnapshotTarget {
  return {
    key,
    observedNextRunAt: "2026-11-14T12:00:00.000Z",
    interval: "weekly",
    brandKey: `brand-${key}`,
    target: `${key}.example`,
    scope: "subdomains",
    approvedMaxUsd: 0.5,
    workspaceActive: true,
  };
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

type Options = {
  items?: DueSnapshotTarget[];
  quoteUsd?: number;
  billingState?: any;
  beginCharge?: (admin: any, i: any) => Promise<any>;
  summary?: (item: DueSnapshotTarget) => Promise<any>;
};

async function runTick(options: Options = {}) {
  const items = options.items ?? [due("one")];
  const blocked: Array<{ key: string; reason: string; next: string }> = [];
  const summaryCalls: string[] = [];
  const recordCalls: string[] = [];
  const beginCalls: any[] = [];
  let stateCalls = 0;
  const admin = {} as any;
  registerBacklinkSnapshotJobs({
    admin,
    now: () => NOW,
    listDue: async () => items,
    scheduleDeps: {
      env: { FEATURE_BILLING: "on", EXAMPLE_ONLY: "not-a-secret" },
      isFeatureEnabled: async () => true,
      isBrandActive: async () => true,
      quote: async () =>
        ({
          blocked: false,
          totalUsd: options.quoteUsd ?? 0.1,
          units: [],
        }) as any,
      getBillingState: async () => {
        stateCalls += 1;
        return options.billingState ?? { managed: false };
      },
      beginCharge: async (a: any, i: any) => {
        beginCalls.push(i);
        if (options.beginCharge) return options.beginCharge(a, i);
        return null;
      },
    },
    advanceTarget: async () => true,
    blockTarget: async (_admin, item, plan, reason) => {
      blocked.push({ key: item.key, reason, next: plan.next });
    },
    createBacklinksClient: (() => ({
      summary: async (_ctx: any, input: any) => {
        const key = String(input.target).replace(".example", "");
        summaryCalls.push(key);
        if (options.summary) return options.summary(items.find((i) => i.key === key)!);
        return { target: input.target, backlinks: 12, referring_domains: 3 };
      },
    })) as any,
    record: async (_admin, input) => {
      recordCalls.push(input.brandKey);
    },
    logger: { log: () => {}, error: () => {}, warn: () => {} },
  });
  const definition = getJobDefinition(SNAPSHOTS_TICK_KIND);
  assert.ok(definition);
  const ctx = {
    jobId: "job-snapshot-billing",
    brandKey: "system",
    payload: {},
    trigger: "system",
    step: {
      do: async (_name: string, _opts: any, fn: () => Promise<unknown>) => fn(),
      sleep: async () => {},
    },
    progress: async () => {},
  };
  try {
    const result = await definition.handler(ctx as any);
    return { result, blocked, summaryCalls, recordCalls, beginCalls, stateCalls };
  } finally {
    resetBacklinkSnapshotJobsDeps();
  }
}

test("backlink snapshot tick: billing off makes no credit calls", async () => {
  const out = await runTick();
  assert.equal(out.beginCalls.length, 0);
  assert.deepEqual(out.summaryCalls, ["one"]);
  assert.deepEqual(out.recordCalls, ["brand-one"]);
  assert.equal((out.result as any).result.started, 1);
});

test("backlink snapshot tick: managed target holds rate-card credits and completes on success", async () => {
  const events: string[] = [];
  const out = await runTick({
    billingState: managedState(),
    quoteUsd: 0.1,
    beginCharge: async (_a, i) => {
      assert.equal(i.credits, 40);
      return {
        holdId: "credit-hold-1",
        credits: i.credits,
        async complete() {
          events.push("complete");
        },
        async refund(reason: string) {
          events.push(`refund:${reason}`);
        },
        async attach() {
          events.push("attach");
        },
      };
    },
  });
  assert.equal(out.beginCalls.length, 1);
  assert.equal(out.beginCalls[0].brandKey, "brand-one");
  assert.equal(out.beginCalls[0].accountId, "acct-1");
  assert.equal(out.beginCalls[0].action, "backlinks.snapshots.track");
  assert.equal(out.beginCalls[0].credits, 40);
  assert.equal(out.beginCalls[0].idempotencyKey, "backlinks.snapshot:one:2026-11-14T12:00:00.000Z");
  assert.equal(out.beginCalls[0].subject, null);
  assert.deepEqual(events, ["complete"]);
  assert.deepEqual(out.recordCalls, ["brand-one"]);
  assert.equal((out.result as any).result.started, 1);
});

test("backlink snapshot tick: credits have a floor of 5 credits", async () => {
  const out = await runTick({
    billingState: managedState(),
    quoteUsd: 0.001,
    beginCharge: async (_a, i) => {
      assert.equal(i.credits, 5);
      return null;
    },
  });
  assert.equal(out.beginCalls.length, 1);
  assert.equal(out.beginCalls[0].credits, 5);
  assert.equal((out.result as any).result.started, 1);
});

test("backlink snapshot tick: a credit refusal blocks the target with the reason code and makes no provider call", async () => {
  const out = await runTick({
    billingState: managedState(),
    beginCharge: async () => {
      throw new AppError(402, "insufficient_credits", "You need 40 credits for this. You have 5.", {
        recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
        details: { required: 40, available: 5 },
      });
    },
  });
  assert.equal(out.summaryCalls.length, 0);
  assert.equal(out.recordCalls.length, 0);
  assert.equal(out.blocked.length, 1);
  assert.equal(out.blocked[0].reason, "insufficient_credits");
  const result = (out.result as any).result;
  assert.equal(result.started, 0);
  assert.deepEqual(result.skipped, { insufficient_credits: 1 });
});

test("backlink snapshot tick: a failed capture refunds the credit hold and blocks start_failed", async () => {
  const events: string[] = [];
  const out = await runTick({
    billingState: managedState(),
    summary: async () => {
      throw new Error("provider down");
    },
    beginCharge: async (_a, i) => ({
      holdId: "credit-hold-1",
      credits: i.credits,
      async complete() {
        events.push("complete");
      },
      async refund(reason: string) {
        events.push(`refund:${reason}`);
      },
      async attach() {},
    }),
  });
  assert.deepEqual(events, ["refund:snapshot_failed"]);
  assert.equal(out.blocked.length, 1);
  assert.equal(out.blocked[0].reason, "start_failed");
  assert.equal(out.recordCalls.length, 0);
});

test("backlink snapshot tick: a stopped billing state blocks with a credit reason without holding", async () => {
  const halted = await runTick({
    billingState: {
      ...managedState(),
      canSpend: false,
      account: { id: "acct-1", status: "halted" },
    },
  });
  assert.equal(halted.beginCalls.length, 0);
  assert.equal(halted.summaryCalls.length, 0);
  assert.deepEqual(halted.blocked, [
    { key: "one", reason: "subscription_required", next: "2026-11-21T12:00:00.000Z" },
  ]);
  assert.equal((halted.result as any).result.started, 0);
  assert.deepEqual((halted.result as any).result.skipped, { subscription_required: 1 });

  const overLimit = await runTick({
    billingState: {
      ...managedState(),
      canSpend: false,
      slot: "over_limit",
      account: { id: "acct-1", status: "active" },
    },
  });
  assert.equal(overLimit.beginCalls.length, 0);
  assert.equal(overLimit.summaryCalls.length, 0);
  assert.deepEqual(overLimit.blocked, [
    { key: "one", reason: "brand_slot_required", next: "2026-11-21T12:00:00.000Z" },
  ]);
  assert.deepEqual((overLimit.result as any).result.skipped, { brand_slot_required: 1 });
});
