import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureProviderPlan, providerPlanKey } from "./plans.ts";
import type { RazorpayClient, RzpPlanInput } from "./client.ts";
import { AppError } from "../../../shared/http/appError.ts";

type Row = { provider_plan_id: string };

function fakeAdmin(opts: {
  existing?: Row | null;
  readError?: { message: string } | null;
  insertError?: { code?: string; message: string } | null;
  raced?: Row | null;
}) {
  const log: Array<{ op: string; table: string; payload?: unknown }> = [];
  let inserted = false;
  const admin = {
    from(table: string) {
      assert.equal(table, "billing_provider_plans");
      const filters: Record<string, unknown> = {};
      const builder = {
        select() {
          return builder;
        },
        eq(column: string, value: unknown) {
          filters[column] = value;
          return builder;
        },
        insert(payload: Record<string, unknown>) {
          log.push({ op: "insert", table, payload });
          inserted = true;
          return Promise.resolve({
            data: null,
            error: opts.insertError ?? null,
          });
        },
        async maybeSingle() {
          log.push({ op: "select", table, payload: { ...filters } });
          if (inserted && opts.raced) return { data: opts.raced, error: null };
          if (opts.readError) return { data: null, error: opts.readError };
          return { data: opts.existing ?? null, error: null };
        },
      };
      return builder;
    },
  };
  return { admin: admin as unknown as SupabaseClient, log };
}

function fakeClient(createdId = "plan_00000000000001", calls: RzpPlanInput[] = []): RazorpayClient {
  const client = {
    async createPlan(input: RzpPlanInput) {
      calls.push(input);
      return { id: createdId };
    },
  } as unknown as RazorpayClient;
  return client;
}

test("providerPlanKey is monthly:<currency>:<unit amount>", () => {
  assert.equal(providerPlanKey("INR", 103840), "monthly:INR:103840");
  assert.equal(providerPlanKey("USD", 1000), "monthly:USD:1000");
});

test("ensureProviderPlan returns the stored id and never calls Razorpay again", async () => {
  const calls: RzpPlanInput[] = [];
  const { admin, log } = fakeAdmin({ existing: { provider_plan_id: "plan_existing" } });
  const id = await ensureProviderPlan(admin, fakeClient("plan_new", calls), {
    currency: "INR",
    unitAmountMinor: 103840,
  });
  assert.equal(id, "plan_existing");
  assert.equal(calls.length, 0);
  assert.equal(log.filter((entry) => entry.op === "insert").length, 0);
});

test("ensureProviderPlan creates the monthly plan once and stores it under the plan key", async () => {
  const calls: RzpPlanInput[] = [];
  const { admin, log } = fakeAdmin({ existing: null });
  const id = await ensureProviderPlan(admin, fakeClient("plan_00000000000001", calls), {
    currency: "INR",
    unitAmountMinor: 103840,
  });
  assert.equal(id, "plan_00000000000001");
  assert.deepEqual(calls, [
    {
      period: "monthly",
      interval: 1,
      item: {
        name: "Perceev plan unit",
        amount: 103840,
        currency: "INR",
        description: "One $10 plan unit per month",
      },
    },
  ]);
  const insert = log.find((entry) => entry.op === "insert");
  assert.deepEqual(insert?.payload, {
    plan_key: "monthly:INR:103840",
    provider: "razorpay",
    provider_plan_id: "plan_00000000000001",
    currency: "INR",
    period: "monthly",
    unit_amount_minor: 103840,
  });
});

test("ensureProviderPlan uses USD unit amounts and key prefix", async () => {
  const calls: RzpPlanInput[] = [];
  const { admin } = fakeAdmin({ existing: null });
  await ensureProviderPlan(admin, fakeClient("plan_usd", calls), {
    currency: "USD",
    unitAmountMinor: 1000,
  });
  assert.equal(calls[0].item.amount, 1000);
  assert.equal(calls[0].item.currency, "USD");
});

test("a concurrent insert race returns the row the other request stored", async () => {
  const calls: RzpPlanInput[] = [];
  const { admin } = fakeAdmin({
    existing: null,
    insertError: { code: "23505", message: "duplicate key value violates unique constraint" },
    raced: { provider_plan_id: "plan_raced" },
  });
  const id = await ensureProviderPlan(admin, fakeClient("plan_mine", calls), {
    currency: "INR",
    unitAmountMinor: 103840,
  });
  assert.equal(id, "plan_raced");
});

test("store read failures become 503 billing_unavailable", async () => {
  const { admin } = fakeAdmin({ readError: { message: "db down" } });
  await assert.rejects(
    () =>
      ensureProviderPlan(admin, fakeClient(), {
        currency: "INR",
        unitAmountMinor: 103840,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "billing_unavailable");
      return true;
    }
  );
});

test("store insert failures become 503 billing_unavailable without creating another plan", async () => {
  const calls: RzpPlanInput[] = [];
  const { admin } = fakeAdmin({
    existing: null,
    insertError: { message: "db down" },
  });
  await assert.rejects(
    () =>
      ensureProviderPlan(admin, fakeClient("plan_00000000000001", calls), {
        currency: "INR",
        unitAmountMinor: 103840,
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.status, 503);
      assert.equal(err.code, "billing_unavailable");
      return true;
    }
  );
  assert.equal(calls.length, 1);
});
