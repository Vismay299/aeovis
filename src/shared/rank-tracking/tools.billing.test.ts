import test from "node:test";
import assert from "node:assert/strict";
import { runRankCheckTool, type RankTrackingToolContext } from "./tools.ts";

const CONFIG_ID = "50000000-0000-4000-8000-000000000001";
const KEYWORD_ID = "60000000-0000-4000-8000-000000000001";

function context(deps: Record<string, unknown>) {
  const mockRepo = {
    getConfig: async () => ({ id: CONFIG_ID, is_active: true, location_code: 2840 }),
    listKeywords: async () => [{ id: KEYWORD_ID, keyword: "perceev" }],
  };
  return {
    admin: {} as any,
    brand: { brandKey: "acme" },
    deps: { repo: mockRepo as any, ...deps },
  } as RankTrackingToolContext;
}

test("run_rank_check passes charge:false to requireApprovedPrice and forwards the approved quote to beginRankCheckRun", async () => {
  const approveCalls: any[][] = [];
  const beginInputs: any[] = [];
  const approvedQuote = { totalUsd: 0.05, units: [{ key: "checks", label: "checks", count: 1 }] };
  const ctx = context({
    requireApprovedPrice: async (...args: any[]) => {
      approveCalls.push(args);
      return {
        approvedMaxUsd: args[3],
        quote: approvedQuote,
        source: "dialog",
        credits: null,
        charge: null,
      };
    },
    beginRankCheckRun: async (_ws: any, input: any) => {
      beginInputs.push(input);
      return { ok: true, runId: "run-1", jobId: "job-1" };
    },
  });
  const res = await runRankCheckTool.handler(ctx, { configId: CONFIG_ID, maxUsd: 5 });
  assert.equal(res.runId, "run-1");
  assert.equal(approveCalls.length, 1);
  assert.equal(approveCalls[0][0], "rank_tracking.check.run");
  assert.deepEqual(approveCalls[0][4], { charge: false });
  assert.equal(beginInputs.length, 1);
  assert.equal(beginInputs[0].quote, approvedQuote);
  assert.equal(beginInputs[0].trigger, "manual");
});
