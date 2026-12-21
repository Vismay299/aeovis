import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("../../../../server/customerRoutes.test.hooks.mjs", import.meta.url);

const { POST } = await import("./route.js");
const { AppError } = await import("../../../../shared/http/errors.ts");

const NOW = new Date("2026-10-22T10:00:00.000Z");
const BRAND_KEY = "acme";
const ENV = { FEATURE_BILLING: "off", EXAMPLE_ONLY: "not-a-secret" };

function makeRequest(body = { brand_key: BRAND_KEY, maxUsd: 5 }) {
  return new Request("https://app.test/api/customer/scan", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify(body),
  });
}

function baseDeps(overrides = {}) {
  const approvals = [];
  const starts = [];
  const deps = {
    requireWorkspace: async () => ({
      brandKey: BRAND_KEY,
      admin: {},
      user: { id: "user-1", email: "owner@example.test" },
      brand: { brandKey: BRAND_KEY, display_name: "Acme", website: "https://acme.test" },
      role: "owner",
    }),
    requireApprovedPrice: async (...args) => {
      approvals.push(args);
      return {
        quote: { totalUsd: 1.25 },
        approvedMaxUsd: args[3],
        source: "dialog",
        credits: null,
        charge: null,
      };
    },
    startCustomerScan: async (args) => {
      starts.push(args);
      return { jobId: "job-1", approvedMaxUsd: args.approvedMaxUsd, quotedUsd: args.quote.totalUsd };
    },
    env: ENV,
    now: () => NOW,
    ...overrides,
  };
  return { deps, approvals, starts };
}

test("POST /api/customer/scan passes charge:false to requireApprovedPrice and env/now to startCustomerScan", async () => {
  const { deps, approvals, starts } = baseDeps();
  const res = await POST(makeRequest(), undefined, deps);
  assert.equal(res.status, 201);
  assert.equal(approvals.length, 1);
  assert.equal(approvals[0][0], "ai_visibility.scan.run");
  assert.deepEqual(approvals[0][4], { charge: false });
  assert.equal(starts.length, 1);
  assert.equal(starts[0].env, ENV);
  assert.equal(starts[0].now, NOW);
});

test("POST /api/customer/scan returns a credit refusal from requireApprovedPrice as 402 with recovery and details", async () => {
  const { deps, starts } = baseDeps({
    requireApprovedPrice: async () => {
      throw new AppError(402, "insufficient_credits", "You need 60 credits for this. You have 10.", {
        recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
        details: { required: 60, available: 10 },
      });
    },
  });
  const res = await POST(makeRequest(), undefined, deps);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.code, "insufficient_credits");
  assert.equal(body.recovery, "Buy more credits or raise your monthly credits in Settings → Billing.");
  assert.deepEqual(body.details, { required: 60, available: 10 });
  assert.equal(starts.length, 0);
});

test("POST /api/customer/scan passes a 402 from startCustomerScan through unchanged", async () => {
  const { deps } = baseDeps({
    startCustomerScan: async () => {
      throw new AppError(402, "subscription_required", "Your plan is not active.", {
        recovery: "Choose a plan in Settings → Billing to keep running this.",
      });
    },
  });
  const res = await POST(makeRequest(), undefined, deps);
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.code, "subscription_required");
  assert.equal(body.error, "Your plan is not active.");
  assert.equal(body.recovery, "Choose a plan in Settings → Billing to keep running this.");
});
