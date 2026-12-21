// F30 §6.2 / §6.3 — billing periodics and their system jobs.
//
// Three periodics enqueue one system job per window:
//   billing.balances  (600 s)  → fetch provider balances, snapshot, evaluate float
//   billing.renewals  (900 s)  → invoice renewal links, halts, cancels, credit-low mail
//   billing.reconcile (3600 s) → refresh stale Razorpay subscriptions
//
// Provider reads retry (READ_STEP); Razorpay POSTs run once (SINGLE_ATTEMPT);
// database writes retry (DB_STEP).

import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../shared/supabase/admin.js";
import { BILLING, type Currency } from "../../shared/billing/plans.ts";
import { enqueueSystemJob } from "../jobs/enqueue.ts";
import type { EnqueueDeps } from "../jobs/enqueue.ts";
import { definePeriodic, listPeriodics } from "../jobs/periodic.ts";
import { defineJob, getJobDefinition } from "../jobs/registry.ts";
import { jobStore } from "../jobs/store.ts";
import type { JobStore } from "../jobs/store.ts";
import { DB_STEP, READ_STEP, SINGLE_ATTEMPT } from "../jobs/stepConfigs.ts";
import { createAccountStore, type AccountStore, type BillingAccount } from "./accounts.ts";
import { syncSpendLimits } from "./spendLimits.ts";
import { razorpayConfig } from "./razorpay/config.ts";
import {
  createRazorpayClient,
  type RazorpayClient,
  type RzpCreatePaymentLinkInput,
} from "./razorpay/client.ts";
import {
  applyRemoteSubscription,
  type LocalSubscriptionRow,
} from "./ops.ts";
import {
  evaluateFloat,
  fetchProviderBalances,
  ownerEmailFor,
  type ProviderBalances,
} from "./float.ts";
import {
  notifyCreditsLow,
  notifyPaymentFailed,
  notifyRenewalDue,
  renewalDueAmount,
} from "./notify.ts";

export const BILLING_BALANCES_PERIODIC = "billing.balances";
export const BILLING_BALANCES_TICK_KIND = "billing.balances.tick";
export const BILLING_RENEWALS_PERIODIC = "billing.renewals";
export const BILLING_RENEWALS_TICK_KIND = "billing.renewals.tick";
export const BILLING_RECONCILE_PERIODIC = "billing.reconcile";
export const BILLING_RECONCILE_TICK_KIND = "billing.reconcile.tick";

const BALANCES_EVERY_SECONDS = 600;
const RENEWALS_EVERY_SECONDS = 900;
const RECONCILE_EVERY_SECONDS = 3600;

const DAY_MS = 86_400_000;
const SNAPSHOT_RETENTION_DAYS = 90;
const STALE_SUBSCRIPTION_HOURS = 6;
const RECONCILE_LIMIT = 50;

const SUBSCRIPTION_COLUMNS =
  "id, account_id, provider_subscription_id, provider_plan_id, status, payment_method, short_url, current_start, current_end, charge_at, start_at, cancel_at_cycle_end, created_at, updated_at";

const BILLING_UNAVAILABLE = "Billing is unavailable. Try again.";

export type BillingJobsDeps = {
  store?: JobStore | null;
  admin?: SupabaseClient | null;
  accountStore?: AccountStore | null;
  env?: Record<string, string | undefined> | null;
  now?: (() => Date) | null;
  selfContinue?: ((jobId: string) => unknown) | null;
  fetchBalances?: typeof fetchProviderBalances | null;
  evaluateFloat?: typeof evaluateFloat | null;
  razorpay?: RazorpayClient | null;
  createRazorpayClient?: typeof createRazorpayClient | null;
  ownerEmail?: ((userId: string) => Promise<string | null>) | null;
  notifyRenewalDue?: typeof notifyRenewalDue | null;
  notifyCreditsLow?: typeof notifyCreditsLow | null;
  notifyPaymentFailed?: typeof notifyPaymentFailed | null;
  syncSpendLimits?: typeof syncSpendLimits | null;
  applyRemoteSubscription?: typeof applyRemoteSubscription | null;
  newId?: (() => string) | null;
};

let boundStore: JobStore | null = null;
let boundAdmin: SupabaseClient | null = null;
let boundAccountStore: AccountStore | null = null;
let boundEnv: Record<string, string | undefined> | null = null;
let boundNow: (() => Date) | null = null;
let boundSelfContinue: ((jobId: string) => unknown) | null = null;
let boundFetchBalances: typeof fetchProviderBalances | null = null;
let boundEvaluateFloat: typeof evaluateFloat | null = null;
let boundRazorpay: RazorpayClient | null = null;
let boundCreateRazorpayClient: typeof createRazorpayClient | null = null;
let boundOwnerEmail: ((userId: string) => Promise<string | null>) | null = null;
let boundNotifyRenewalDue: typeof notifyRenewalDue | null = null;
let boundNotifyCreditsLow: typeof notifyCreditsLow | null = null;
let boundNotifyPaymentFailed: typeof notifyPaymentFailed | null = null;
let boundSyncSpendLimits: typeof syncSpendLimits | null = null;
let boundApplyRemoteSubscription: typeof applyRemoteSubscription | null = null;
let boundNewId: (() => string) | null = null;

const activeStore = (): JobStore => boundStore ?? jobStore();
const activeEnv = (): Record<string, string | undefined> => boundEnv ?? process.env;
const activeNow = (): Date => (boundNow ?? (() => new Date()))();

function activeAdmin(): SupabaseClient {
  const admin = boundAdmin ?? getSupabaseAdmin();
  if (!admin) {
    throw new AppError(503, "database_unavailable", "Database is unavailable.");
  }
  return admin;
}

function activeAccountStore(admin: SupabaseClient): AccountStore {
  return boundAccountStore ?? createAccountStore(admin);
}

function activeFetchBalances(): typeof fetchProviderBalances {
  return boundFetchBalances ?? fetchProviderBalances;
}

function activeEvaluateFloat(): typeof evaluateFloat {
  return boundEvaluateFloat ?? evaluateFloat;
}

function activeOwnerEmail(admin: SupabaseClient): (userId: string) => Promise<string | null> {
  if (boundOwnerEmail) return boundOwnerEmail;
  return (userId: string) => ownerEmailFor(admin, userId);
}

function activeRazorpayClient(): RazorpayClient | null {
  if (boundRazorpay) return boundRazorpay;
  const cfg = razorpayConfig(activeEnv());
  if (!cfg) return null;
  return (boundCreateRazorpayClient ?? createRazorpayClient)(cfg);
}

function activeNotifyRenewalDue(): typeof notifyRenewalDue {
  return boundNotifyRenewalDue ?? notifyRenewalDue;
}

function activeNotifyCreditsLow(): typeof notifyCreditsLow {
  return boundNotifyCreditsLow ?? notifyCreditsLow;
}

function activeNotifyPaymentFailed(): typeof notifyPaymentFailed {
  return boundNotifyPaymentFailed ?? notifyPaymentFailed;
}

function activeSyncSpendLimits(): typeof syncSpendLimits {
  return boundSyncSpendLimits ?? syncSpendLimits;
}

function activeApplyRemoteSubscription(): typeof applyRemoteSubscription {
  return boundApplyRemoteSubscription ?? applyRemoteSubscription;
}

function newId(): string {
  return (boundNewId ?? randomUUID)();
}

function jobDefined(kind: string): boolean {
  return getJobDefinition(kind) !== undefined;
}

function periodicDefined(name: string): boolean {
  return listPeriodics().some((task) => task.name === name);
}

function windowSlot(now: Date, everySeconds: number): string {
  return String(Math.floor(now.getTime() / (everySeconds * 1000)));
}

export function renewalIdempotencyKey(accountId: string, periodEndIso: string): string {
  return `renewal:${accountId}:${periodEndIso}`;
}

export async function pruneBalanceSnapshots(
  admin: SupabaseClient,
  before: Date,
): Promise<void> {
  const { error } = await admin
    .from("provider_balance_snapshots")
    .delete()
    .lt("fetched_at", before.toISOString());
  if (error) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
}

type RenewalPrepare =
  | { skip: true }
  | {
      skip: false;
      orderId: string;
      amountMinor: number;
      currency: Currency;
      expiresAt: string;
    };

async function runRenewalPrepare(
  admin: SupabaseClient,
  account: BillingAccount,
  i: { periodEndIso: string; endMs: number; env: Record<string, string | undefined> },
): Promise<RenewalPrepare> {
  const idempotencyKey = renewalIdempotencyKey(account.id, i.periodEndIso);
  const { data: existing, error: existingError } = await admin
    .from("billing_orders")
    .select(
      "id, status, provider_order_id, provider_payment_link_id, short_url, amount_minor, currency, expires_at",
    )
    .eq("account_id", account.id)
    .eq("idempotency_key", idempotencyKey)
    .maybeSingle();
  if (existingError) {
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  if (existing) {
    const row = existing as Record<string, unknown>;
    if (row.status !== "created") return { skip: true };
    const hasLink =
      typeof row.provider_order_id === "string" &&
      row.provider_order_id.length > 0 &&
      typeof row.provider_payment_link_id === "string" &&
      row.provider_payment_link_id.length > 0 &&
      typeof row.short_url === "string" &&
      row.short_url.length > 0;
    if (hasLink) return { skip: true };
    const due = renewalDueAmount(account, i.env);
    const storedAmount = Number(row.amount_minor);
    const currency: Currency =
      row.currency === "INR" || row.currency === "USD"
        ? row.currency
        : due.currency;
    return {
      skip: false,
      orderId: typeof row.id === "string" ? row.id : newId(),
      amountMinor: Number.isFinite(storedAmount) && storedAmount > 0 ? storedAmount : due.amountMinor,
      currency,
      expiresAt:
        typeof row.expires_at === "string" && row.expires_at.length > 0
          ? row.expires_at
          : new Date(i.endMs + BILLING.invoiceGraceDays * DAY_MS).toISOString(),
    };
  }

  const due = renewalDueAmount(account, i.env);
  if (!(due.amountMinor > 0)) return { skip: true };
  const orderId = newId();
  const expiresAt = new Date(i.endMs + BILLING.invoiceGraceDays * DAY_MS).toISOString();
  const apply = {
    brands: due.brands,
    credits: due.credits,
    interval: due.interval,
    currency: due.currency,
  };
  const { error: insertError } = await admin.from("billing_orders").insert({
    id: orderId,
    account_id: account.id,
    kind: "renewal",
    amount_minor: due.amountMinor,
    tax_minor: due.taxMinor,
    currency: due.currency,
    status: "created",
    apply,
    idempotency_key: idempotencyKey,
    expires_at: expiresAt,
  });
  if (insertError) {
    if ((insertError as { code?: string }).code === "23505") return { skip: true };
    throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
  }
  return { skip: false, orderId, amountMinor: due.amountMinor, currency: due.currency, expiresAt };
}

async function createRenewalPaymentLink(
  admin: SupabaseClient,
  account: BillingAccount,
  prep: { orderId: string; amountMinor: number; currency: Currency; expiresAt: string },
): Promise<{ providerOrderId: string; providerPaymentLinkId: string; shortUrl: string }> {
  const client = activeRazorpayClient();
  if (!client) {
    throw new AppError(503, "billing_not_configured", "Billing is not configured.");
  }
  const ownerEmail =
    account.billingEmail ??
    (account.ownerUserId ? await activeOwnerEmail(admin)(account.ownerUserId) : null);
  const notes = {
    account_id: account.id,
    order_id: prep.orderId,
    kind: "renewal",
  };
  const order = await client.createOrder({
    amount: prep.amountMinor,
    currency: prep.currency,
    receipt: prep.orderId,
    notes,
  });
  const linkInput: RzpCreatePaymentLinkInput = {
    amount: prep.amountMinor,
    currency: prep.currency,
    description: "Perceev plan renewal",
    notify: { email: true, sms: false },
    reminder_enable: true,
    reference_id: prep.orderId,
    expire_by: Math.floor(Date.parse(prep.expiresAt) / 1000),
    notes,
  };
  if (ownerEmail) {
    linkInput.customer = account.billingName
      ? { email: ownerEmail, name: account.billingName }
      : { email: ownerEmail };
  }
  const paymentLink = await client.createPaymentLink(linkInput);
  if (!paymentLink.id || !paymentLink.short_url) {
    throw new AppError(
      502,
      "payment_provider_error",
      "The payment provider did not respond. Please try again later.",
    );
  }
  return {
    providerOrderId: order.id,
    providerPaymentLinkId: paymentLink.id,
    shortUrl: paymentLink.short_url,
  };
}

export function registerBillingJobs(deps: BillingJobsDeps = {}): void {
  if ("store" in deps) boundStore = deps.store ?? null;
  if ("admin" in deps) boundAdmin = deps.admin ?? null;
  if ("accountStore" in deps) boundAccountStore = deps.accountStore ?? null;
  if ("env" in deps) boundEnv = deps.env ?? null;
  if ("now" in deps) boundNow = deps.now ?? null;
  if ("selfContinue" in deps) boundSelfContinue = deps.selfContinue ?? null;
  if ("fetchBalances" in deps) boundFetchBalances = deps.fetchBalances ?? null;
  if ("evaluateFloat" in deps) boundEvaluateFloat = deps.evaluateFloat ?? null;
  if ("razorpay" in deps) boundRazorpay = deps.razorpay ?? null;
  if ("createRazorpayClient" in deps) {
    boundCreateRazorpayClient = deps.createRazorpayClient ?? null;
  }
  if ("ownerEmail" in deps) boundOwnerEmail = deps.ownerEmail ?? null;
  if ("notifyRenewalDue" in deps) boundNotifyRenewalDue = deps.notifyRenewalDue ?? null;
  if ("notifyCreditsLow" in deps) boundNotifyCreditsLow = deps.notifyCreditsLow ?? null;
  if ("notifyPaymentFailed" in deps) boundNotifyPaymentFailed = deps.notifyPaymentFailed ?? null;
  if ("syncSpendLimits" in deps) boundSyncSpendLimits = deps.syncSpendLimits ?? null;
  if ("applyRemoteSubscription" in deps) {
    boundApplyRemoteSubscription = deps.applyRemoteSubscription ?? null;
  }
  if ("newId" in deps) boundNewId = deps.newId ?? null;

  if (!jobDefined(BILLING_BALANCES_TICK_KIND)) {
    defineJob(
      BILLING_BALANCES_TICK_KIND,
      async (ctx) => {
        const admin = activeAdmin();
        const env = activeEnv();
        const now = activeNow();

        const balances = await ctx.step.do("fetch-balances", READ_STEP, () =>
          activeFetchBalances()({ env }),
        );
        const summary = await ctx.step.do("evaluate-float", DB_STEP, async () => {
          const outcome = await activeEvaluateFloat()(admin, env, now, {
            balances: balances as ProviderBalances,
          });
          await pruneBalanceSnapshots(
            admin,
            new Date(now.getTime() - SNAPSHOT_RETENTION_DAYS * DAY_MS),
          );
          return {
            float: outcome.float,
            shortfall: outcome.shortfall,
            controls: {
              purchasesPaused: outcome.controls.purchasesPaused,
              autoPaused: outcome.controls.autoPaused,
            },
          };
        });
        return { result: summary };
      },
      { deadlineSeconds: 900 },
    );
  }

  if (!jobDefined(BILLING_RENEWALS_TICK_KIND)) {
    defineJob(
      BILLING_RENEWALS_TICK_KIND,
      async (ctx) => {
        const admin = activeAdmin();
        const env = activeEnv();
        const now = activeNow();
        const nowMs = now.getTime();
        const nowIso = now.toISOString();
        const store = activeAccountStore(admin);
        const notifyDue = activeNotifyRenewalDue();
        const notifyFailed = activeNotifyPaymentFailed();
        const notifyLow = activeNotifyCreditsLow();
        const syncLimits = activeSyncSpendLimits();

        // Read outside a step: this can be large and is safe to repeat on replay.
        const accounts = await store.listForOps();

        // A paid-but-not-yet-applied renewal (early invoice renewal deferred
        // until the period ends) counts as paid: never create a second link and
        // never halt the account while it is waiting to apply.
        const paidRenewalRows = await admin
          .from("billing_orders")
          .select("account_id, applied_at")
          .eq("kind", "renewal")
          .eq("status", "paid");
        if (paidRenewalRows.error) {
          throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
        }
        const paidUnappliedRenewals = new Set<string>();
        for (const raw of Array.isArray(paidRenewalRows.data) ? paidRenewalRows.data : []) {
          const row = raw as Record<string, unknown>;
          if (row.applied_at !== null && row.applied_at !== undefined) continue;
          if (typeof row.account_id === "string") paidUnappliedRenewals.add(row.account_id);
        }

        const failures: string[] = [];
        const changed = new Set<string>();
        const cancelledIds = new Set<string>();
        let renewalsCreated = 0;
        let halted = 0;
        let cancelled = 0;

        // 1. Cancel plans whose period has ended and were set to cancel.
        for (const account of accounts) {
          if (!account.cancelAtPeriodEnd) continue;
          if (
            account.status !== "active" &&
            account.status !== "past_due" &&
            account.status !== "halted"
          ) {
            continue;
          }
          if (!account.currentPeriodEnd) continue;
          const endMs = Date.parse(account.currentPeriodEnd);
          if (!Number.isFinite(endMs) || endMs > nowMs) continue;
          try {
            await ctx.step.do(`cancel:${account.id}`, DB_STEP, async () => {
              await store.update(account.id, { status: "cancelled" });
              const { error } = await admin
                .from("billing_subscriptions")
                .update({ status: "cancelled", updated_at: nowIso })
                .eq("account_id", account.id)
                .in("status", ["created", "authenticated", "active", "pending", "halted"]);
              if (error) {
                throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
              }
              return { cancelled: true };
            });
            cancelledIds.add(account.id);
            changed.add(account.id);
            cancelled += 1;
          } catch (err) {
            failures.push(`cancel:${account.id}`);
          }
        }

        // 2. Invoice-mode renewal links within the notice window.
        const renewalWindowMs = BILLING.renewalNoticeDays * DAY_MS;
        const graceMs = BILLING.invoiceGraceDays * DAY_MS;
        for (const account of accounts) {
          if (cancelledIds.has(account.id)) continue;
          if (account.cancelAtPeriodEnd) continue;
          if (paidUnappliedRenewals.has(account.id)) continue;
          if (account.billingMode !== "invoice") continue;
          if (account.status !== "active" && account.status !== "past_due") continue;
          if (!account.currentPeriodEnd) continue;
          const endMs = Date.parse(account.currentPeriodEnd);
          if (!Number.isFinite(endMs)) continue;
          if (endMs - nowMs > renewalWindowMs) continue;
          if (nowMs >= endMs + graceMs) continue;

          const periodEndIso = new Date(endMs).toISOString();
          try {
            const prep = await ctx.step.do(`renewal-prepare:${account.id}`, DB_STEP, () =>
              runRenewalPrepare(admin, account, { periodEndIso, endMs, env }),
            );
            if (prep.skip) continue;

            const link = await ctx.step.do(
              `renewal-link:${account.id}`,
              SINGLE_ATTEMPT,
              () => createRenewalPaymentLink(admin, account, prep),
            );

            await ctx.step.do(`renewal-save:${account.id}`, DB_STEP, async () => {
              const { error } = await admin
                .from("billing_orders")
                .update({
                  provider_order_id: link.providerOrderId,
                  provider_payment_link_id: link.providerPaymentLinkId,
                  short_url: link.shortUrl,
                  updated_at: nowIso,
                })
                .eq("id", prep.orderId);
              if (error) {
                throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
              }
              await notifyDue(admin, account.id, link.shortUrl, env);
              return { saved: true };
            });
            renewalsCreated += 1;
          } catch (err) {
            failures.push(`renewal:${account.id}`);
          }
        }

        // 3. Invoice-mode accounts unpaid past the grace window are halted.
        for (const account of accounts) {
          if (cancelledIds.has(account.id)) continue;
          if (account.cancelAtPeriodEnd) continue;
          if (paidUnappliedRenewals.has(account.id)) continue;
          if (account.billingMode !== "invoice") continue;
          if (account.status !== "active" && account.status !== "past_due") continue;
          if (!account.currentPeriodEnd) continue;
          const endMs = Date.parse(account.currentPeriodEnd);
          if (!Number.isFinite(endMs)) continue;
          if (nowMs <= endMs + graceMs) continue;
          try {
            await ctx.step.do(`halt:${account.id}`, DB_STEP, async () => {
              await store.update(account.id, { status: "halted" });
              const { error } = await admin
                .from("billing_orders")
                .update({ status: "expired", updated_at: nowIso })
                .eq("account_id", account.id)
                .eq("kind", "renewal")
                .eq("status", "created");
              if (error) {
                throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
              }
              await notifyFailed(admin, account.id, "halted", env);
              return { halted: true };
            });
            changed.add(account.id);
            halted += 1;
          } catch (err) {
            failures.push(`halt:${account.id}`);
          }
        }

        // 4. Credit-low sweep over accounts that currently receive credits.
        const creditsChecked = await ctx.step.do("credits-low", DB_STEP, async () => {
          const current = await store.listForOps();
          let checked = 0;
          for (const account of current) {
            if (
              account.status !== "active" &&
              account.status !== "past_due" &&
              account.status !== "comped"
            ) {
              continue;
            }
            if (account.creditsPerMonth <= 0) continue;
            await notifyLow(admin, account.id, env);
            checked += 1;
          }
          return checked;
        });

        // 5. Cap enforcement follows every account whose status changed.
        let limitsSynced = 0;
        if (changed.size > 0) {
          limitsSynced = await ctx.step.do("sync-spend-limits", DB_STEP, async () => {
            let count = 0;
            for (const accountId of [...changed].sort()) {
              await syncLimits(admin, accountId, env);
              count += 1;
            }
            return count;
          });
        }

        return {
          status: failures.length > 0 ? "partial" : "completed",
          result: {
            renewalsCreated,
            halted,
            cancelled,
            creditsChecked,
            limitsSynced,
            failures,
          },
        };
      },
      { deadlineSeconds: 3600, maxInvocations: 5 },
    );
  }

  if (!jobDefined(BILLING_RECONCILE_TICK_KIND)) {
    defineJob(
      BILLING_RECONCILE_TICK_KIND,
      async (ctx) => {
        const admin = activeAdmin();
        const env = activeEnv();
        const now = activeNow();
        const store = activeAccountStore(admin);
        const syncLimits = activeSyncSpendLimits();
        const applySubscription = activeApplyRemoteSubscription();
        const cutoffIso = new Date(
          now.getTime() - STALE_SUBSCRIPTION_HOURS * 60 * 60 * 1000,
        ).toISOString();

        const { data, error } = await admin
          .from("billing_subscriptions")
          .select(SUBSCRIPTION_COLUMNS)
          .in("status", ["created", "authenticated", "active", "pending", "halted"])
          .lt("updated_at", cutoffIso)
          .order("updated_at", { ascending: true })
          .limit(RECONCILE_LIMIT);
        if (error) {
          throw new AppError(503, "billing_unavailable", BILLING_UNAVAILABLE);
        }
        const stale = (Array.isArray(data) ? data : []) as LocalSubscriptionRow[];

        let updated = 0;
        let failed = 0;
        for (const subscription of stale) {
          try {
            const remote = await ctx.step.do(
              `reconcile-fetch:${subscription.id}`,
              READ_STEP,
              async () => {
                const client = activeRazorpayClient();
                if (!client) {
                  throw new AppError(503, "billing_not_configured", "Billing is not configured.");
                }
                return await client.fetchSubscription(subscription.provider_subscription_id);
              },
            );
            const applied = await ctx.step.do(
              `reconcile-apply:${subscription.id}`,
              DB_STEP,
              () =>
                applySubscription(
                  admin,
                  { subscription, remote, env, now },
                  { store, syncSpendLimits: syncLimits },
                ),
            );
            if (applied.updated) updated += 1;
          } catch (err) {
            failed += 1;
          }
        }

        return {
          status: failed > 0 ? "partial" : "completed",
          result: { checked: stale.length, updated, failed },
        };
      },
      { deadlineSeconds: 1800, maxInvocations: 5 },
    );
  }

  const enqueueDeps = (): EnqueueDeps => {
    const depsOut: EnqueueDeps = { store: activeStore() };
    if (boundSelfContinue) depsOut.selfContinue = boundSelfContinue;
    return depsOut;
  };

  if (!periodicDefined(BILLING_BALANCES_PERIODIC)) {
    definePeriodic({
      name: BILLING_BALANCES_PERIODIC,
      everySeconds: BALANCES_EVERY_SECONDS,
      run: async (now) => {
        await enqueueSystemJob(
          BILLING_BALANCES_TICK_KIND,
          {},
          { dedupeKey: `${BILLING_BALANCES_PERIODIC}:${windowSlot(now, BALANCES_EVERY_SECONDS)}` },
          enqueueDeps(),
        );
      },
    });
  }

  if (!periodicDefined(BILLING_RENEWALS_PERIODIC)) {
    definePeriodic({
      name: BILLING_RENEWALS_PERIODIC,
      everySeconds: RENEWALS_EVERY_SECONDS,
      run: async (now) => {
        await enqueueSystemJob(
          BILLING_RENEWALS_TICK_KIND,
          {},
          { dedupeKey: `${BILLING_RENEWALS_PERIODIC}:${windowSlot(now, RENEWALS_EVERY_SECONDS)}` },
          enqueueDeps(),
        );
      },
    });
  }

  if (!periodicDefined(BILLING_RECONCILE_PERIODIC)) {
    definePeriodic({
      name: BILLING_RECONCILE_PERIODIC,
      everySeconds: RECONCILE_EVERY_SECONDS,
      run: async (now) => {
        await enqueueSystemJob(
          BILLING_RECONCILE_TICK_KIND,
          {},
          { dedupeKey: `${BILLING_RECONCILE_PERIODIC}:${windowSlot(now, RECONCILE_EVERY_SECONDS)}` },
          enqueueDeps(),
        );
      },
    });
  }
}

export function resetBillingJobDeps(): void {
  boundStore = null;
  boundAdmin = null;
  boundAccountStore = null;
  boundEnv = null;
  boundNow = null;
  boundSelfContinue = null;
  boundFetchBalances = null;
  boundEvaluateFloat = null;
  boundRazorpay = null;
  boundCreateRazorpayClient = null;
  boundOwnerEmail = null;
  boundNotifyRenewalDue = null;
  boundNotifyCreditsLow = null;
  boundNotifyPaymentFailed = null;
  boundSyncSpendLimits = null;
  boundApplyRemoteSubscription = null;
  boundNewId = null;
}

registerBillingJobs();
