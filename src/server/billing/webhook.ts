// F30 §6.2 / AC-18..21 — Razorpay webhook: raw-body signature check, event
// dedupe, and the event handlers that apply payments and move account state.

import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/appError.ts";
import type { AccountStore } from "./accounts.ts";
import {
  applyCapturedPayment,
  findOrderRowById,
  findOrderRowByPaymentLinkId,
  findOrderRowByProviderId,
  findSubscriptionRow,
  findSubscriptionRowById,
  isLiveSubscriptionStatus,
  listSubscriptionRows,
  notifyPaymentFailedFor,
  resolveAccountStore,
  resolveNow,
  subscriptionPatchFromEntity,
  syncSpendLimitsFor,
  updateSubscriptionRow,
  type BillingNotifyDeps,
  type NowInput,
  type SyncSpendLimitsFn,
} from "./lifecycle.ts";
import { razorpayConfig } from "./razorpay/config.ts";
import {
  createRazorpayClient,
  type RazorpayClient,
  type RzpPayment,
  type RzpSubscription,
} from "./razorpay/client.ts";
import { verifyWebhookSignature } from "./razorpay/signature.ts";

export type RazorpayWebhookDeps = {
  razorpay?: RazorpayClient;
  store?: AccountStore;
  now?: NowInput;
  syncSpendLimits?: SyncSpendLimitsFn;
  notify?: BillingNotifyDeps;
};

type WebhookOutcome = { status: number; body: Record<string, unknown> };

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function payloadEntity<T>(payload: Record<string, unknown>, key: string): T | null {
  const section = payload[key];
  if (!section || typeof section !== "object") return null;
  const entity = (section as Record<string, unknown>).entity;
  return entity && typeof entity === "object" ? (entity as T) : null;
}

function ignored(): WebhookOutcome {
  return { status: 200, body: { ignored: true } };
}

function ok(): WebhookOutcome {
  return { status: 200, body: { ok: true } };
}

function eventErrorCode(err: unknown): string {
  if (err instanceof AppError) return err.code;
  if (err instanceof Error) return err.name;
  return "error";
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: unknown }).code === "23505";
}

async function bumpAttempts(admin: SupabaseClient, eventId: string): Promise<boolean> {
  const { data, error } = await admin
    .from("billing_webhook_events")
    .select("attempts")
    .eq("event_id", eventId)
    .maybeSingle();
  if (error) return false;
  const row = data as { attempts?: unknown } | null;
  const attempts = typeof row?.attempts === "number" ? row.attempts : 1;
  const updated = await admin
    .from("billing_webhook_events")
    .update({ attempts: attempts + 1 })
    .eq("event_id", eventId);
  return !updated.error;
}

type ProcessContext = {
  admin: SupabaseClient;
  env: Record<string, string | undefined>;
  client: RazorpayClient;
  store: AccountStore;
  now: Date;
  syncSpendLimits?: SyncSpendLimitsFn;
  notify?: BillingNotifyDeps;
};

async function updateReplacementOldSubscription(
  ctx: ProcessContext,
  row: { replacesId: string | null }
): Promise<void> {
  if (!row.replacesId) return;
  const replaced = await findSubscriptionRowById(ctx.admin, row.replacesId);
  if (!replaced || replaced.cancelAtCycleEnd) return;
  await ctx.client.cancelSubscription(replaced.providerSubscriptionId, {
    cancel_at_cycle_end: 1,
  });
  await updateSubscriptionRow(ctx.admin, replaced.id, { cancel_at_cycle_end: true });
}

// A subscription replaced by a live replacement (UPI / e-mandate plan change)
// still exists at Razorpay until its cycle ends. Its state events must not move
// the account: the replacement is the account's current subscription
// (review F30-R2-F3).
async function isSuperseded(ctx: ProcessContext, row: { id: string; accountId: string }): Promise<boolean> {
  const all = await listSubscriptionRows(ctx.admin, row.accountId);
  return all.some(
    (candidate) =>
      candidate.id !== row.id &&
      candidate.replacesId === row.id &&
      isLiveSubscriptionStatus(candidate.status)
  );
}

async function handleSubscriptionLifecycle(
  eventName: string,
  subscription: RzpSubscription | null,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  if (!subscription || typeof subscription.id !== "string" || subscription.id.length === 0) {
    return ignored();
  }
  const row = await findSubscriptionRow(ctx.admin, subscription.id);
  if (!row) return ignored();

  const patch = subscriptionPatchFromEntity(subscription, null);
  await updateSubscriptionRow(ctx.admin, row.id, patch);

  if (eventName === "subscription.authenticated" || eventName === "subscription.activated") {
    await updateReplacementOldSubscription(ctx, row);
    return ok();
  }

  if (eventName === "subscription.resumed") {
    if (await isSuperseded(ctx, row)) return ok();
    const account = await ctx.store.get(row.accountId);
    if (account && (account.status === "halted" || account.status === "past_due")) {
      await ctx.store.update(row.accountId, { status: "active" });
      await syncSpendLimitsFor(ctx.admin, row.accountId, ctx.env, ctx.syncSpendLimits);
    }
    return ok();
  }

  return ok();
}

async function handleSubscriptionPendingOrHalted(
  stage: "pending" | "halted",
  subscription: RzpSubscription | null,
  payment: RzpPayment | null,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  if (!subscription || typeof subscription.id !== "string" || subscription.id.length === 0) {
    return ignored();
  }
  const row = await findSubscriptionRow(ctx.admin, subscription.id);
  if (!row) return ignored();
  const patch = subscriptionPatchFromEntity(subscription, payment);
  if (stage === "pending") patch.status = "pending";
  if (stage === "halted") patch.status = "halted";
  await updateSubscriptionRow(ctx.admin, row.id, patch);
  if (await isSuperseded(ctx, row)) return ok();

  const account = await ctx.store.get(row.accountId);
  if (account && account.status !== "exempt" && account.status !== "cancelled") {
    if (stage === "pending") {
      if (account.status === "active" || account.status === "past_due" || account.status === "trial") {
        await ctx.store.update(row.accountId, { status: "past_due" });
      }
    } else if (account.status !== "halted") {
      await ctx.store.update(row.accountId, { status: "halted" });
    }
  }
  await syncSpendLimitsFor(ctx.admin, row.accountId, ctx.env, ctx.syncSpendLimits);
  if (account && account.status !== "exempt" && account.status !== "cancelled") {
    await notifyPaymentFailedFor(
      ctx.admin,
      row.accountId,
      stage === "pending" ? "retrying" : "halted",
      ctx.env,
      ctx.notify?.notifyPaymentFailed
    );
  }
  return ok();
}

async function handleSubscriptionEnded(
  subscription: RzpSubscription | null,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  if (!subscription || typeof subscription.id !== "string" || subscription.id.length === 0) {
    return ignored();
  }
  const row = await findSubscriptionRow(ctx.admin, subscription.id);
  if (!row) return ignored();
  const patch = subscriptionPatchFromEntity(subscription, null);
  await updateSubscriptionRow(ctx.admin, row.id, patch);

  const all = await listSubscriptionRows(ctx.admin, row.accountId);
  const others = all.filter(
    (candidate) => candidate.id !== row.id && isLiveSubscriptionStatus(candidate.status)
  );
  const account = await ctx.store.get(row.accountId);
  if (!account) return ok();

  if (account.reauthSubscriptionId === subscription.id) {
    await ctx.store.update(row.accountId, { reauth_subscription_id: null });
  }
  if (others.length === 0 && account.status !== "exempt" && account.status !== "comped") {
    await ctx.store.update(row.accountId, { status: "cancelled" });
    await syncSpendLimitsFor(ctx.admin, row.accountId, ctx.env, ctx.syncSpendLimits);
  }
  return ok();
}

async function handlePaymentFailed(
  payment: RzpPayment | null,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  if (!payment || typeof payment.id !== "string" || payment.id.length === 0) return ignored();
  let accountId: string | null = null;
  let orderId: string | null = null;
  let subscriptionId: string | null = null;
  let kind: "subscription_charge" | "order" = "order";
  let currency = payment.currency === "INR" || payment.currency === "USD" ? payment.currency : "INR";

  if (typeof payment.subscription_id === "string" && payment.subscription_id.length > 0) {
    const row = await findSubscriptionRow(ctx.admin, payment.subscription_id);
    if (!row) return ignored();
    accountId = row.accountId;
    subscriptionId = row.id;
    kind = "subscription_charge";
    currency = row.currency;
  } else if (typeof payment.order_id === "string" && payment.order_id.length > 0) {
    const order = await findOrderRowByProviderId(ctx.admin, payment.order_id);
    if (!order) return ignored();
    accountId = order.accountId;
    orderId = order.id;
    kind = "order";
    currency = order.currency;
  } else {
    return ignored();
  }

  const inserted = await ctx.admin.from("billing_payments").insert({
    account_id: accountId,
    provider_payment_id: payment.id,
    order_id: orderId,
    subscription_id: subscriptionId,
    kind,
    amount_minor: typeof payment.amount === "number" && payment.amount >= 0 ? payment.amount : 0,
    tax_minor: 0,
    currency,
    status: "failed",
    method: payment.method ?? null,
  });
  if (inserted.error && !isUniqueViolation(inserted.error)) {
    throw new AppError(
      503,
      "billing_unavailable",
      "Billing is temporarily unavailable. Please try again."
    );
  }
  return ok();
}

async function handleRefundProcessed(
  payload: Record<string, unknown>,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  const refund = payloadEntity<{ payment_id?: string }>(payload, "refund");
  const payment = payloadEntity<RzpPayment>(payload, "payment");
  const paymentId = payment?.id ?? refund?.payment_id ?? null;
  if (!paymentId) return ignored();
  const existing = await ctx.admin
    .from("billing_payments")
    .select("id")
    .eq("provider_payment_id", paymentId)
    .maybeSingle();
  if (existing.error) {
    throw new AppError(
      503,
      "billing_unavailable",
      "Billing is temporarily unavailable. Please try again."
    );
  }
  if (!existing.data) return ignored();
  const updated = await ctx.admin
    .from("billing_payments")
    .update({ status: "refunded" })
    .eq("provider_payment_id", paymentId);
  if (updated.error) {
    throw new AppError(
      503,
      "billing_unavailable",
      "Billing is temporarily unavailable. Please try again."
    );
  }
  return ok();
}

async function processEvent(
  eventName: string,
  event: Record<string, unknown>,
  ctx: ProcessContext
): Promise<WebhookOutcome> {
  const payload =
    event.payload !== null && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : {};

  if (eventName === "subscription.charged") {
    const subscription = payloadEntity<RzpSubscription>(payload, "subscription");
    const payment = payloadEntity<RzpPayment>(payload, "payment");
    if (!subscription?.id || !payment?.id) return ignored();
    const row = await findSubscriptionRow(ctx.admin, subscription.id);
    if (!row) return ignored();
    if (payment.subscription_id && payment.subscription_id !== subscription.id) {
      throw new AppError(409, "payment_mismatch", "The payment does not match this subscription.");
    }
    await applyCapturedPayment(ctx.admin, {
      accountId: row.accountId,
      payment: payment.subscription_id ? payment : { ...payment, subscription_id: subscription.id },
      subscription,
      env: ctx.env,
      razorpay: ctx.client,
      store: ctx.store,
      now: ctx.now,
      syncSpendLimits: ctx.syncSpendLimits,
    });
    return ok();
  }

  if (
    eventName === "subscription.authenticated" ||
    eventName === "subscription.activated" ||
    eventName === "subscription.updated" ||
    eventName === "subscription.resumed" ||
    eventName === "subscription.paused"
  ) {
    return handleSubscriptionLifecycle(
      eventName,
      payloadEntity<RzpSubscription>(payload, "subscription"),
      ctx
    );
  }

  if (eventName === "subscription.pending") {
    return handleSubscriptionPendingOrHalted(
      "pending",
      payloadEntity<RzpSubscription>(payload, "subscription"),
      payloadEntity<RzpPayment>(payload, "payment"),
      ctx
    );
  }

  if (eventName === "subscription.halted") {
    return handleSubscriptionPendingOrHalted(
      "halted",
      payloadEntity<RzpSubscription>(payload, "subscription"),
      null,
      ctx
    );
  }

  if (
    eventName === "subscription.cancelled" ||
    eventName === "subscription.completed" ||
    eventName === "subscription.expired"
  ) {
    return handleSubscriptionEnded(payloadEntity<RzpSubscription>(payload, "subscription"), ctx);
  }

  if (eventName === "order.paid") {
    const orderEntity = payloadEntity<{ id?: string }>(payload, "order");
    const payment = payloadEntity<RzpPayment>(payload, "payment");
    if (!orderEntity?.id || !payment?.id) return ignored();
    const order = await findOrderRowByProviderId(ctx.admin, orderEntity.id);
    if (!order) return ignored();
    await applyCapturedPayment(ctx.admin, {
      accountId: order.accountId,
      payment: payment.order_id ? payment : { ...payment, order_id: orderEntity.id },
      orderId: order.id,
      env: ctx.env,
      razorpay: ctx.client,
      store: ctx.store,
      now: ctx.now,
      syncSpendLimits: ctx.syncSpendLimits,
    });
    return ok();
  }

  if (eventName === "payment.captured") {
    const payment = payloadEntity<RzpPayment>(payload, "payment");
    if (!payment?.id) return ignored();
    if (typeof payment.subscription_id === "string" && payment.subscription_id.length > 0) {
      const row = await findSubscriptionRow(ctx.admin, payment.subscription_id);
      if (!row) return ignored();
      await applyCapturedPayment(ctx.admin, {
        accountId: row.accountId,
        payment,
        env: ctx.env,
        razorpay: ctx.client,
        store: ctx.store,
        now: ctx.now,
        syncSpendLimits: ctx.syncSpendLimits,
      });
      return ok();
    }
    if (typeof payment.order_id === "string" && payment.order_id.length > 0) {
      const order = await findOrderRowByProviderId(ctx.admin, payment.order_id);
      if (!order) return ignored();
      await applyCapturedPayment(ctx.admin, {
        accountId: order.accountId,
        payment,
        orderId: order.id,
        env: ctx.env,
        razorpay: ctx.client,
        store: ctx.store,
        now: ctx.now,
        syncSpendLimits: ctx.syncSpendLimits,
      });
      return ok();
    }
    const noteOrderId = payment.notes?.order_id;
    if (typeof noteOrderId === "string" && noteOrderId.length > 0) {
      const order = await findOrderRowById(ctx.admin, noteOrderId);
      if (!order) return ignored();
      await applyCapturedPayment(ctx.admin, {
        accountId: order.accountId,
        payment,
        orderId: order.id,
        env: ctx.env,
        razorpay: ctx.client,
        store: ctx.store,
        now: ctx.now,
        syncSpendLimits: ctx.syncSpendLimits,
      });
      return ok();
    }
    return ignored();
  }

  if (eventName === "payment_link.paid") {
    const link = payloadEntity<{ id?: string; reference_id?: string | null }>(payload, "payment_link");
    const payment = payloadEntity<RzpPayment>(payload, "payment");
    if (!link?.id || !payment?.id) return ignored();
    let order = await findOrderRowByPaymentLinkId(ctx.admin, link.id);
    if (!order && typeof link.reference_id === "string" && link.reference_id.length > 0) {
      order = await findOrderRowById(ctx.admin, link.reference_id);
    }
    if (!order) return ignored();
    await applyCapturedPayment(ctx.admin, {
      accountId: order.accountId,
      payment,
      orderId: order.id,
      env: ctx.env,
      razorpay: ctx.client,
      store: ctx.store,
      now: ctx.now,
      syncSpendLimits: ctx.syncSpendLimits,
    });
    return ok();
  }

  if (eventName === "payment.failed") {
    return handlePaymentFailed(payloadEntity<RzpPayment>(payload, "payment"), ctx);
  }

  if (eventName === "refund.processed") {
    return handleRefundProcessed(payload, ctx);
  }

  return ignored();
}

export async function handleRazorpayWebhook(
  admin: SupabaseClient,
  i: {
    rawBody: string;
    signature: string | null;
    eventId: string | null;
    env: Record<string, string | undefined>;
  } & RazorpayWebhookDeps
): Promise<WebhookOutcome> {
  const cfg = razorpayConfig(i.env);
  if (!cfg || !verifyWebhookSignature(i.rawBody, i.signature, cfg.webhookSecret)) {
    return {
      status: 401,
      body: { error: "Invalid webhook signature.", code: "invalid_signature" },
    };
  }

  let event: Record<string, unknown>;
  try {
    const parsed = JSON.parse(i.rawBody) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {
        status: 400,
        body: { error: "Invalid webhook payload.", code: "invalid_json" },
      };
    }
    event = parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof SyntaxError) {
      return {
        status: 400,
        body: { error: "Invalid webhook payload.", code: "invalid_json" },
      };
    }
    throw err;
  }

  const payloadSha = sha256Hex(i.rawBody);
  const headerId = typeof i.eventId === "string" ? i.eventId.trim() : "";
  const eventId = headerId.length > 0 && headerId.length <= 200 ? headerId : payloadSha;
  const rawEventName = typeof event.event === "string" ? event.event.trim() : "";
  const eventName = rawEventName.length > 0 ? rawEventName.slice(0, 100) : "unknown";
  const now = resolveNow(i.now);

  // Dedupe on x-razorpay-event-id. A processed event is a 200 duplicate; an
  // earlier failed attempt is retried and its attempts count incremented.
  try {
    // The event-id header is not covered by the signature, so a captured,
    // validly signed body could be replayed under a fresh id. Genuine events
    // never share a byte-identical body, so a processed body is a replay.
    const replay = await admin
      .from("billing_webhook_events")
      .select("event_id")
      .eq("payload_sha256", payloadSha)
      .neq("event_id", eventId)
      .not("processed_at", "is", null)
      .limit(1);
    if (replay.error) return webhookFailure(admin, eventId, "webhook_dedupe_failed");
    if (Array.isArray(replay.data) && replay.data.length > 0) {
      return { status: 200, body: { ok: true, duplicate: true } };
    }
    const existing = await admin
      .from("billing_webhook_events")
      .select("event_id, processed_at, attempts")
      .eq("event_id", eventId)
      .maybeSingle();
    if (existing.error) return webhookFailure(admin, eventId, "webhook_dedupe_failed");
    const existingRow = existing.data as Record<string, unknown> | null;
    if (existingRow && existingRow.processed_at) {
      return { status: 200, body: { ok: true, duplicate: true } };
    }
    if (existingRow) {
      const bumped = await bumpAttempts(admin, eventId);
      if (!bumped) return webhookFailure(admin, eventId, "webhook_dedupe_failed");
    } else {
      const inserted = await admin.from("billing_webhook_events").insert({
        event_id: eventId,
        event: eventName,
        payload_sha256: payloadSha,
        attempts: 1,
      });
      if (inserted.error) {
        if (!isUniqueViolation(inserted.error)) {
          return webhookFailure(admin, eventId, "webhook_dedupe_failed");
        }
        const raced = await admin
          .from("billing_webhook_events")
          .select("processed_at")
          .eq("event_id", eventId)
          .maybeSingle();
        if (raced.error) return webhookFailure(admin, eventId, "webhook_dedupe_failed");
        if ((raced.data as Record<string, unknown> | null)?.processed_at) {
          return { status: 200, body: { ok: true, duplicate: true } };
        }
        const bumped = await bumpAttempts(admin, eventId);
        if (!bumped) return webhookFailure(admin, eventId, "webhook_dedupe_failed");
      }
    }
  } catch (err) {
    console.error(`[billing] razorpay webhook dedupe failed event=${eventId} code=${eventErrorCode(err)}`);
    return {
      status: 500,
      body: { error: "Webhook processing failed.", code: "webhook_failed" },
    };
  }

  try {
    const store = await resolveAccountStore(admin, i.store);
    const client = i.razorpay ?? createRazorpayClient(cfg);
    const ctx: ProcessContext = {
      admin,
      env: i.env,
      client,
      store,
      now,
      syncSpendLimits: i.syncSpendLimits,
      notify: i.notify,
    };
    let outcome: WebhookOutcome;
    try {
      outcome = await processEvent(eventName, event, ctx);
    } catch (err) {
      const code = eventErrorCode(err);
      try {
        await admin
          .from("billing_webhook_events")
          .update({ last_error: `processing_error:${code}`.slice(0, 500) })
          .eq("event_id", eventId);
      } catch (updateErr) {
        void updateErr;
      }
      console.error(`[billing] razorpay webhook failed event=${eventId} code=${code}`);
      return {
        status: 500,
        body: { error: "Webhook processing failed.", code: "webhook_failed" },
      };
    }

    const marked = await admin
      .from("billing_webhook_events")
      .update({ processed_at: now.toISOString(), last_error: null })
      .eq("event_id", eventId);
    if (marked.error) return webhookFailure(admin, eventId, "webhook_mark_failed");
    return outcome;
  } catch (err) {
    const code = eventErrorCode(err);
    console.error(`[billing] razorpay webhook failed event=${eventId} code=${code}`);
    return {
      status: 500,
      body: { error: "Webhook processing failed.", code: "webhook_failed" },
    };
  }
}

function webhookFailure(
  _admin: SupabaseClient,
  eventId: string,
  code: string
): WebhookOutcome {
  console.error(`[billing] razorpay webhook failed event=${eventId} code=${code}`);
  return {
    status: 500,
    body: { error: "Webhook processing failed.", code: "webhook_failed" },
  };
}
