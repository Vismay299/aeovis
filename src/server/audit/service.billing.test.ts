import test from "node:test";
import assert from "node:assert/strict";
import { startSiteAudit } from "./service.ts";
import { AppError } from "../../shared/http/errors.ts";

const AUDIT_ID = "6f1d2c3b-0a4e-4b8f-9c1d-2e3f4a5b6c7d";
const NOW = new Date("2026-11-01T00:00:00.000Z");

function quote(over: Record<string, unknown> = {}) {
  return {
    action: "site_audit.run",
    currency: "USD",
    totalUsd: 0.35,
    expectedUsd: null,
    units: [
      { key: "pages", label: "Pages", count: 50 },
      { key: "lighthouse_checks", label: "Lighthouse checks", count: 20 },
    ],
    lines: [
      { label: "Crawl up to 50 pages", quantity: 50, unitUsd: 0, totalUsd: 0 },
      {
        label: "Lighthouse checks (up to 10 pages, mobile and desktop)",
        quantity: 20,
        unitUsd: 0.005,
        totalUsd: 0.1,
      },
    ],
    monthly: null,
    warnings: [],
    blocked: null,
    priceVersion: "v1",
    quotedAt: NOW.toISOString(),
    inputsHash: "c".repeat(64),
    ...over,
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

function fakeAdmin(opts: { rpcResult?: any; rpcError?: any; updateError?: any } = {}) {
  const calls: string[] = [];
  const deletes: string[] = [];
  const admin = {
    rpc: async (name: string, args: any) => {
      calls.push(`rpc:${name}`);
      if (opts.rpcError) return { data: null, error: opts.rpcError };
      return {
        data: opts.rpcResult ?? { created: true, used: args.p_max_pages, cap: args.p_monthly_cap },
        error: null,
      };
    },
    from(table: string) {
      return {
        update(patch: any) {
          calls.push(`update:${table}:${Object.keys(patch).join(",")}`);
          return {
            eq: () => ({
              eq: async () => ({ error: opts.updateError ?? null }),
            }),
          };
        },
        delete() {
          return {
            eq: () => ({
              eq: async () => {
                calls.push(`delete:${table}`);
                deletes.push(table);
                return { error: null };
              },
            }),
          };
        },
      };
    },
  } as any;
  return { admin, calls, deletes };
}

function harness(over: Record<string, any> = {}) {
  const fake = fakeAdmin(over.adminOpts ?? {});
  const events: string[] = [];
  const approveCalls: any[][] = [];
  const beginCalls: any[] = [];
  const refunds: string[] = [];
  const released: any[] = [];
  const enqueued: any[] = [];
  const getStateCalls: number[] = [];
  const quoteResult = over.quote ?? quote();
  const charge = {
    holdId: "credit-hold-1",
    credits: 40,
    async complete() {
      events.push("complete");
    },
    async refund(reason: string) {
      events.push(`refund:${reason}`);
      refunds.push(reason);
    },
    async attach() {},
  };
  const env = {
    SITE_AUDIT_MAX_PAGES: "10000",
    SITE_AUDIT_MONTHLY_PAGES: "50000",
    ...(over.render ? { FIRECRAWL_API_KEY: "example-not-a-secret" } : {}),
    ...(over.env ?? {}),
  };
  const ws: any = {
    user: { id: "user-1", email: "owner@example.test" },
    brandKey: "brand-1",
    role: "owner",
    brand: { brandKey: "brand-1", website: "https://acme.test/", website_host: "acme.test" },
    admin: fake.admin,
  };
  const deps: any = {
    env,
    now: () => NOW,
    uuid: () => AUDIT_ID,
    isFeatureEnabled: async () => true,
    assertPublicUrl: async () => {},
    requireApprovedPrice: async (...args: any[]) => {
      events.push("approve");
      approveCalls.push(args);
      return {
        quote: quoteResult,
        approvedMaxUsd: args[3] ?? quoteResult.totalUsd,
        source: "dialog",
        credits: null,
        charge: null,
      };
    },
    reserveSpend: async (args: any) => {
      events.push("reserve");
      return { holdId: "render-hold-1", existing: false };
    },
    releaseSpend: async (holdId: string, reason: string) => {
      events.push(`release:${reason}`);
      released.push({ holdId, reason });
      return true;
    },
    enqueueJob: async (kind: string, payload: any, opts: any) => {
      events.push("enqueue");
      enqueued.push({ kind, payload, opts });
      if (over.enqueueError) throw over.enqueueError;
      return { jobId: "job-1", deduped: false };
    },
    recordApproval: async () => "approval-1",
    captureAuditEvent: async () => {},
    getBillingState: async (...args: any[]) => {
      getStateCalls.push(1);
      events.push("billingState");
      return over.billingState ?? { managed: false };
    },
    beginCharge: async (_admin: any, i: any) => {
      events.push("beginCharge");
      beginCalls.push(i);
      if (over.beginChargeError) throw over.beginChargeError;
      return { ...charge, credits: i.credits };
    },
    ...(over.deps ?? {}),
  };
  const input: any = {
    maxPages: 50,
    lighthouse: true,
    renderJavaScript: Boolean(over.render),
    maxUsd: 0.5,
    ...(over.input ?? {}),
  };
  return {
    ws,
    input,
    deps,
    events,
    approveCalls,
    beginCalls,
    refunds,
    released,
    enqueued,
    getStateCalls,
    deletes: fake.deletes,
    calls: fake.calls,
  };
}

test("startSiteAudit: billing off makes no credit calls and enqueues the audit", async () => {
  const h = harness();
  const res = await startSiteAudit(h.ws, h.input, h.deps);
  assert.equal(res.auditId, AUDIT_ID);
  assert.equal(res.jobId, "job-1");
  assert.equal(h.beginCalls.length, 0);
  assert.equal(h.approveCalls.length, 1);
  assert.deepEqual(h.approveCalls[0][4], { charge: false });
  assert.equal(h.enqueued.length, 1);
});

test("startSiteAudit: managed manual audit holds rate-card credits attached to site_audit", async () => {
  const h = harness({ billingState: managedState() });
  const res = await startSiteAudit(h.ws, h.input, h.deps);
  assert.equal(res.status, "queued");
  assert.equal(h.beginCalls.length, 1);
  assert.equal(h.beginCalls[0].brandKey, "brand-1");
  assert.equal(h.beginCalls[0].accountId, "acct-1");
  assert.equal(h.beginCalls[0].action, "site_audit.run");
  assert.equal(h.beginCalls[0].credits, 40);
  assert.equal(h.beginCalls[0].idempotencyKey, `site_audit:${AUDIT_ID}:run`);
  assert.deepEqual(h.beginCalls[0].subject, { kind: "site_audit", id: AUDIT_ID });
  assert.deepEqual(h.refunds, []);
  assert.equal(h.enqueued.length, 1);
});

test("startSiteAudit: rendered pages add 2 credits per page from the rate card", async () => {
  const h = harness({
    billingState: managedState(),
    render: true,
    quote: quote({
      totalUsd: 0.4,
      units: [
        { key: "pages", label: "Pages", count: 50 },
        { key: "lighthouse_checks", label: "Lighthouse checks", count: 20 },
        { key: "rendered_pages", label: "Rendered pages", count: 10 },
      ],
      lines: [
        { label: "Crawl up to 50 pages", quantity: 50, unitUsd: 0, totalUsd: 0 },
        {
          label: "Lighthouse checks (up to 10 pages, mobile and desktop)",
          quantity: 20,
          unitUsd: 0.005,
          totalUsd: 0.1,
        },
        { label: "Pages loaded by a browser service", quantity: 10, unitUsd: 0.005, totalUsd: 0.05 },
      ],
    }),
  });
  await startSiteAudit(h.ws, h.input, h.deps);
  assert.equal(h.beginCalls.length, 1);
  assert.equal(h.beginCalls[0].credits, 60);
});

test("startSiteAudit: baseline onboarding audits are free even for managed workspaces", async () => {
  const h = harness({
    billingState: managedState(),
    input: { trigger: "baseline", maxPages: 50, lighthouse: false, renderJavaScript: false, maxUsd: 0.5 },
  });
  const res = await startSiteAudit(h.ws, h.input, h.deps);
  assert.equal(res.status, "queued");
  assert.equal(h.getStateCalls.length, 0);
  assert.equal(h.beginCalls.length, 0);
});

test("startSiteAudit: enqueue failure refunds the credit charge and rolls back the audit row", async () => {
  const h = harness({
    billingState: managedState(),
    enqueueError: new Error("queue down"),
  });
  await assert.rejects(() => startSiteAudit(h.ws, h.input, h.deps), /queue down/);
  assert.deepEqual(h.refunds, ["audit_start_failed"]);
  assert.ok(h.deletes.includes("site_audits"));
});

test("startSiteAudit: audit create refusal refunds the credit charge and creates nothing", async () => {
  const h = harness({
    billingState: managedState(),
    adminOpts: { rpcResult: { created: false, reason: "host_busy" } },
  });
  await assert.rejects(
    () => startSiteAudit(h.ws, h.input, h.deps),
    (err: any) => err instanceof AppError && err.status === 409 && err.code === "host_busy",
  );
  assert.deepEqual(h.refunds, ["audit_start_failed"]);
  assert.equal(h.enqueued.length, 0);
});

test("startSiteAudit: credit refusal from beginCharge stops before creating the audit row", async () => {
  const h = harness({
    billingState: managedState(),
    beginChargeError: new AppError(402, "insufficient_credits", "You need 40 credits for this. You have 5.", {
      recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
      details: { required: 40, available: 5 },
    }),
  });
  await assert.rejects(
    () => startSiteAudit(h.ws, h.input, h.deps),
    (err: any) => err instanceof AppError && err.status === 402 && err.code === "insufficient_credits",
  );
  assert.equal(h.calls.includes("rpc:site_audit_create"), false);
  assert.equal(h.enqueued.length, 0);
});
