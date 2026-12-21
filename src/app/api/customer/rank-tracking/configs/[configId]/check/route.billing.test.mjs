import test from "node:test";
import assert from "node:assert/strict";
import { POST } from "./route.ts";
import { AppError } from "../../../../../../../shared/http/appError.ts";
import { createMemoryRankTrackingRepository } from "../../../../../../../shared/rank-tracking/memoryRepository.ts";

const BRAND = "brand-a";
const USER = { id: "user-1", email: "test@example.com" };

function request(body) {
  return new Request("http://localhost/api/customer/rank-tracking/configs/check", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function ws(admin = {}) {
  return {
    user: USER,
    brandKey: BRAND,
    brand: { brandKey: BRAND },
    role: "member",
    admin,
  };
}

async function seededRepo() {
  const repo = createMemoryRankTrackingRepository();
  const cfg = await repo.insertConfig({
    brand_key: BRAND,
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
  });
  await repo.addKeywords(BRAND, cfg.id, [{ keyword: "kw1" }]);
  return { repo, cfg };
}

test("rank check route passes charge:false and forwards the approved quote to beginRankCheckRun", async () => {
  const { repo, cfg } = await seededRepo();
  const approveCalls = [];
  const beginCalls = [];
  const quote = { totalUsd: 0.01, units: [{ key: "checks", label: "checks", count: 1 }] };
  const res = await POST(
    request({ maxUsd: 5 }),
    { params: Promise.resolve({ configId: cfg.id }) },
    {
      requireWorkspace: async () => ws(),
      isFeatureEnabled: async () => true,
      repo,
      quote: async () => ({ totalUsd: 0.01 }),
      requireApprovedPrice: async (...args) => {
        approveCalls.push(args);
        return { quote, approvedMaxUsd: args[3], source: "dialog", credits: null, charge: null };
      },
      beginRankCheckRun: async (_ws, input) => {
        beginCalls.push(input);
        return { ok: true, runId: "run-1", jobId: "job-1" };
      },
    },
  );
  assert.equal(res.status, 202);
  assert.equal(approveCalls.length, 1);
  assert.deepEqual(approveCalls[0][4], { charge: false });
  assert.equal(beginCalls.length, 1);
  assert.equal(beginCalls[0].quote, quote);
  assert.equal(beginCalls[0].trigger, "manual");
});

test("rank check route returns a credit refusal as 402", async () => {
  const { repo, cfg } = await seededRepo();
  const res = await POST(
    request({ maxUsd: 5 }),
    { params: Promise.resolve({ configId: cfg.id }) },
    {
      requireWorkspace: async () => ws(),
      isFeatureEnabled: async () => true,
      repo,
      quote: async () => ({ totalUsd: 0.01 }),
      requireApprovedPrice: async () => {
        throw new AppError(402, "insufficient_credits", "You need 2 credits for this. You have 0.", {
          recovery: "Buy more credits or raise your monthly credits in Settings → Billing.",
          details: { required: 2, available: 0 },
        });
      },
      beginRankCheckRun: async () => ({ ok: true, runId: "r", jobId: "j" }),
    },
  );
  assert.equal(res.status, 402);
  const body = await res.json();
  assert.equal(body.code, "insufficient_credits");
  assert.deepEqual(body.details, { required: 2, available: 0 });
});
