import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { AppError } from "../../../shared/http/appError.ts";
import { createRazorpayClient, RazorpayError } from "./client.ts";

function fixture(name: string): Record<string, unknown> {
  const url = new URL(`../../../../tests/fixtures/f30/razorpay/${name}`, import.meta.url);
  return JSON.parse(readFileSync(fileURLToPath(url), "utf8")) as Record<string, unknown>;
}

const CFG = { keyId: "rzp_test_EXAMPLE_KEY", keySecret: "rzp_test_EXAMPLE_SECRET" };
const EXPECTED_AUTH =
  "Basic cnpwX3Rlc3RfRVhBTVBMRV9LRVk6cnpwX3Rlc3RfRVhBTVBMRV9TRUNSRVQ=";

type Recorded = {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
};

function okFetch(payload: unknown, calls: Recorded[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries((init?.headers ?? {}) as Record<string, string>)) {
      headers[key.toLowerCase()] = String(value);
    }
    calls.push({
      url: String(input),
      method: String(init?.method ?? "GET"),
      headers,
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

function errorFetch(status: number, body: unknown, calls?: Recorded[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls?.push({
      url: String(input),
      method: String(init?.method ?? "GET"),
      headers: {},
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

test("createPlan posts the plan to /plans with Basic auth", async () => {
  const calls: Recorded[] = [];
  const client = createRazorpayClient(CFG, { fetch: okFetch(fixture("plan.json"), calls) });
  const plan = await client.createPlan({
    period: "monthly",
    interval: 1,
    item: {
      name: "Perceev plan unit",
      amount: 103840,
      currency: "INR",
      description: "One $10 plan unit per month",
    },
  });
  assert.equal(plan.id, "plan_00000000000001");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.razorpay.com/v1/plans");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].headers.authorization, EXPECTED_AUTH);
  assert.deepEqual(calls[0].body, {
    period: "monthly",
    interval: 1,
    item: {
      name: "Perceev plan unit",
      amount: 103840,
      currency: "INR",
      description: "One $10 plan unit per month",
    },
  });
});

test("createSubscription posts plan_id, total_count 120, quantity, customer_notify and notes", async () => {
  const calls: Recorded[] = [];
  const client = createRazorpayClient(CFG, { fetch: okFetch(fixture("subscription.json"), calls) });
  const sub = await client.createSubscription({
    plan_id: "plan_00000000000001",
    total_count: 120,
    quantity: 5,
    customer_notify: 1,
    notes: { account_id: "11111111-1111-4111-8111-111111111111", brands: "1", credits: "1000" },
  });
  assert.equal(sub.id, "sub_00000000000001");
  assert.equal(calls[0].url, "https://api.razorpay.com/v1/subscriptions");
  assert.deepEqual(calls[0].body, {
    plan_id: "plan_00000000000001",
    total_count: 120,
    quantity: 5,
    customer_notify: 1,
    notes: { account_id: "11111111-1111-4111-8111-111111111111", brands: "1", credits: "1000" },
  });
});

test("fetch, update and cancel subscription call the documented methods and paths", async () => {
  const calls: Recorded[] = [];
  const client = createRazorpayClient(CFG, {
    baseUrl: "https://api.razorpay.com/v1/",
    fetch: okFetch(fixture("subscription.json"), calls),
  });
  await client.fetchSubscription("sub_00000000000001");
  await client.updateSubscription("sub_00000000000001", {
    quantity: 8,
    schedule_change_at: "cycle_end",
  });
  await client.cancelSubscription("sub_00000000000001", { cancel_at_cycle_end: 1 });

  assert.deepEqual(
    calls.map((call) => [call.method, call.url, call.body]),
    [
      ["GET", "https://api.razorpay.com/v1/subscriptions/sub_00000000000001", undefined],
      [
        "PATCH",
        "https://api.razorpay.com/v1/subscriptions/sub_00000000000001",
        { quantity: 8, schedule_change_at: "cycle_end" },
      ],
      [
        "POST",
        "https://api.razorpay.com/v1/subscriptions/sub_00000000000001/cancel",
        { cancel_at_cycle_end: 1 },
      ],
    ]
  );
  assert.equal(calls[1].headers["content-type"], "application/json");
});

test("order and payment methods hit /orders, /payments/:id and /payment_links", async () => {
  const calls: Recorded[] = [];
  const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const callsList = calls;
    callsList.push({
      url,
      method: String(init?.method ?? "GET"),
      headers: {},
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
    });
    if (url.endsWith("/orders")) return new Response(JSON.stringify(fixture("order.json")), { status: 200 });
    if (url.includes("/payments/")) return new Response(JSON.stringify(fixture("payment.json")), { status: 200 });
    if (url.endsWith("/payment_links")) {
      return new Response(JSON.stringify(fixture("payment-link.json")), { status: 200 });
    }
    return new Response("{}", { status: 404 });
  }) as typeof fetch;

  const client = createRazorpayClient(CFG, { fetch: fetchMock });
  const order = await client.createOrder({
    amount: 519200,
    currency: "INR",
    receipt: "22222222-2222-4222-8222-222222222222",
    notes: { account_id: "11111111-1111-4111-8111-111111111111", kind: "first_period" },
  });
  const payment = await client.fetchPayment("pay_00000000000001");
  const link = await client.createPaymentLink({
    amount: 519200,
    currency: "INR",
    description: "Perceev renewal",
    customer: { email: "owner@acme.example", name: "Acme" },
    notify: { email: true, sms: false },
    reminder_enable: true,
    reference_id: "22222222-2222-4222-8222-222222222222",
    expire_by: 1768953600,
    notes: { account_id: "11111111-1111-4111-8111-111111111111" },
  });

  assert.equal(order.id, "order_00000000000001");
  assert.equal(payment.id, "pay_00000000000001");
  assert.equal(link.id, "plink_00000000000001");
  assert.deepEqual(
    calls.map((call) => [call.method, call.url]),
    [
      ["POST", "https://api.razorpay.com/v1/orders"],
      ["GET", "https://api.razorpay.com/v1/payments/pay_00000000000001"],
      ["POST", "https://api.razorpay.com/v1/payment_links"],
    ]
  );
  assert.equal((calls[2].body as Record<string, unknown>).reminder_enable, true);
  assert.deepEqual((calls[2].body as Record<string, unknown>).notify, { email: true, sms: false });
});

test("400/404/409 become 502 payment_provider_rejected with the provider code only", async () => {
  for (const status of [400, 404, 409]) {
    const calls: Recorded[] = [];
    const client = createRazorpayClient(CFG, {
      fetch: errorFetch(
        status,
        {
          error: {
            code: "BAD_REQUEST_ERROR",
            description: "Card number 4111111111111111 was declined",
            field: "card",
          },
        },
        calls
      ),
    });
    await assert.rejects(
      () => client.fetchPayment("pay_00000000000001"),
      (err: unknown) => {
        assert.ok(err instanceof RazorpayError);
        assert.ok(err instanceof AppError);
        assert.equal(err.status, 502);
        assert.equal(err.code, "payment_provider_rejected");
        assert.deepEqual(err.details, { providerCode: "BAD_REQUEST_ERROR" });
        assert.ok(!err.message.includes("4111111111111111"), "provider body must not leak into the message");
        assert.ok(!err.message.includes("declined"), "provider description must not leak into the message");
        return true;
      }
    );
    assert.equal(calls.length, 1, "a billed POST/fetch is never retried");
  }
});

test("401/403 become 503 payment_provider_unavailable", async () => {
  for (const status of [401, 403]) {
    const client = createRazorpayClient(CFG, {
      fetch: errorFetch(status, { error: { code: "UNAUTHORIZED", description: "Authentication failed" } }),
    });
    await assert.rejects(
      () => client.createPlan({ period: "monthly", interval: 1, item: { name: "x", amount: 1, currency: "USD" } }),
      (err: unknown) => {
        assert.ok(err instanceof RazorpayError);
        assert.equal(err.status, 503);
        assert.equal(err.code, "payment_provider_unavailable");
        assert.ok(!err.message.includes("Authentication failed"));
        return true;
      }
    );
  }
});

test("5xx, network failure, timeout and malformed bodies become 502 payment_provider_error", async () => {
  const calls: Recorded[] = [];
  const serverError = createRazorpayClient(CFG, {
    fetch: errorFetch(503, { error: { code: "SERVER_ERROR", description: "maintenance" } }, calls),
  });
  await assert.rejects(
    () => serverError.createOrder({ amount: 1, currency: "USD", receipt: "r1" }),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayError);
      assert.equal(err.status, 502);
      assert.equal(err.code, "payment_provider_error");
      return true;
    }
  );
  assert.equal(calls.length, 1, "POST is never retried on a 5xx");

  const network = createRazorpayClient(CFG, {
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  await assert.rejects(
    () => network.fetchSubscription("sub_00000000000001"),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayError);
      assert.equal(err.status, 502);
      assert.equal(err.code, "payment_provider_error");
      return true;
    }
  );

  const malformed = createRazorpayClient(CFG, {
    fetch: (async () => new Response("<html>gateway error</html>", { status: 200 })) as typeof fetch,
  });
  await assert.rejects(
    () => malformed.fetchPayment("pay_00000000000001"),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayError);
      assert.equal(err.status, 502);
      assert.equal(err.code, "payment_provider_error");
      return true;
    }
  );

  const hanging = createRazorpayClient(CFG, {
    timeoutMs: 5,
    fetch: (() => new Promise(() => undefined)) as unknown as typeof fetch,
  });
  const started = Date.now();
  await assert.rejects(
    () => hanging.createSubscription({ plan_id: "plan_1", total_count: 120, quantity: 1 }),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayError);
      assert.equal(err.status, 502);
      assert.equal(err.code, "payment_provider_error");
      return true;
    }
  );
  assert.ok(Date.now() - started < 2000, "the timeout resolves promptly");
});

test("a malformed provider error body still maps cleanly without echoing it", async () => {
  const client = createRazorpayClient(CFG, {
    fetch: errorFetch(400, "secret-ish raw provider body", []),
  });
  await assert.rejects(
    () => client.createSubscription({ plan_id: "plan_1", total_count: 120, quantity: 1 }),
    (err: unknown) => {
      assert.ok(err instanceof RazorpayError);
      assert.equal(err.status, 502);
      assert.equal(err.code, "payment_provider_rejected");
      assert.deepEqual(err.details, { providerCode: "unknown" });
      assert.ok(!err.message.includes("secret-ish"));
      return true;
    }
  );
});
