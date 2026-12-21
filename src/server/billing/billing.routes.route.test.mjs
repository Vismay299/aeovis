/**
 * F30 §6.5 — customer billing route handlers, driven through the real route
 * code and the real requireWorkspace helper. Only the session context, the
 * admin transport and the service functions are injected.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("../customerRoutes.test.hooks.mjs", import.meta.url));

const { AppError } = await import(new URL("../../shared/http/appError.ts", import.meta.url).href);
const {
  billingOverviewSchema,
  billingCheckoutResponseSchema,
  billingConfirmResponseSchema,
  billingChangeResponseSchema,
  billingCancelResponseSchema,
  billingTopupResponseSchema,
  billingBrandsResponseSchema,
  billingUsageResponseSchema,
} = await import(new URL("./billing.contract.ts", import.meta.url).href);

const BILLING_GET = await import(new URL("../../app/api/customer/billing/route.ts", import.meta.url).href);
const CHECKOUT = await import(new URL("../../app/api/customer/billing/checkout/route.ts", import.meta.url).href);
const CONFIRM = await import(new URL("../../app/api/customer/billing/confirm/route.ts", import.meta.url).href);
const CHANGE = await import(new URL("../../app/api/customer/billing/change/route.ts", import.meta.url).href);
const CANCEL = await import(new URL("../../app/api/customer/billing/cancel/route.ts", import.meta.url).href);
const TOPUP = await import(new URL("../../app/api/customer/billing/topup/route.ts", import.meta.url).href);
const BRANDS = await import(new URL("../../app/api/customer/billing/brands/route.ts", import.meta.url).href);
const USAGE = await import(new URL("../../app/api/customer/billing/usage/route.ts", import.meta.url).href);

const ADMIN = { marker: "fake-admin" };
const ENV = {
  RAZORPAY_KEY_ID: "rzp_test_EXAMPLE_KEY",
  RAZORPAY_KEY_SECRET: "rzp_test_EXAMPLE_SECRET",
  RAZORPAY_WEBHOOK_SECRET: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
};

const BRAND = {
  brandKey: "acme",
  role: "owner",
  display_name: "Acme",
  website: "https://acme.example",
  website_host: "acme.example",
  aliases: [],
  is_active: true,
};

const OVERVIEW = {
  brandKey: "acme",
  managed: true,
  role: "owner",
  isAccountOwner: true,
  accountOwnerEmail: "o***@acme.example",
  status: "active",
  billingMode: "subscription",
  currency: "INR",
  interval: "month",
  plan: {
    brands: 1,
    credits: 1000,
    priceMinor: 519200,
    taxMinor: 79200,
    display: "₹5,192 a month",
  },
  period: { start: "2026-12-21T00:00:00.000Z", end: "2027-01-21T00:00:00.000Z" },
  pending: null,
  cancelAtPeriodEnd: false,
  credits: {
    available: 940,
    held: 0,
    planRemaining: 940,
    topupRemaining: 0,
    nextExpiry: "2027-01-21T00:00:00.000Z",
  },
  trial: { scanAvailable: false },
  workspaces: [{ brandKey: "acme", displayName: "Acme", slotState: "active" }],
  payments: [],
  checkout: {
    available: true,
    reason: null,
    keyId: "rzp_test_EXAMPLE_KEY",
    mode: "test",
    inrUnitPaise: 88000,
  },
  reauthorizeUrl: null,
};

const SUBSCRIPTION_CHECKOUT = {
  kind: "subscription",
  keyId: "rzp_test_EXAMPLE_KEY",
  subscriptionId: "sub_00000000000001",
  amountMinor: 519200,
  currency: "INR",
  name: "Perceev",
  description: "1 brand · 1000 credits a month",
  prefill: { email: "owner@acme.example", name: "Acme" },
};

const ORDER_CHECKOUT = {
  kind: "order",
  keyId: "rzp_test_EXAMPLE_KEY",
  orderId: "order_00000000000001",
  amountMinor: 103840,
  currency: "INR",
  name: "Perceev",
  description: "1000 credits · valid 12 months",
  prefill: { email: "owner@acme.example", name: "Acme" },
};

const USAGE_OK = {
  groups: [{ group: "research", label: "Research", credits: 120 }],
  recent: [
    {
      kind: "debit",
      credits: 120,
      action: "keywords.research.run",
      label: "Keyword research",
      brandKey: "acme",
      createdAt: "2026-12-20T10:00:00.000Z",
    },
  ],
  totalCredits: 120,
};

function customerContext(overrides = {}) {
  return {
    client: null,
    user: { id: "user_owner", email: "owner@acme.example" },
    brands: [BRAND],
    error: null,
    ...overrides,
  };
}

function makeDeps(overrides = {}) {
  const flagCalls = [];
  const deps = {
    getCustomerContext: async () => customerContext(),
    getSupabaseAdmin: () => ADMIN,
    isFeatureEnabled: async (name, brandKey, flagDeps) => {
      flagCalls.push({ name, brandKey, flagDeps });
      return true;
    },
    env: ENV,
    ...overrides,
  };
  return { deps, flagCalls };
}

function jsonRequest(path, method, body) {
  return new Request(`https://app.test${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function readResponse(response) {
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    contentType: response.headers.get("content-type"),
    body: await response.json(),
  };
}

const VALID = {
  checkoutBody: {
    brand_key: "acme",
    brands: 1,
    credits: 1000,
    interval: "month",
    currency: "INR",
    billingCountry: "IN",
    idempotencyKey: "k1",
  },
  confirmBody: {
    brand_key: "acme",
    kind: "subscription",
    subscriptionId: "sub_00000000000001",
    paymentId: "pay_00000000000001",
    signature: "a".repeat(64),
  },
  changeBody: { brand_key: "acme", brands: 2, credits: 1000, idempotencyKey: "k2" },
  cancelBody: { brand_key: "acme" },
  topupBody: { brand_key: "acme", blocks: 3, idempotencyKey: "k3" },
  brandsBody: { brand_key: "acme", activeBrandKeys: ["acme"] },
};

test("GET /api/customer/billing returns the overview with no-store and owner context", async () => {
  let called = null;
  const { deps, flagCalls } = makeDeps({
    getOverview: async (admin, args) => {
      called = { admin, args };
      return OVERVIEW;
    },
  });
  const res = await readResponse(
    await BILLING_GET.GET(new Request("https://app.test/api/customer/billing?brand_key=acme"), {}, deps)
  );
  assert.equal(res.status, 200);
  assert.equal(res.cacheControl, "no-store");
  assert.equal(billingOverviewSchema.safeParse(res.body).success, true);
  assert.equal(called.admin, ADMIN);
  assert.deepEqual(
    { ...called.args, env: undefined },
    {
      userId: "user_owner",
      email: "owner@acme.example",
      brandKey: "acme",
      role: "owner",
      env: undefined,
    }
  );
  assert.equal(called.args.env, ENV);
  assert.deepEqual(flagCalls, [
    {
      name: "billing",
      brandKey: "acme",
      flagDeps: { env: ENV, admin: ADMIN },
    },
  ]);
});

test("GET /api/customer/billing sanitises the query and rejects unknown parameters", async () => {
  const { deps } = makeDeps({
    getOverview: async () => {
      throw new Error("must not run");
    },
  });
  const bad = await readResponse(
    await BILLING_GET.GET(new Request("https://app.test/api/customer/billing?unexpected=1"), {}, deps)
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_request");
  assert.equal(bad.cacheControl, "no-store");

  const other = await readResponse(
    await BILLING_GET.GET(
      new Request("https://app.test/api/customer/billing?brand_key=other"),
      {},
      makeDeps({ getOverview: async () => OVERVIEW }).deps
    )
  );
  assert.equal(other.status, 404);
  assert.equal(other.body.code, "workspace_not_found");
});

test("POST /api/customer/billing/checkout maps the body to startCheckout and returns the checkout", async () => {
  let called = null;
  const { deps } = makeDeps({
    startCheckout: async (admin, args) => {
      called = { admin, args };
      return SUBSCRIPTION_CHECKOUT;
    },
  });
  const res = await readResponse(
    await CHECKOUT.POST(
      jsonRequest("/api/customer/billing/checkout", "POST", {
        ...VALID.checkoutBody,
        billingName: "Acme Pvt Ltd",
        gstin: null,
      }),
      {},
      deps
    )
  );
  assert.equal(res.status, 200);
  assert.equal(res.cacheControl, "no-store");
  assert.equal(billingCheckoutResponseSchema.safeParse(res.body).success, true);
  assert.equal(called.admin, ADMIN);
  assert.deepEqual(called.args.input, {
    brands: 1,
    credits: 1000,
    interval: "month",
    currency: "INR",
    billingName: "Acme Pvt Ltd",
    billingCountry: "IN",
    gstin: null,
    idempotencyKey: "k1",
  });
  assert.equal(called.args.userId, "user_owner");
  assert.equal(called.args.email, "owner@acme.example");
  assert.equal(called.args.brandKey, "acme");
});

test("POST /api/customer/billing/checkout validates its strict body", async () => {
  const { deps } = makeDeps({
    startCheckout: async () => {
      throw new Error("must not run");
    },
  });
  for (const body of [
    { ...VALID.checkoutBody, unexpected: true },
    { ...VALID.checkoutBody, brands: "1" },
    { ...VALID.checkoutBody, interval: "week" },
    { ...VALID.checkoutBody, currency: "EUR" },
    { ...VALID.checkoutBody, billingCountry: "IND" },
    { ...VALID.checkoutBody, gstin: "BAD" },
    { ...VALID.checkoutBody, idempotencyKey: "" },
  ]) {
    const res = await readResponse(
      await CHECKOUT.POST(jsonRequest("/api/customer/billing/checkout", "POST", body), {}, deps)
    );
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.code, "invalid_request");
  }
  const malformed = await readResponse(
    await CHECKOUT.POST(
      new Request("https://app.test/api/customer/billing/checkout", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not json",
      }),
      {},
      deps
    )
  );
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.code, "invalid_json");
});

test("POST /api/customer/billing/confirm passes subscription and order payloads intact", async () => {
  const calls = [];
  const { deps } = makeDeps({
    confirmCheckout: async (admin, args) => {
      calls.push({ admin, args });
      return OVERVIEW;
    },
  });
  const sub = await readResponse(
    await CONFIRM.POST(
      jsonRequest("/api/customer/billing/confirm", "POST", VALID.confirmBody),
      {},
      deps
    )
  );
  assert.equal(sub.status, 200);
  assert.equal(billingConfirmResponseSchema.safeParse(sub.body).success, true);
  assert.deepEqual(calls[0].args.payload, {
    kind: "subscription",
    subscriptionId: "sub_00000000000001",
    paymentId: "pay_00000000000001",
    signature: "a".repeat(64),
  });
  assert.equal(calls[0].args.userId, "user_owner");
  assert.equal(calls[0].args.brandKey, "acme");

  const order = await readResponse(
    await CONFIRM.POST(
      jsonRequest("/api/customer/billing/confirm", "POST", {
        brand_key: "acme",
        kind: "order",
        orderId: "order_00000000000001",
        paymentId: "pay_00000000000001",
        signature: "b".repeat(64),
      }),
      {},
      deps
    )
  );
  assert.equal(order.status, 200);
  assert.deepEqual(calls[1].args.payload, {
    kind: "order",
    orderId: "order_00000000000001",
    paymentId: "pay_00000000000001",
    signature: "b".repeat(64),
  });

  const missingRef = await readResponse(
    await CONFIRM.POST(
      jsonRequest("/api/customer/billing/confirm", "POST", {
        brand_key: "acme",
        kind: "subscription",
        paymentId: "pay_00000000000001",
        signature: "sig",
      }),
      {},
      deps
    )
  );
  assert.equal(missingRef.status, 400);
  assert.equal(missingRef.body.code, "invalid_request");
});

test("POST /api/customer/billing/change returns the checkout or scheduled change", async () => {
  const calls = [];
  const { deps } = makeDeps({
    changePlan: async (admin, args) => {
      calls.push({ admin, args });
      return {
        checkout: null,
        scheduled: { brands: 1, credits: 1000, effectiveAt: "2027-01-21T00:00:00.000Z" },
      };
    },
  });
  const res = await readResponse(
    await CHANGE.POST(jsonRequest("/api/customer/billing/change", "POST", VALID.changeBody), {}, deps)
  );
  assert.equal(res.status, 200);
  assert.equal(res.cacheControl, "no-store");
  assert.equal(billingChangeResponseSchema.safeParse(res.body).success, true);
  assert.deepEqual(calls[0].args.input, {
    brands: 2,
    credits: 1000,
    idempotencyKey: "k2",
  });
  assert.equal(calls[0].args.email, "owner@acme.example");

  const withCheckout = await readResponse(
    await CHANGE.POST(
      jsonRequest("/api/customer/billing/change", "POST", VALID.changeBody),
      {},
      makeDeps({
        changePlan: async () => ({ checkout: ORDER_CHECKOUT, scheduled: null }),
      }).deps
    )
  );
  assert.equal(withCheckout.status, 200);
  assert.equal(billingChangeResponseSchema.safeParse(withCheckout.body).success, true);
});

test("POST /api/customer/billing/cancel wraps the overview", async () => {
  let called = null;
  const { deps } = makeDeps({
    cancelPlan: async (admin, args) => {
      called = { admin, args };
      return OVERVIEW;
    },
  });
  const res = await readResponse(
    await CANCEL.POST(jsonRequest("/api/customer/billing/cancel", "POST", VALID.cancelBody), {}, deps)
  );
  assert.equal(res.status, 200);
  assert.equal(billingCancelResponseSchema.safeParse(res.body).success, true);
  assert.equal(called.args.userId, "user_owner");
  assert.equal(called.args.brandKey, "acme");
});

test("POST /api/customer/billing/topup maps blocks and returns the checkout", async () => {
  let called = null;
  const { deps } = makeDeps({
    startTopup: async (admin, args) => {
      called = { admin, args };
      return ORDER_CHECKOUT;
    },
  });
  const res = await readResponse(
    await TOPUP.POST(jsonRequest("/api/customer/billing/topup", "POST", VALID.topupBody), {}, deps)
  );
  assert.equal(res.status, 200);
  assert.equal(billingTopupResponseSchema.safeParse(res.body).success, true);
  assert.equal(called.args.blocks, 3);
  assert.equal(called.args.idempotencyKey, "k3");
  assert.equal(called.args.email, "owner@acme.example");
});

test("PUT /api/customer/billing/brands passes the active keys and wraps the overview", async () => {
  let called = null;
  const { deps } = makeDeps({
    chooseBrands: async (admin, args) => {
      called = { admin, args };
      return OVERVIEW;
    },
  });
  const res = await readResponse(
    await BRANDS.PUT(
      jsonRequest("/api/customer/billing/brands", "PUT", {
        brand_key: "acme",
        activeBrandKeys: ["acme", "beta"],
      }),
      {},
      deps
    )
  );
  assert.equal(res.status, 200);
  assert.equal(res.cacheControl, "no-store");
  assert.equal(billingBrandsResponseSchema.safeParse(res.body).success, true);
  assert.deepEqual(called.args.activeBrandKeys, ["acme", "beta"]);
  assert.equal(called.args.userId, "user_owner");
});

test("GET /api/customer/billing/usage defaults range to period and accepts 30d", async () => {
  const calls = [];
  const { deps } = makeDeps({
    getBillingUsage: async (admin, args) => {
      calls.push({ admin, args });
      return USAGE_OK;
    },
  });
  const res = await readResponse(
    await USAGE.GET(new Request("https://app.test/api/customer/billing/usage?brand_key=acme"), {}, deps)
  );
  assert.equal(res.status, 200);
  assert.equal(res.cacheControl, "no-store");
  assert.equal(billingUsageResponseSchema.safeParse(res.body).success, true);
  assert.deepEqual(calls[0].args, { brandKey: "acme", range: "period" });

  const ranged = await readResponse(
    await USAGE.GET(
      new Request("https://app.test/api/customer/billing/usage?brand_key=acme&range=30d"),
      {},
      deps
    )
  );
  assert.equal(ranged.status, 200);
  assert.deepEqual(calls[1].args, { brandKey: "acme", range: "30d" });

  const bad = await readResponse(
    await USAGE.GET(
      new Request("https://app.test/api/customer/billing/usage?range=7d"),
      {},
      deps
    )
  );
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, "invalid_request");
});

test("every customer billing route returns 404 feature_unavailable when the billing flag is off", async () => {
  const throwing = () => {
    throw new Error("service must not run when the flag is off");
  };
  const { deps } = makeDeps({
    isFeatureEnabled: async () => false,
    getOverview: throwing,
    startCheckout: throwing,
    confirmCheckout: throwing,
    changePlan: throwing,
    cancelPlan: throwing,
    startTopup: throwing,
    chooseBrands: throwing,
    getBillingUsage: throwing,
  });
  const cases = [
    ["GET", BILLING_GET.GET, new Request("https://app.test/api/customer/billing?brand_key=acme")],
    ["POST", CHECKOUT.POST, jsonRequest("/api/customer/billing/checkout", "POST", VALID.checkoutBody)],
    ["POST", CONFIRM.POST, jsonRequest("/api/customer/billing/confirm", "POST", VALID.confirmBody)],
    ["POST", CHANGE.POST, jsonRequest("/api/customer/billing/change", "POST", VALID.changeBody)],
    ["POST", CANCEL.POST, jsonRequest("/api/customer/billing/cancel", "POST", VALID.cancelBody)],
    ["POST", TOPUP.POST, jsonRequest("/api/customer/billing/topup", "POST", VALID.topupBody)],
    ["PUT", BRANDS.PUT, jsonRequest("/api/customer/billing/brands", "PUT", VALID.brandsBody)],
    ["GET", USAGE.GET, new Request("https://app.test/api/customer/billing/usage?brand_key=acme")],
  ];
  for (const [method, handler, request] of cases) {
    const res = await readResponse(await handler(request, {}, deps));
    assert.equal(res.status, 404, `${method} ${request.url}`);
    assert.equal(res.body.code, "feature_unavailable");
    assert.equal(res.cacheControl, "no-store");
  }
});

test("every customer billing route refuses an anonymous caller with 401 before the flag or service", async () => {
  let flagCalls = 0;
  const { deps } = makeDeps({
    getCustomerContext: async () => ({ client: null, user: null, brands: [], error: null }),
    isFeatureEnabled: async () => {
      flagCalls += 1;
      return true;
    },
  });
  const cases = [
    BILLING_GET.GET(new Request("https://app.test/api/customer/billing?brand_key=acme"), {}, deps),
    CHECKOUT.POST(jsonRequest("/api/customer/billing/checkout", "POST", VALID.checkoutBody), {}, deps),
    CONFIRM.POST(jsonRequest("/api/customer/billing/confirm", "POST", VALID.confirmBody), {}, deps),
    CHANGE.POST(jsonRequest("/api/customer/billing/change", "POST", VALID.changeBody), {}, deps),
    CANCEL.POST(jsonRequest("/api/customer/billing/cancel", "POST", VALID.cancelBody), {}, deps),
    TOPUP.POST(jsonRequest("/api/customer/billing/topup", "POST", VALID.topupBody), {}, deps),
    BRANDS.PUT(jsonRequest("/api/customer/billing/brands", "PUT", VALID.brandsBody), {}, deps),
    USAGE.GET(new Request("https://app.test/api/customer/billing/usage?brand_key=acme"), {}, deps),
  ];
  for (const pending of cases) {
    const res = await readResponse(await pending);
    assert.equal(res.status, 401);
    assert.equal(res.body.code, "unauthenticated");
  }
  assert.equal(flagCalls, 0);
});

test("a cross-site write is refused with 403 cross_site before the service", async () => {
  const { deps } = makeDeps({
    startCheckout: async () => {
      throw new Error("must not run");
    },
  });
  const request = new Request("https://app.test/api/customer/billing/checkout", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "sec-fetch-site": "cross-site",
    },
    body: JSON.stringify(VALID.checkoutBody),
  });
  const res = await readResponse(await CHECKOUT.POST(request, {}, deps));
  assert.equal(res.status, 403);
  assert.equal(res.body.code, "cross_site");
});

test("service errors map through toErrorResponse with no-store and no provider detail", async () => {
  const ownerOnly = "Only o***@acme.example can change billing for this workspace.";
  const cases = [
    {
      handler: CHECKOUT.POST,
      request: () => jsonRequest("/api/customer/billing/checkout", "POST", VALID.checkoutBody),
      service: "startCheckout",
      error: new AppError(403, "billing_owner_only", ownerOnly),
      expected: { status: 403, code: "billing_owner_only", error: ownerOnly },
    },
    {
      handler: CHECKOUT.POST,
      request: () => jsonRequest("/api/customer/billing/checkout", "POST", VALID.checkoutBody),
      service: "startCheckout",
      error: new AppError(503, "purchases_paused", "New purchases are paused for a moment. Try again later."),
      expected: {
        status: 503,
        code: "purchases_paused",
        error: "New purchases are paused for a moment. Try again later.",
      },
    },
    {
      handler: CONFIRM.POST,
      request: () => jsonRequest("/api/customer/billing/confirm", "POST", VALID.confirmBody),
      service: "confirmCheckout",
      error: new AppError(400, "invalid_signature", "We could not verify this payment. Please try again."),
      expected: {
        status: 400,
        code: "invalid_signature",
        error: "We could not verify this payment. Please try again.",
      },
    },
    {
      handler: CHANGE.POST,
      request: () => jsonRequest("/api/customer/billing/change", "POST", VALID.changeBody),
      service: "changePlan",
      error: new AppError(409, "already_subscribed", "This workspace already has a plan."),
      expected: { status: 409, code: "already_subscribed", error: "This workspace already has a plan." },
    },
    {
      handler: CANCEL.POST,
      request: () => jsonRequest("/api/customer/billing/cancel", "POST", VALID.cancelBody),
      service: "cancelPlan",
      error: new AppError(409, "no_active_plan", "There is no active plan to cancel."),
      expected: { status: 409, code: "no_active_plan", error: "There is no active plan to cancel." },
    },
    {
      handler: TOPUP.POST,
      request: () => jsonRequest("/api/customer/billing/topup", "POST", VALID.topupBody),
      service: "startTopup",
      error: new AppError(400, "invalid_topup", "Choose between 1 and 20 top-up blocks."),
      expected: { status: 400, code: "invalid_topup", error: "Choose between 1 and 20 top-up blocks." },
    },
    {
      handler: BRANDS.PUT,
      request: () => jsonRequest("/api/customer/billing/brands", "PUT", VALID.brandsBody),
      service: "chooseBrands",
      error: new AppError(400, "too_many_brands", "Your plan covers 1 active brand."),
      expected: { status: 400, code: "too_many_brands", error: "Your plan covers 1 active brand." },
    },
    {
      handler: USAGE.GET,
      request: () => new Request("https://app.test/api/customer/billing/usage?brand_key=acme"),
      service: "getBillingUsage",
      error: new AppError(503, "billing_unavailable", "Billing is temporarily unavailable. Please try again."),
      expected: {
        status: 503,
        code: "billing_unavailable",
        error: "Billing is temporarily unavailable. Please try again.",
      },
    },
  ];
  for (const entry of cases) {
    const { deps } = makeDeps({
      [entry.service]: async () => {
        throw entry.error;
      },
    });
    const res = await readResponse(await entry.handler(entry.request(), {}, deps));
    assert.equal(res.status, entry.expected.status, entry.expected.code);
    assert.equal(res.body.code, entry.expected.code);
    assert.equal(res.body.error, entry.expected.error);
    assert.equal(res.cacheControl, "no-store");
  }
});
