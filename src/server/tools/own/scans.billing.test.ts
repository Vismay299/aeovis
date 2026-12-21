import test from "node:test";
import assert from "node:assert/strict";
import { createRunScanTool } from "./scans.ts";

const NOW = new Date("2026-10-22T10:00:00.000Z");

test("run_scan passes charge:false to requireApprovedPrice and forwards the priced env/now to startCustomerScan", async () => {
  const approveCalls: any[][] = [];
  const startCalls: any[] = [];
  const env = { FEATURE_BILLING: "off", EXAMPLE_ONLY: "not-a-secret" };
  const tool = createRunScanTool({
    env,
    now: () => NOW,
    requireApprovedPrice: (async (...args: any[]) => {
      approveCalls.push(args);
      return { quote: { totalUsd: 0.4 }, approvedMaxUsd: args[3], source: "dialog", credits: null, charge: null };
    }) as any,
    startCustomerScan: (async (args: any) => {
      startCalls.push(args);
      return { jobId: "job-42", approvedMaxUsd: args.approvedMaxUsd, quotedUsd: 0.4 };
    }) as any,
  });

  const ctx: any = {
    admin: {},
    brand: { brandKey: "acme", display_name: "Acme", website: "https://acme.test" },
    userId: "user-1",
    user: { id: "user-1", email: "owner@example.test" },
  };
  const output = await tool.handler(ctx, { maxUsd: 0.5 });
  assert.deepEqual(output, { jobId: "job-42", status: "pending", approvedMaxUsd: 0.5 });
  assert.equal(approveCalls.length, 1);
  assert.equal(approveCalls[0][0], "ai_visibility.scan.run");
  assert.deepEqual(approveCalls[0][4], { charge: false });
  assert.equal(startCalls.length, 1);
  assert.equal(startCalls[0].env, env);
  assert.equal(startCalls[0].now, NOW);
});
