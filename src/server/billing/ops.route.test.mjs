/**
 * F30 §6.5 — the six `/api/ops/billing` routes, driven through their real
 * handlers, zod schemas and `toErrorResponse()`.
 *
 * The operator token is checked by the `/api` perimeter, not in these routes,
 * so there is deliberately no 401 case here (see `operatorPerimeter.test.mjs`).
 * Storage/service dependencies are injected; request validation and error
 * mapping run the shipped code.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("../customerRoutes.test.hooks.mjs", import.meta.url));

const GET_BILLING = await import(
  new URL("../../app/api/ops/billing/route.ts", import.meta.url).href
);
const REFRESH = await import(
  new URL("../../app/api/ops/billing/balances/refresh/route.ts", import.meta.url).href
);
const CONTROLS = await import(
  new URL("../../app/api/ops/billing/controls/route.ts", import.meta.url).href
);
const CREDITS = await import(
  new URL("../../app/api/ops/billing/accounts/[accountId]/credits/route.ts", import.meta.url).href
);
const COMP = await import(
  new URL("../../app/api/ops/billing/accounts/[accountId]/comp/route.ts", import.meta.url).href
);
const RESYNC = await import(
  new URL("../../app/api/ops/billing/accounts/[accountId]/resync/route.ts", import.meta.url).href
);
const {
  opsBillingResponse,
  opsFloatResponse,
  opsControlsResponse,
  opsCreditsResponse,
  opsAccountResponse,
} = await import(new URL("./ops.contract.ts", import.meta.url).href);

const ACCOUNT_ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const EXAMPLE_ACCOUNT = {
  id: ACCOUNT_ID,
  ownerUserId: "9b2f4c1a-5d6e-4f7a-8b9c-0d1e2f3a4b5c",
  status: "comped",
  billingMode: "invoice",
  currency: "INR",
  interval: "month",
  brands: 1,
  creditsPerMonth: 1000,
  priceMinor: 103840,
  taxMinor: 15840,
  currentPeriodStart: "2026-12-21T00:00:00.000Z",
  currentPeriodEnd: "2027-01-21T00:00:00.000Z",
  nextGrantAt: "2026-12-21T10:00:00.000Z",
  pendingBrands: null,
  pendingCredits: null,
  pendingEffectiveAt: null,
  reauthSubscriptionId: null,
  cancelAtPeriodEnd: false,
  trialScanUsed: false,
  billingEmail: null,
  billingName: null,
  billingCountry: null,
  gstin: null,
  compNote: "Pilot workspace comped by operator",
  creditsLowNotifiedAt: null,
  createdAt: "2026-12-21T09:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
};

const OPS_BODY = {
  razorpay: {
    configured: false,
    mode: null,
    webhookConfigured: false,
    lastWebhookAt: null,
    plans: [],
  },
  controls: { purchasesPaused: false, autoPaused: false, pausedReason: null },
  float: {
    pools: [
      {
        provider: "dataforseo",
        balanceUsd: 500,
        fetchedAt: "2026-12-21T10:00:00.000Z",
        ok: true,
        committedUsd: 10,
        headroomUsd: 490,
        status: "ok",
      },
      {
        provider: "openrouter",
        balanceUsd: null,
        fetchedAt: null,
        ok: false,
        committedUsd: 0,
        headroomUsd: null,
        status: "unknown",
      },
    ],
    soloPlansCoverable: 0,
  },
  totals: { payingAccounts: 0, mrrUsd: 0 },
  accounts: [],
};

const FAKE_ADMIN = { from() { throw new Error("should not touch the database"); } };

function jsonRequest(url, method, body) {
  return new Request(`https://app.test${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function read(response) {
  const text = await response.text();
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    body: text ? JSON.parse(text) : null,
  };
}

test("GET /api/ops/billing returns the ops body with no-store and no auth check in-route", async () => {
  const calls = [];
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: { FEATURE_BILLING: "on" },
    now: new Date("2026-12-21T10:00:00.000Z"),
    getOpsBilling: async (admin, env, deps) => {
      calls.push({ admin, env, deps });
      return OPS_BODY;
    },
  };
  const { status, cacheControl, body } = await read(
    await GET_BILLING.GET(new Request("https://app.test/api/ops/billing"), injected),
  );
  assert.equal(status, 200);
  assert.equal(cacheControl, "no-store");
  assert.deepEqual(body, OPS_BODY);
  assert.equal(opsBillingResponse.safeParse(body).success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].admin, FAKE_ADMIN);
  assert.deepEqual(calls[0].env, { FEATURE_BILLING: "on" });
  assert.equal(calls[0].deps.now.toISOString(), "2026-12-21T10:00:00.000Z");
});

test("GET /api/ops/billing maps a missing admin to 503 storage_unavailable", async () => {
  const { status, body } = await read(
    await GET_BILLING.GET(new Request("https://app.test/api/ops/billing"), {
      getSupabaseAdmin: () => null,
    }),
  );
  assert.equal(status, 503);
  assert.equal(body.code, "storage_unavailable");
});

test("POST /api/ops/billing/balances/refresh returns { float }", async () => {
  const calls = [];
  const float = {
    pools: OPS_BODY.float.pools,
    soloPlansCoverable: 12,
  };
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: { BILLING_FLOAT_MIN_HEADROOM_USD: "25" },
    now: new Date("2026-12-21T10:00:00.000Z"),
    evaluateFloat: async (admin, env, now) => {
      calls.push({ admin, env, now });
      return { float, controls: OPS_BODY.controls, shortfall: false };
    },
  };
  const { status, cacheControl, body } = await read(
    await REFRESH.POST(new Request("https://app.test/api/ops/billing/balances/refresh", { method: "POST" }), injected),
  );
  assert.equal(status, 200);
  assert.equal(cacheControl, "no-store");
  assert.deepEqual(body, { float });
  assert.equal(opsFloatResponse.safeParse(body).success, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].now.toISOString(), "2026-12-21T10:00:00.000Z");
});

test("POST /api/ops/billing/balances/refresh maps an AppError and a missing admin", async () => {
  const failed = await read(
    await REFRESH.POST(new Request("https://app.test/api/ops/billing/balances/refresh", { method: "POST" }), {
      getSupabaseAdmin: () => FAKE_ADMIN,
      evaluateFloat: async () => {
        const { AppError } = await import("../../shared/http/errors.ts");
        throw new AppError(503, "billing_unavailable", "Billing is unavailable. Try again.");
      },
    }),
  );
  assert.equal(failed.status, 503);
  assert.equal(failed.body.code, "billing_unavailable");
  assert.equal(failed.body.error, "Billing is unavailable. Try again.");

  const noAdmin = await read(
    await REFRESH.POST(new Request("https://app.test/api/ops/billing/balances/refresh", { method: "POST" }), {
      getSupabaseAdmin: () => null,
    }),
  );
  assert.equal(noAdmin.status, 503);
  assert.equal(noAdmin.body.code, "storage_unavailable");
});

test("PUT /api/ops/billing/controls validates a strict body and saves the toggle", async () => {
  const saved = [];
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: { SOME: "value" },
    setControls: async (_admin, body, deps) => {
      saved.push({ body, deps });
      return {
        controls: { purchasesPaused: body.purchasesPaused, autoPaused: false, pausedReason: body.reason ?? "Paused by operator" },
      };
    },
  };

  const ok = await read(
    await CONTROLS.PUT(
      jsonRequest("/api/ops/billing/controls", "PUT", {
        purchasesPaused: true,
        reason: "maintenance window",
      }),
      injected,
    ),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.cacheControl, "no-store");
  assert.equal(opsControlsResponse.safeParse(ok.body).success, true);
  assert.deepEqual(ok.body, {
    controls: {
      purchasesPaused: true,
      autoPaused: false,
      pausedReason: "maintenance window",
    },
  });
  assert.deepEqual(saved[0].body, {
    purchasesPaused: true,
    reason: "maintenance window",
  });
  assert.deepEqual(saved[0].deps.env, { SOME: "value" });

  for (const [label, payload] of [
    ["unknown field", { purchasesPaused: true, extra: 1 }],
    ["missing field", { reason: "x" }],
    ["wrong type", { purchasesPaused: "yes" }],
    ["blank reason", { purchasesPaused: true, reason: "   " }],
  ]) {
    const rejected = await read(
      await CONTROLS.PUT(
        jsonRequest("/api/ops/billing/controls", "PUT", payload),
        injected,
      ),
    );
    assert.equal(rejected.status, 400, label);
    assert.equal(rejected.body.code, "invalid_request", label);
  }

  const badJson = await read(
    await CONTROLS.PUT(jsonRequest("/api/ops/billing/controls", "PUT", "{not-json"), injected),
  );
  assert.equal(badJson.status, 400);
  assert.equal(badJson.body.code, "invalid_json");
});

test("POST /api/ops/billing/accounts/[accountId]/credits validates account id, delta and note", async () => {
  const granted = [];
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: {},
    grantCredits: async (_admin, input, deps) => {
      granted.push({ input, deps });
      return { available: 1250 };
    },
  };
  const params = { params: Promise.resolve({ accountId: ACCOUNT_ID }) };

  const ok = await read(
    await CREDITS.POST(
      jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/credits`, "POST", {
        delta: 250,
        note: "  goodwill credit  ",
      }),
      params,
      injected,
    ),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.cacheControl, "no-store");
  assert.deepEqual(ok.body, { available: 1250 });
  assert.equal(opsCreditsResponse.safeParse(ok.body).success, true);
  assert.deepEqual(granted[0].input, {
    accountId: ACCOUNT_ID,
    delta: 250,
    note: "goodwill credit",
  });

  for (const [label, payload] of [
    ["zero delta", { delta: 0, note: "enough chars" }],
    ["fractional delta", { delta: 1.5, note: "enough chars" }],
    ["delta too large", { delta: 2_000_000, note: "enough chars" }],
    ["short note", { delta: 10, note: "abcd" }],
    ["padded short note", { delta: 10, note: "  abcd  " }],
    ["unknown field", { delta: 10, note: "enough chars", reason: "x" }],
    ["missing note", { delta: 10 }],
  ]) {
    const rejected = await read(
      await CREDITS.POST(
        jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/credits`, "POST", payload),
        params,
        injected,
      ),
    );
    assert.equal(rejected.status, 400, label);
    assert.equal(rejected.body.code, "invalid_request", label);
  }
  assert.equal(granted.length, 1);

  const badId = await read(
    await CREDITS.POST(
      jsonRequest("/api/ops/billing/accounts/not-a-uuid/credits", "POST", {
        delta: 10,
        note: "enough chars",
      }),
      { params: Promise.resolve({ accountId: "not-a-uuid" }) },
      injected,
    ),
  );
  assert.equal(badId.status, 400);
  assert.equal(badId.body.code, "invalid_request");
  assert.equal(granted.length, 1);

  const notFound = await read(
    await CREDITS.POST(
      jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/credits`, "POST", {
        delta: 10,
        note: "enough chars",
      }),
      params,
      {
        getSupabaseAdmin: () => FAKE_ADMIN,
        grantCredits: async () => {
          const { AppError } = await import("../../shared/http/errors.ts");
          throw new AppError(404, "account_not_found", "Billing account not found.");
        },
      },
    ),
  );
  assert.equal(notFound.status, 404);
  assert.equal(notFound.body.code, "account_not_found");
});

test("PUT /api/ops/billing/accounts/[accountId]/comp validates status and optional numbers", async () => {
  const comped = [];
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: { BILLING_TRIAL_CAP_USD: "2" },
    setComp: async (_admin, input, deps) => {
      comped.push({ input, deps });
      return { account: EXAMPLE_ACCOUNT };
    },
  };
  const params = { params: Promise.resolve({ accountId: ACCOUNT_ID }) };

  const ok = await read(
    await COMP.PUT(
      jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/comp`, "PUT", {
        status: "comped",
        brands: 2,
        creditsPerMonth: 4000,
        note: " Pilot comp ",
      }),
      params,
      injected,
    ),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.cacheControl, "no-store");
  assert.deepEqual(ok.body, { account: EXAMPLE_ACCOUNT });
  assert.equal(opsAccountResponse.safeParse(ok.body).success, true);
  assert.deepEqual(comped[0].input, {
    accountId: ACCOUNT_ID,
    status: "comped",
    brands: 2,
    creditsPerMonth: 4000,
    note: "Pilot comp",
  });

  const minimal = await read(
    await COMP.PUT(
      jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/comp`, "PUT", {
        status: "exempt",
        note: "pilot",
      }),
      params,
      injected,
    ),
  );
  assert.equal(minimal.status, 200);
  assert.deepEqual(comped[1].input, {
    accountId: ACCOUNT_ID,
    status: "exempt",
    note: "pilot",
  });

  for (const [label, payload] of [
    ["bad status", { status: "active", note: "pilot" }],
    ["brands out of range", { status: "comped", brands: 0, note: "pilot" }],
    ["credits too large", { status: "comped", creditsPerMonth: 1_000_001, note: "pilot" }],
    ["missing note", { status: "comped" }],
    ["blank note", { status: "comped", note: "   " }],
    ["unknown field", { status: "comped", note: "pilot", extra: true }],
  ]) {
    const rejected = await read(
      await COMP.PUT(
        jsonRequest(`/api/ops/billing/accounts/${ACCOUNT_ID}/comp`, "PUT", payload),
        params,
        injected,
      ),
    );
    assert.equal(rejected.status, 400, label);
    assert.equal(rejected.body.code, "invalid_request", label);
  }
  assert.equal(comped.length, 2);

  const badId = await read(
    await COMP.PUT(
      jsonRequest("/api/ops/billing/accounts/nope/comp", "PUT", {
        status: "exempt",
        note: "pilot",
      }),
      { params: Promise.resolve({ accountId: "nope" }) },
      injected,
    ),
  );
  assert.equal(badId.status, 400);
  assert.equal(badId.body.code, "invalid_request");
});

test("POST /api/ops/billing/accounts/[accountId]/resync returns the refreshed account and maps errors", async () => {
  const resynced = [];
  const now = new Date("2026-12-21T10:00:00.000Z");
  const injected = {
    getSupabaseAdmin: () => FAKE_ADMIN,
    env: { RAZORPAY_KEY_ID: "rzp_test_EXAMPLE" },
    now,
    resyncAccount: async (_admin, input, deps) => {
      resynced.push({ input, deps });
      return { account: EXAMPLE_ACCOUNT };
    },
  };
  const params = { params: Promise.resolve({ accountId: ACCOUNT_ID }) };

  const ok = await read(
    await RESYNC.POST(
      new Request(`https://app.test/api/ops/billing/accounts/${ACCOUNT_ID}/resync`, {
        method: "POST",
      }),
      params,
      injected,
    ),
  );
  assert.equal(ok.status, 200);
  assert.equal(ok.cacheControl, "no-store");
  assert.deepEqual(ok.body, { account: EXAMPLE_ACCOUNT });
  assert.equal(opsAccountResponse.safeParse(ok.body).success, true);
  assert.deepEqual(resynced[0].input, { accountId: ACCOUNT_ID });
  assert.equal(resynced[0].deps.now, now);
  assert.deepEqual(resynced[0].deps.env, { RAZORPAY_KEY_ID: "rzp_test_EXAMPLE" });

  const badId = await read(
    await RESYNC.POST(
      new Request("https://app.test/api/ops/billing/accounts/bad/resync", { method: "POST" }),
      { params: Promise.resolve({ accountId: "bad" }) },
      injected,
    ),
  );
  assert.equal(badId.status, 400);
  assert.equal(badId.body.code, "invalid_request");

  const conflict = await read(
    await RESYNC.POST(
      new Request(`https://app.test/api/ops/billing/accounts/${ACCOUNT_ID}/resync`, {
        method: "POST",
      }),
      params,
      {
        getSupabaseAdmin: () => FAKE_ADMIN,
        resyncAccount: async () => {
          const { AppError } = await import("../../shared/http/errors.ts");
          throw new AppError(409, "no_subscription", "This account has no subscription to resync.");
        },
      },
    ),
  );
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.code, "no_subscription");

  const noAdmin = await read(
    await RESYNC.POST(
      new Request(`https://app.test/api/ops/billing/accounts/${ACCOUNT_ID}/resync`, {
        method: "POST",
      }),
      params,
      { getSupabaseAdmin: () => null, resyncAccount: async () => ({ account: EXAMPLE_ACCOUNT }) },
    ),
  );
  assert.equal(noAdmin.status, 503);
  assert.equal(noAdmin.body.code, "storage_unavailable");
});
