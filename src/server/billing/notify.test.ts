import test from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  billingPeriodWindow,
  notifyCreditsLow,
  notifyFloatLow,
  notifyPaymentFailed,
  notifyRenewalDue,
  renewalDueAmount,
} from "./notify.ts";
import type { AccountStore, BillingAccount } from "./accounts.ts";
import type { EnqueueEmailInput } from "../email/outbox.ts";
import type { EmailConfig } from "../email/config.ts";
import { readEmailConfig } from "../email/config.ts";
import { TEMPLATE_CATEGORY, type TransactionalTemplate } from "../email/types.ts";
import {
  TEMPLATE_KEYS,
  buildBillingCreditsLowData,
  buildBillingFloatLowData,
  buildBillingPaymentFailedData,
  buildBillingRenewalDueData,
  validateTemplateData,
} from "../email/templates.ts";
import { AppError } from "../../shared/http/errors.ts";

const admin = {} as SupabaseClient;

function baseAccount(over: Partial<BillingAccount> = {}): BillingAccount {
  return {
    id: "acc-1",
    ownerUserId: "owner-1",
    status: "active",
    billingMode: "subscription",
    currency: "USD",
    interval: "month",
    brands: 1,
    creditsPerMonth: 1000,
    priceMinor: 5000,
    taxMinor: 0,
    currentPeriodStart: "2026-12-01T00:00:00.000Z",
    currentPeriodEnd: "2027-01-01T00:00:00.000Z",
    nextGrantAt: null,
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
    compNote: null,
    creditsLowNotifiedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}

function emailConfig(): EmailConfig {
  return {
    apiKey: null,
    productUpdatesListId: null,
    templateIds: {
      scan_finished: null,
      schedule_skipped: null,
      spend_cap_reached: null,
      billing_payment_failed: "tmpl-payment-failed",
      billing_credits_low: "tmpl-credits-low",
      billing_renewal_due: "tmpl-renewal-due",
      billing_float_low: "tmpl-float-low",
    },
    linkSecret: null,
    appUrl: "https://app.test/",
  };
}

function fakeStore(account: BillingAccount | null, available = 0) {
  let current = account;
  const updates: Array<Record<string, unknown>> = [];
  let balanceCalls = 0;
  const store = {
    async get(id: string) {
      return current && current.id === id ? current : null;
    },
    async balance() {
      balanceCalls += 1;
      return {
        available,
        held: 0,
        planRemaining: available,
        topupRemaining: 0,
        nextExpiry: null,
      };
    },
    async update(id: string, patch: Record<string, unknown>) {
      updates.push({ id, ...patch });
      if (current && current.id === id && typeof patch.credits_low_notified_at === "string") {
        current = { ...current, creditsLowNotifiedAt: patch.credits_low_notified_at };
      }
    },
  };
  return {
    store: store as unknown as AccountStore,
    updates,
    balanceCalls: () => balanceCalls,
    current: () => current,
  };
}

function captureEnqueue() {
  const rows: EnqueueEmailInput[] = [];
  const enqueue = async (_admin: SupabaseClient, row: EnqueueEmailInput) => {
    rows.push(row);
    return { created: true };
  };
  return { rows, enqueue: enqueue as unknown as typeof import("../email/outbox.ts").enqueueEmail };
}

test("notifyPaymentFailed sends the owner retrying and halted notices with distinct keys", async () => {
  const { store } = fakeStore(
    baseAccount({
      brands: 2,
      creditsPerMonth: 2000,
      priceMinor: 8300,
      currentPeriodStart: "2026-12-01T00:00:00.000Z",
    }),
  );
  const { rows, enqueue } = captureEnqueue();
  const now = new Date("2026-12-21T10:00:00.000Z");

  await notifyPaymentFailed(admin, "acc-1", "retrying", {}, {
    store,
    enqueue,
    config: emailConfig(),
    now,
  });
  await notifyPaymentFailed(admin, "acc-1", "halted", {}, {
    store,
    enqueue,
    config: emailConfig(),
    now,
  });

  assert.equal(rows.length, 2);
  assert.equal(rows[0].template, "billing_payment_failed");
  assert.equal(rows[0].kind, "transactional");
  assert.equal(rows[0].userId, "owner-1");
  assert.equal(rows[0].brandKey, null);
  assert.equal(rows[0].dedupeKey, "billing:billing_payment_failed:acc-1:2026-12-01:retrying");
  assert.equal(rows[0].data?.stage, "retrying");
  assert.match(String(rows[0].data?.planLabel), /2 brands/);
  assert.match(String(rows[0].data?.planLabel), /\$83/);
  assert.equal(rows[0].data?.actionUrl, "https://app.test/portal/settings/billing");
  assert.equal(rows[1].data?.stage, "halted");
  assert.equal(rows[1].dedupeKey, "billing:billing_payment_failed:acc-1:2026-12-01:halted");
  validateTemplateData("billing_payment_failed", rows[1].data);
});

test("notifyPaymentFailed is a no-op for an unknown account", async () => {
  const { store } = fakeStore(null);
  const { rows, enqueue } = captureEnqueue();
  await notifyPaymentFailed(admin, "missing", "halted", {}, {
    store,
    enqueue,
    config: emailConfig(),
  });
  assert.equal(rows.length, 0);
});

test("notifyCreditsLow notifies below 10% once per period and records credits_low_notified_at", async () => {
  const now = new Date("2026-12-21T10:00:00.000Z");
  const { store, updates, current } = fakeStore(baseAccount(), 99);
  const { rows, enqueue } = captureEnqueue();

  await notifyCreditsLow(admin, "acc-1", {}, {
    store,
    enqueue,
    config: emailConfig(),
    now,
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].template, "billing_credits_low");
  assert.equal(rows[0].userId, "owner-1");
  assert.equal(rows[0].dedupeKey, "billing:billing_credits_low:acc-1:2026-12-01");
  assert.deepEqual(rows[0].data, {
    available: "99",
    actionUrl: "https://app.test/portal/settings/billing",
  });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].credits_low_notified_at, now.toISOString());
  assert.equal(current()?.creditsLowNotifiedAt, now.toISOString());

  // Already notified this period: no second email and no balance read.
  const second = captureEnqueue();
  const before = second.rows.length;
  await notifyCreditsLow(admin, "acc-1", {}, {
    store,
    enqueue: second.enqueue,
    config: emailConfig(),
    now: new Date("2026-12-22T10:00:00.000Z"),
  });
  assert.equal(second.rows.length, before);

  // A new period makes the account eligible again.
  const nextPeriod = fakeStore(
    baseAccount({
      creditsLowNotifiedAt: "2026-12-21T10:00:00.000Z",
      currentPeriodStart: "2027-01-01T00:00:00.000Z",
    }),
    10,
  );
  const third = captureEnqueue();
  await notifyCreditsLow(admin, "acc-1", {}, {
    store: nextPeriod.store,
    enqueue: third.enqueue,
    config: emailConfig(),
    now: new Date("2027-01-02T10:00:00.000Z"),
  });
  assert.equal(third.rows.length, 1);
  assert.equal(
    third.rows[0].dedupeKey,
    "billing:billing_credits_low:acc-1:2027-01-01",
  );
});

test("notifyCreditsLow skips at exactly 10% and for accounts without monthly credits", async () => {
  const now = new Date("2026-12-21T10:00:00.000Z");
  const atTen = fakeStore(baseAccount(), 100);
  const first = captureEnqueue();
  await notifyCreditsLow(admin, "acc-1", {}, {
    store: atTen.store,
    enqueue: first.enqueue,
    config: emailConfig(),
    now,
  });
  assert.equal(first.rows.length, 0);

  const zeroCredits = fakeStore(baseAccount({ creditsPerMonth: 0 }), 0);
  const second = captureEnqueue();
  await notifyCreditsLow(admin, "acc-1", {}, {
    store: zeroCredits.store,
    enqueue: second.enqueue,
    config: emailConfig(),
    now,
  });
  assert.equal(second.rows.length, 0);

  const halted = fakeStore(baseAccount({ status: "halted" }), 0);
  const third = captureEnqueue();
  await notifyCreditsLow(admin, "acc-1", {}, {
    store: halted.store,
    enqueue: third.enqueue,
    config: emailConfig(),
    now,
  });
  assert.equal(third.rows.length, 0);
});

test("notifyRenewalDue sends amount, due date and payment link to the owner", async () => {
  const { store } = fakeStore(
    baseAccount({
      currency: "INR",
      priceMinor: 103840,
      taxMinor: 15840,
      currentPeriodEnd: "2027-01-21T00:00:00.000Z",
    }),
  );
  const { rows, enqueue } = captureEnqueue();
  await notifyRenewalDue(admin, "acc-1", "https://rzp.io/i/example", {}, {
    store,
    enqueue,
    config: emailConfig(),
    now: new Date("2027-01-15T00:00:00.000Z"),
  });

  assert.equal(rows.length, 1);
  assert.equal(rows[0].template, "billing_renewal_due");
  assert.equal(rows[0].userId, "owner-1");
  assert.equal(
    rows[0].dedupeKey,
    "billing:billing_renewal_due:acc-1:2027-01-21T00:00:00.000Z",
  );
  assert.equal(rows[0].data?.payUrl, "https://rzp.io/i/example");
  assert.equal(rows[0].data?.dueDate, "21 Jan 2027");
  assert.match(String(rows[0].data?.amount), /1,038\.40/);
  validateTemplateData("billing_renewal_due", rows[0].data);
});

test("renewalDueAmount prices pending changes and uses the stored price otherwise", () => {
  const noPending = baseAccount({ priceMinor: 4500 });
  assert.equal(renewalDueAmount(noPending, {}).amountMinor, 4500);

  const pending = baseAccount({
    brands: 2,
    creditsPerMonth: 2000,
    priceMinor: 8300,
    pendingBrands: 1,
    pendingCredits: 1000,
  });
  const due = renewalDueAmount(pending, {});
  assert.equal(due.amountMinor, 5000);
  assert.equal(due.brands, 1);
  assert.equal(due.credits, 1000);
  assert.equal(due.currency, "USD");
});

test("notifyFloatLow skips without BILLING_ALERT_USER_ID and alerts each low pool once per 6h bucket", async () => {
  const skipped = captureEnqueue();
  await notifyFloatLow(
    admin,
    {
      pools: [{ provider: "dataforseo", headroomUsd: -5 }],
      minHeadroomUsd: 25,
    },
    {},
    { enqueue: skipped.enqueue, config: emailConfig(), now: new Date("2026-12-21T10:00:00.000Z") },
  );
  assert.equal(skipped.rows.length, 0);

  const { rows, enqueue } = captureEnqueue();
  const summary = {
    pools: [
      { provider: "dataforseo", headroomUsd: -5, status: "short" },
      { provider: "openrouter", headroomUsd: 100, status: "ok" },
      { provider: "dataforseo", headroomUsd: 25, status: "low" },
    ],
    minHeadroomUsd: 25,
  };
  const env = { BILLING_ALERT_USER_ID: "operator-user-1" };
  const now = new Date("2026-12-21T10:00:00.000Z");
  let alertRow: { state: string | null; lastSentAt: string | null } | null = null;
  const alertWrites: Array<Record<string, string>> = [];
  const alertDeps = {
    readAlert: async () => alertRow,
    writeAlert: async (_admin: SupabaseClient, input: Record<string, string>) => {
      alertWrites.push(input);
      alertRow = { state: input.state, lastSentAt: input.lastSentAt };
    },
  };
  await notifyFloatLow(admin, summary, env, {
    enqueue,
    config: emailConfig(),
    now,
    ...alertDeps,
  });
  assert.equal(rows.length, 1);
  assert.equal(alertWrites.length, 1);
  assert.deepEqual(alertWrites[0], {
    alertKey: "billing_float_low:dataforseo",
    state: "short",
    lastSentAt: now.toISOString(),
  });
  assert.equal(rows[0].template, "billing_float_low");
  assert.equal(rows[0].kind, "transactional");
  assert.equal(rows[0].userId, "operator-user-1");
  assert.equal(rows[0].brandKey, null);
  assert.deepEqual(rows[0].data, {
    provider: "DataForSEO",
    headroom: "-$5.00",
  });
  const bucket = String(Math.floor(now.getTime() / (6 * 60 * 60 * 1000)));
  assert.equal(rows[0].dedupeKey, `billing:billing_float_low:dataforseo:${bucket}`);

  // Within 6 hours (even crossing a bucket boundary) the alert is suppressed.
  await notifyFloatLow(admin, summary, env, {
    enqueue,
    config: emailConfig(),
    now: new Date("2026-12-21T13:00:00.000Z"),
    ...alertDeps,
  });
  assert.equal(rows.length, 1);

  // After 6 hours it may send again in a fresh bucket.
  await notifyFloatLow(admin, summary, env, {
    enqueue,
    config: emailConfig(),
    now: new Date("2026-12-21T16:30:00.000Z"),
    ...alertDeps,
  });
  assert.equal(rows.length, 2);
  assert.equal(alertWrites.length, 2);
  assert.notEqual(rows[1].dedupeKey, rows[0].dedupeKey);
});

test("billing templates are registered, categorized billing, and validated", () => {
  const templates: TransactionalTemplate[] = [
    "billing_payment_failed",
    "billing_credits_low",
    "billing_renewal_due",
    "billing_float_low",
  ];
  for (const template of templates) {
    assert.equal(TEMPLATE_CATEGORY[template], "billing");
    assert.ok(Array.isArray(TEMPLATE_KEYS[template]));
  }

  const config = readEmailConfig({
    LOOPS_TX_BILLING_PAYMENT_FAILED_ID: " t1 ",
    LOOPS_TX_BILLING_CREDITS_LOW_ID: "t2",
    LOOPS_TX_BILLING_RENEWAL_DUE_ID: "t3",
    LOOPS_TX_BILLING_FLOAT_LOW_ID: "t4",
  });
  assert.equal(config.templateIds.billing_payment_failed, "t1");
  assert.equal(config.templateIds.billing_credits_low, "t2");
  assert.equal(config.templateIds.billing_renewal_due, "t3");
  assert.equal(config.templateIds.billing_float_low, "t4");

  const payment = buildBillingPaymentFailedData(
    { stage: "halted", planLabel: "1 brand · 1,000 credits a month" },
    { appUrl: "https://app.test" },
  );
  assert.deepEqual(Object.keys(payment).sort(), [...TEMPLATE_KEYS.billing_payment_failed].sort());
  validateTemplateData("billing_payment_failed", payment);

  const credits = buildBillingCreditsLowData({ available: 42 }, { appUrl: "https://app.test" });
  assert.deepEqual(Object.keys(credits).sort(), [...TEMPLATE_KEYS.billing_credits_low].sort());
  validateTemplateData("billing_credits_low", credits);

  const renewal = buildBillingRenewalDueData(
    { amount: "$50", dueDate: "2027-01-21T00:00:00.000Z" },
    { appUrl: "https://app.test", payUrl: "https://rzp.io/i/example" },
  );
  assert.deepEqual(Object.keys(renewal).sort(), [...TEMPLATE_KEYS.billing_renewal_due].sort());
  validateTemplateData("billing_renewal_due", renewal);

  const floatLow = buildBillingFloatLowData(
    { provider: "openrouter", headroom: 12.5 },
    { appUrl: "https://app.test" },
  );
  assert.equal(floatLow.provider, "OpenRouter");
  assert.equal(floatLow.headroom, "$12.50");
  validateTemplateData("billing_float_low", floatLow);

  assert.throws(
    () =>
      validateTemplateData("billing_float_low", {
        provider: "DataForSEO",
        headroom: "not money",
      }),
    (err: unknown) => {
      assert.ok(err instanceof AppError);
      assert.equal(err.code, "email_data_invalid");
      return true;
    },
  );
});

test("billingPeriodWindow falls back to the UTC month when a period start is absent", () => {
  const window = billingPeriodWindow(
    { currentPeriodStart: null },
    new Date("2026-12-21T10:00:00.000Z"),
  );
  assert.equal(window.key, "2026-12");
  assert.equal(window.startMs, Date.UTC(2026, 11, 1));
});
