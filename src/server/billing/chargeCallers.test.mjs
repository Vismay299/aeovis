import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AppError } from "../../shared/http/appError.ts";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * F30-AC-06 custom charge mode: the action's own service creates and settles
 * the credit hold (`startCustomerScan`, explore, site audit, rank checks,
 * content drafts). Those callers belong to worker W6; they are allowed to call
 * requireApprovedPrice without touching the returned `charge`.
 */
const CUSTOM_MODE_ALLOWLIST = [
  "src/app/api/customer/scan/route.js", // ai_visibility.scan.run — custom mode
  "src/server/explore/service.ts", // ai_visibility.explore.run — custom mode
  "src/server/audit/service.ts", // site_audit.run — custom mode
  "src/shared/rank-tracking/", // rank_tracking.check.run — custom mode
  "src/server/tools/own/", // content.draft.run, ai_visibility.scan.run — custom mode
];

const DEFINITION_FILE = "src/shared/pricing/pricedActions.ts";

function isTestFile(file) {
  return /\.test\.[cm]?[jt]sx?$/.test(file);
}

function isAllowlisted(file) {
  return CUSTOM_MODE_ALLOWLIST.some((entry) =>
    entry.endsWith("/") ? file.startsWith(entry) : file === entry,
  );
}

/**
 * Every non-test file that references requireApprovedPrice, whether it calls
 * the imported function directly or through the injected
 * `deps?.requireApprovedPrice ?? requireApprovedPrice` pattern used by routes.
 */
function callerFiles() {
  const out = execFileSync("git", ["grep", "-l", "requireApprovedPrice", "--", "src"], {
    cwd: REPO,
    encoding: "utf8",
  });
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .filter((file) => !isTestFile(file))
    .filter((file) => file !== DEFINITION_FILE);
}

function handlesCharge(source) {
  return /\.charge\b/.test(source) || /\bcharge\s*:\s*false\b/.test(source);
}

test("GUARD — every requireApprovedPrice caller handles the returned credit charge (F30-AC-14)", () => {
  const files = callerFiles();
  assert.ok(files.length >= 20, `caller scan found only ${files.length} files — the guard is not running`);
  const unhandled = [];
  for (const file of files) {
    if (isAllowlisted(file)) continue;
    const source = readFileSync(path.join(REPO, file), "utf8");
    if (!handlesCharge(source)) unhandled.push(file);
  }
  assert.deepEqual(
    unhandled,
    [],
    `These requireApprovedPrice callers ignore the credit charge: either complete/refund/attach ` +
      `\`charge\` from the result, or pass \`{ charge: false }\` when the action charges elsewhere:\n  ` +
      unhandled.join("\n  "),
  );
});

test("GUARD TEETH — the caller check accepts .charge and charge: false and rejects neither", () => {
  assert.equal(handlesCharge("const approved = await approveFn(...); await approved.charge?.complete();"), true);
  assert.equal(handlesCharge("await approveFn(key, ctx, input, maxUsd, { charge: false });"), true);
  assert.equal(handlesCharge("await approveFn(key, ctx, input, maxUsd);"), false);
});

function fakeCharge() {
  const calls = { complete: 0, refunds: [], attaches: [] };
  return {
    calls,
    charge: {
      holdId: "hold-1",
      credits: 10,
      async complete() {
        calls.complete += 1;
      },
      async refund(reason) {
        calls.refunds.push(reason);
      },
      async attach(subject) {
        calls.attaches.push(subject);
      },
    },
  };
}

function fakeWorkspace() {
  return {
    brandKey: "brand-a",
    brand: { brandKey: "brand-a", website_host: "brand-a.example" },
    user: { id: "user-1", email: "user@example.test" },
    role: "owner",
    admin: {},
  };
}

test("sync caller completes the credit charge on success", async () => {
  const { POST } = await import(new URL("../../app/api/customer/questions/generate/route.ts", import.meta.url).href);
  const requestId = "11111111-1111-4111-8111-111111111111";
  const { calls, charge } = fakeCharge();
  let seenIdempotencyKey = null;
  const res = await POST(
    new Request("https://perceev.test/api/customer/questions/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ brand_key: "brand-a", requestId, topic: "Tees", maxUsd: 0.1 }),
    }),
    {},
    {
      requireWorkspace: async () => fakeWorkspace(),
      isFeatureEnabled: async () => true,
      requireApprovedPrice: async (key, _ctx, _input, _maxUsd, opts) => {
        assert.equal(key, "questions.generate.run");
        seenIdempotencyKey = opts?.idempotencyKey ?? null;
        return { quote: { totalUsd: 0.05 }, approvedMaxUsd: 0.1, source: "dialog", credits: null, charge };
      },
      generateQuestions: async () => ({ topic: "Tees", questions: ["Q1", "Q2"] }),
    },
  );
  assert.equal(res.status, 200);
  assert.equal(seenIdempotencyKey, `questions.generate:${requestId}`);
  assert.equal(calls.complete, 1);
  assert.deepEqual(calls.refunds, []);
});

test("sync caller refunds the credit charge when the paid work throws", async () => {
  const { POST } = await import(new URL("../../app/api/customer/questions/generate/route.ts", import.meta.url).href);
  const requestId = "22222222-2222-4222-8222-222222222222";
  const { calls, charge } = fakeCharge();
  const res = await POST(
    new Request("https://perceev.test/api/customer/questions/generate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ brand_key: "brand-a", requestId, topic: "Tees", maxUsd: 0.1 }),
    }),
    {},
    {
      requireWorkspace: async () => fakeWorkspace(),
      isFeatureEnabled: async () => true,
      requireApprovedPrice: async () => ({
        quote: { totalUsd: 0.05 },
        approvedMaxUsd: 0.1,
        source: "dialog",
        credits: null,
        charge,
      }),
      generateQuestions: async () => {
        throw new AppError(503, "questions_unavailable", "Question generation is unavailable.");
      },
    },
  );
  assert.equal(res.status, 503);
  assert.equal((await res.json()).code, "questions_unavailable");
  assert.equal(calls.complete, 0);
  assert.deepEqual(calls.refunds, ["questions_generate_failed"]);

  // A refund failure is logged by code and never masks the original error.
  const logs = [];
  const originalError = console.error;
  console.error = (...args) => logs.push(args);
  try {
    const failingRefund = {
      holdId: "hold-2",
      credits: 10,
      async complete() {},
      async refund() {
        throw Object.assign(new Error("secret database details"), { code: "hold_already_closed" });
      },
      async attach() {},
    };
    const second = await POST(
      new Request("https://perceev.test/api/customer/questions/generate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ brand_key: "brand-a", requestId, topic: "Tees", maxUsd: 0.1 }),
      }),
      {},
      {
        requireWorkspace: async () => fakeWorkspace(),
        isFeatureEnabled: async () => true,
        requireApprovedPrice: async () => ({
          quote: { totalUsd: 0.05 },
          approvedMaxUsd: 0.1,
          source: "dialog",
          credits: null,
          charge: failingRefund,
        }),
        generateQuestions: async () => {
          throw new AppError(503, "questions_unavailable", "Question generation is unavailable.");
        },
      },
    );
    assert.equal(second.status, 503);
    assert.equal((await second.json()).code, "questions_unavailable");
  } finally {
    console.error = originalError;
  }
  assert.equal(logs.length, 1);
  assert.equal(JSON.stringify(logs[0]).includes("secret database details"), false);
  assert.equal(JSON.stringify(logs[0]).includes("hold_already_closed"), true);
});

test("job caller attaches the credit charge to the enqueued job, and refunds when enqueue fails", async () => {
  const { POST } = await import(new URL("../../app/api/customer/keywords/cluster/route.ts", import.meta.url).href);
  const savedKeywordIds = Array.from({ length: 10 }, (_, index) =>
    `${String(index + 1).padStart(8, "0")}-3333-4333-8333-${String(index + 1).padStart(12, "0")}`,
  );
  const makeRequest = () =>
    new Request("https://perceev.test/api/customer/keywords/cluster", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ brand_key: "brand-a", savedKeywordIds, maxUsd: 1 }),
    });
  const { calls, charge } = fakeCharge();
  const res = await POST(makeRequest(), {}, {
    requireWorkspace: async () => fakeWorkspace(),
    isFeatureEnabled: async () => true,
    requireApprovedPrice: async () => ({
      quote: { totalUsd: 0.2 },
      approvedMaxUsd: 1,
      source: "dialog",
      credits: null,
      charge,
    }),
    enqueueJob: async (kind) => {
      assert.equal(kind, "keywords.cluster");
      return { jobId: "job-1", deduped: false };
    },
    recordApproval: async () => "approval-1",
  });
  assert.equal(res.status, 202);
  assert.equal((await res.json()).jobId, "job-1");
  assert.deepEqual(calls.attaches, [{ kind: "job", id: "job-1" }]);
  assert.equal(calls.complete, 0);
  assert.deepEqual(calls.refunds, []);

  const failed = fakeCharge();
  const conflict = await POST(makeRequest(), {}, {
    requireWorkspace: async () => fakeWorkspace(),
    isFeatureEnabled: async () => true,
    requireApprovedPrice: async () => ({
      quote: { totalUsd: 0.2 },
      approvedMaxUsd: 1,
      source: "dialog",
      credits: null,
      charge: failed.charge,
    }),
    enqueueJob: async () => {
      throw new AppError(409, "job_already_running", "A clustering job is already running.");
    },
    recordApproval: async () => "approval-2",
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, "job_already_running");
  assert.deepEqual(failed.calls.refunds, ["enqueue_failed"]);
  assert.deepEqual(failed.calls.attaches, []);
  assert.equal(failed.calls.complete, 0);
});
