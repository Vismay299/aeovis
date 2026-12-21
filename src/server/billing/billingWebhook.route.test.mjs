/**
 * F30 §6.5 — `POST /api/billing/razorpay/webhook`: raw body, signature headers,
 * no customer auth, status passthrough, and the real HMAC handler wired to a
 * minimal event table.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { register } from "node:module";

register(new URL("../customerRoutes.test.hooks.mjs", import.meta.url));

const ROUTE = await import(
  new URL("../../app/api/billing/razorpay/webhook/route.ts", import.meta.url).href
);
const { AppError } = await import(new URL("../../shared/http/appError.ts", import.meta.url).href);
const { handleRazorpayWebhook } = await import(new URL("./webhook.ts", import.meta.url).href);

const ENV = {
  RAZORPAY_KEY_ID: "rzp_test_EXAMPLE_KEY",
  RAZORPAY_KEY_SECRET: "rzp_test_EXAMPLE_SECRET",
  RAZORPAY_WEBHOOK_SECRET: "whsec_EXAMPLE_NOT_A_REAL_SECRET",
};

function sign(body) {
  return createHmac("sha256", ENV.RAZORPAY_WEBHOOK_SECRET).update(body, "utf8").digest("hex");
}

function fakeEventAdmin() {
  const events = [];
  const admin = {
    from(table) {
      assert.equal(table, "billing_webhook_events");
      let op = "select";
      let payload = null;
      let selectCols = null;
      let mode = "many";
      const filters = [];
      const run = () => {
        const matches = (row) =>
          filters.every(([kind, column, value]) => {
            if (kind === "neq") return row[column] !== value;
            if (kind === "not_null") return row[column] !== null && row[column] !== undefined;
            return row[column] === value;
          });
        if (op === "select") {
          const rows = events.filter(matches).map((row) => ({ ...row }));
          if (mode === "maybe" || mode === "single") return { data: rows[0] ?? null, error: null };
          return { data: rows, error: null };
        }
        if (op === "insert") {
          if (events.some((row) => row.event_id === payload.event_id)) {
            return { data: null, error: { code: "23505", message: "duplicate" } };
          }
          events.push({
            ...payload,
            processed_at: payload.processed_at ?? null,
            last_error: payload.last_error ?? null,
            received_at: "2026-12-21T00:00:00.000Z",
          });
          return { data: selectCols ? { ...payload } : null, error: null };
        }
        for (const row of events) {
          if (matches(row)) Object.assign(row, payload);
        }
        return { data: null, error: null };
      };
      const b = {
        select(cols) {
          selectCols = cols ?? "*";
          return b;
        },
        insert(next) {
          op = "insert";
          payload = next;
          return b;
        },
        update(next) {
          op = "update";
          payload = next;
          return b;
        },
        eq(column, value) {
          filters.push(["eq", column, value]);
          return b;
        },
        neq(column, value) {
          filters.push(["neq", column, value]);
          return b;
        },
        not(column, operator, value) {
          if (operator !== "is" || value !== null) throw new Error(`unsupported not(${operator})`);
          filters.push(["not_null", column, null]);
          return b;
        },
        limit() {
          return b;
        },
        maybeSingle() {
          mode = "maybe";
          return Promise.resolve(run());
        },
        single() {
          mode = "single";
          return Promise.resolve(run());
        },
        then(resolve, reject) {
          return Promise.resolve(run()).then(resolve, reject);
        },
      };
      return b;
    },
  };
  return { admin, events };
}

async function read(response) {
  return {
    status: response.status,
    cacheControl: response.headers.get("cache-control"),
    contentType: response.headers.get("content-type"),
    body: await response.json(),
  };
}

test("webhook route reads the raw body and forwards signature headers and deps to the handler", async () => {
  const raw = '{\n  "event": "order.paid",\n  "payload": {}\n}';
  const calls = [];
  const customNow = new Date("2026-12-21T00:00:00.000Z");
  const fakeStore = { marker: "store" };
  const fakeRazorpay = { marker: "razorpay" };
  const sync = async () => ({ updated: 0 });
  const notify = { notifyPaymentFailed: async () => undefined };
  const admin = { marker: "admin" };
  const request = new Request("https://app.test/api/billing/razorpay/webhook", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-razorpay-signature": "sig-123",
      "x-razorpay-event-id": "evt_123",
    },
    body: raw,
  });
  const res = await read(
    await ROUTE.POST(request, {}, {
      getSupabaseAdmin: () => admin,
      env: ENV,
      razorpay: fakeRazorpay,
      store: fakeStore,
      now: () => customNow,
      syncSpendLimits: sync,
      notify,
      handleRazorpayWebhook: async (adminArg, args) => {
        calls.push({ adminArg, args });
        return { status: 201, body: { ok: true, custom: "passthrough" } };
      },
    })
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].adminArg, admin);
  assert.equal(calls[0].args.rawBody, raw, "the body reaches the handler byte-for-byte");
  assert.equal(calls[0].args.signature, "sig-123");
  assert.equal(calls[0].args.eventId, "evt_123");
  assert.equal(calls[0].args.env, ENV);
  assert.equal(calls[0].args.razorpay, fakeRazorpay);
  assert.equal(calls[0].args.store, fakeStore);
  assert.equal(calls[0].args.syncSpendLimits, sync);
  assert.equal(calls[0].args.notify, notify);
  assert.equal(calls[0].args.now(), customNow);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { ok: true, custom: "passthrough" });
  assert.equal(res.cacheControl, "no-store");
  assert.match(res.contentType, /application\/json/);
});

test("webhook route returns 401 on a bad signature without touching the database or customer auth", async () => {
  const { admin, events } = fakeEventAdmin();
  const body = '{"event":"order.paid","payload":{}}';
  const request = new Request("https://app.test/api/billing/razorpay/webhook", {
    method: "POST",
    headers: {
      "x-razorpay-signature": "0".repeat(64),
      "x-razorpay-event-id": "evt_bad",
    },
    body,
  });
  const res = await read(
    await ROUTE.POST(request, {}, {
      getSupabaseAdmin: () => admin,
      env: ENV,
      handleRazorpayWebhook,
      store: {},
      razorpay: {},
    })
  );
  assert.equal(res.status, 401);
  assert.equal(res.body.code, "invalid_signature");
  assert.equal(res.cacheControl, "no-store");
  assert.equal(events.length, 0, "a bad signature never reaches dedupe or the database");
});

test("webhook route runs the real handler for a validly signed event and dedupes the replay", async () => {
  const { admin, events } = fakeEventAdmin();
  const body = JSON.stringify({ event: "some.unknown.event", payload: {} });
  const deps = {
    getSupabaseAdmin: () => admin,
    env: ENV,
    handleRazorpayWebhook,
    store: {},
    razorpay: {},
    now: () => new Date("2026-12-21T00:00:00.000Z"),
  };
  const request = () =>
    new Request("https://app.test/api/billing/razorpay/webhook", {
      method: "POST",
      headers: {
        "x-razorpay-signature": sign(body),
        "x-razorpay-event-id": "evt_unknown",
      },
      body,
    });
  const first = await read(await ROUTE.POST(request(), {}, deps));
  assert.equal(first.status, 200);
  assert.deepEqual(first.body, { ignored: true });
  assert.equal(events.length, 1);
  assert.equal(events[0].event_id, "evt_unknown");
  assert.equal(events[0].processed_at, "2026-12-21T00:00:00.000Z");

  const second = await read(await ROUTE.POST(request(), {}, deps));
  assert.equal(second.status, 200);
  assert.deepEqual(second.body, { ok: true, duplicate: true });
  assert.equal(events.length, 1);
});

test("webhook route returns 500 when storage is unavailable", async () => {
  let handlerCalls = 0;
  const res = await read(
    await ROUTE.POST(
      new Request("https://app.test/api/billing/razorpay/webhook", {
        method: "POST",
        body: "{}",
      }),
      {},
      {
        getSupabaseAdmin: () => null,
        handleRazorpayWebhook: async () => {
          handlerCalls += 1;
          return { status: 200, body: { ok: true } };
        },
      }
    )
  );
  assert.equal(res.status, 500);
  assert.equal(res.body.code, "webhook_failed");
  assert.equal(res.cacheControl, "no-store");
  assert.equal(handlerCalls, 0);
});

test("webhook route turns an unhandled handler throw into 500 with code-only logging", async () => {
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.map(String).join(" "));
  let res;
  try {
    res = await read(
      await ROUTE.POST(
        new Request("https://app.test/api/billing/razorpay/webhook", {
          method: "POST",
          body: '{"event":"order.paid"}',
        }),
        {},
        {
          getSupabaseAdmin: () => ({}),
          env: ENV,
          handleRazorpayWebhook: async () => {
            throw new AppError(503, "billing_unavailable", "Billing is temporarily unavailable.");
          },
        }
      )
    );
  } finally {
    console.error = original;
  }
  assert.equal(res.status, 500);
  assert.equal(res.body.code, "webhook_failed");
  assert.equal(logs.length, 1);
  assert.match(logs[0], /billing_unavailable/);
  assert.ok(!logs[0].includes("order.paid"), "the webhook body is never logged");
});

test("webhook route returns 500 when the request body cannot be read", async () => {
  const fakeRequest = {
    method: "POST",
    headers: new Headers(),
    async text() {
      throw new Error("stream closed");
    },
  };
  const res = await read(
    await ROUTE.POST(fakeRequest, {}, {
      getSupabaseAdmin: () => ({}),
      handleRazorpayWebhook: async () => ({ status: 200, body: { ok: true } }),
    })
  );
  assert.equal(res.status, 500);
  assert.equal(res.body.code, "webhook_failed");
  assert.equal(res.cacheControl, "no-store");
});
