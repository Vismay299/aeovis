// The Ask dialog's price breakdown (qa08-1, qa08-2): a billing-managed
// workspace sees each model's credits and no dollars; a skipped or reused
// model costs 0 credits; other workspaces keep the USD line.
import test from "node:test";
import assert from "node:assert/strict";
import { exploreBreakdownRow } from "./exploreBreakdown.ts";

const lines = [
  { label: "ChatGPT · up to $0.09", quantity: 1, unitUsd: 0.09, totalUsd: 0.09, model: "chatgpt" },
  { label: "Gemini · skipped (not available for Canada)", quantity: 0, unitUsd: 0, totalUsd: 0, model: "gemini" },
  { label: "Perplexity · reused (last 7 days)", quantity: 1, unitUsd: 0, totalUsd: 0, model: "perplexity" },
];
const quote = (extra: Record<string, unknown> = {}) =>
  ({ action: "ai_visibility.explore.run", totalUsd: 0.09, lines, billableModels: ["chatgpt"], ...extra }) as never;

test("credits mode: per-model credits, skipped and reused cost 0, no dollars", () => {
  const q = quote({ credits: { required: 40 } });
  const rows = lines.map((line) => exploreBreakdownRow(q, line as never));
  assert.deepEqual(rows, [
    { label: "ChatGPT", price: "40 credits" },
    { label: "Gemini · skipped (not available for Canada)", price: "0 credits" },
    { label: "Perplexity · reused (last 7 days)", price: "0 credits" },
  ]);
  assert.ok(rows.every((row) => !/\$/.test(row.label + row.price)));
});

test("USD mode keeps the provider line unchanged", () => {
  const row = exploreBreakdownRow(quote(), lines[0] as never);
  assert.deepEqual(row, { label: "ChatGPT · up to $0.09", price: "$0.09" });
});
