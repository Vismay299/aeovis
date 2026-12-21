import test from "node:test";
import assert from "node:assert/strict";
import { AppError } from "../../../shared/http/appError.ts";
import { createStartContentDraftTool } from "./content.ts";
import type { ToolHandlerContext } from "../types.ts";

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

function fakeCharge(events: string[], attachError?: Error) {
  return {
    holdId: "credit-hold-1",
    credits: 60,
    async complete() {
      events.push("complete");
    },
    async refund(reason: string) {
      events.push(`refund:${reason}`);
    },
    async attach(subject: { kind: string; id: string }) {
      if (attachError) throw attachError;
      events.push(`attach:${subject.kind}:${subject.id}`);
    },
  };
}

function harness(over: Record<string, any> = {}) {
  const events: string[] = [];
  const approveCalls: any[][] = [];
  const beginCalls: any[] = [];
  const createdJobs: any[] = [];
  const started: string[] = [];
  const kept: Array<() => Promise<unknown> | void> = [];
  const chargeEvents: string[] = [];
  const charge = fakeCharge(chargeEvents, over.attachError);
  const tool = createStartContentDraftTool({
    requireApprovedPrice: (async (...args: any[]) => {
      approveCalls.push(args);
      return {
        quote: { totalUsd: 0.15, units: [] },
        approvedMaxUsd: args[3],
        source: "dialog",
        credits: null,
        charge: null,
      };
    }) as any,
    hasActiveContentJobForBrand: async () => false,
    createContentJob: (async (job: any) => {
      createdJobs.push(job);
      if (over.createError) throw over.createError;
      return { id: "job-42", status: "pending" };
    }) as any,
    startContentJob: (async (jobId: string) => {
      if (over.startError) throw over.startError;
      started.push(jobId);
    }) as any,
    keepAlive: ((work: () => Promise<unknown> | void) => {
      kept.push(work);
    }) as any,
    getBillingState: async () => over.billingState ?? { managed: false },
    beginCharge: async (_admin: any, i: any) => {
      beginCalls.push(i);
      if (over.beginChargeError) throw over.beginChargeError;
      return { ...charge, credits: i.credits } as any;
    },
    ...(over.deps ?? {}),
  });
  const context = {
    admin: {},
    brand: {
      brandKey: "brand-a",
      role: "owner",
      display_name: "Acme",
      website: "https://acme.test",
      website_host: "acme.test",
      aliases: [],
      is_active: true,
    },
    userId: "user-a",
    user: { id: "user-a", email: "owner@acme.test" },
    role: "owner",
    requestId: "test",
    source: "test",
  } as unknown as ToolHandlerContext;
  return { tool, context, events, approveCalls, beginCalls, createdJobs, started, kept, chargeEvents };
}

test("start_content_draft: billing off makes no credit calls", async () => {
  const h = harness();
  const out = await h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 });
  assert.deepEqual(out, { jobId: "job-42", status: "pending" });
  assert.equal(h.beginCalls.length, 0);
  assert.equal(h.approveCalls.length, 1);
  assert.deepEqual(h.approveCalls[0][4], { charge: false });
  assert.equal(h.chargeEvents.length, 0);
  await h.kept[0]();
  assert.deepEqual(h.started, ["job-42"]);
});

test("start_content_draft: managed draft holds 60 credits and attaches them to the content_job", async () => {
  const h = harness({ billingState: managedState() });
  const out = await h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 });
  assert.deepEqual(out, { jobId: "job-42", status: "pending" });
  assert.equal(h.beginCalls.length, 1);
  assert.equal(h.beginCalls[0].brandKey, "brand-a");
  assert.equal(h.beginCalls[0].accountId, "acct-1");
  assert.equal(h.beginCalls[0].action, "content.draft.run");
  assert.equal(h.beginCalls[0].credits, 60);
  assert.equal(h.beginCalls[0].subject, null);
  assert.match(h.beginCalls[0].idempotencyKey, /^content\.draft:/);
  assert.deepEqual(h.chargeEvents, ["attach:content_job:job-42"]);
  await h.kept[0]();
  assert.deepEqual(h.started, ["job-42"]);
});

test("start_content_draft: job create failure refunds the credit charge", async () => {
  const h = harness({ billingState: managedState(), createError: new Error("db down") });
  await assert.rejects(
    () => h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 }),
    /db down/,
  );
  assert.deepEqual(h.chargeEvents, ["refund:content_create_failed"]);
  assert.equal(h.kept.length, 0);
});

test("start_content_draft: background start failure refunds the credit charge", async () => {
  const h = harness({ billingState: managedState(), startError: new Error("worker down") });
  await h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 });
  assert.deepEqual(h.chargeEvents, ["attach:content_job:job-42"]);
  await assert.rejects(() => Promise.resolve(h.kept[0]()), /worker down/);
  assert.deepEqual(h.chargeEvents, ["attach:content_job:job-42", "refund:content_start_failed"]);
});

test("start_content_draft: credit attach failure refunds and throws instead of starting the job free", async () => {
  const h = harness({
    billingState: managedState(),
    attachError: new Error("attach down"),
  });
  await assert.rejects(
    () => h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 }),
    (err: unknown) =>
      err instanceof AppError && err.status === 500 && err.code === "content_attach_failed",
  );
  assert.deepEqual(h.chargeEvents, ["refund:content_attach_failed"]);
  assert.equal(h.kept.length, 0, "the background start is never scheduled");
  assert.deepEqual(h.started, []);
});

test("start_content_draft: credit refusal stops before creating a content job", async () => {
  const h = harness({
    billingState: managedState(),
    beginChargeError: new AppError(402, "insufficient_credits", "You need 60 credits for this. You have 0.", {
      recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
      details: { required: 60, available: 0 },
    }),
  });
  await assert.rejects(
    () => h.tool.handler(h.context, { topic: "running shoes", maxUsd: 0.5 }),
    (err: any) => err instanceof AppError && err.status === 402 && err.code === "insufficient_credits",
  );
  assert.equal(h.createdJobs.length, 0);
  assert.equal(h.kept.length, 0);
});
