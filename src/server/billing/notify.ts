// F30 §6.2 — billing transactional emails.
//
// Every billing notice goes through the F25 email outbox with a deterministic
// dedupe key, and every customer notice is sent to the billing account owner
// (the category is `billing`, which is always-on and has no per-user toggle).
// The operator float alert goes to BILLING_ALERT_USER_ID (a confirmed Supabase
// Auth user) and is skipped when unset.

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createAccountStore,
  type AccountStore,
  type BillingAccount,
} from "./accounts.ts";
import { readEmailConfig } from "../email/config.ts";
import { enqueueEmail as defaultEnqueueEmail } from "../email/outbox.ts";
import {
  buildBillingCreditsLowData,
  buildBillingFloatLowData,
  buildBillingPaymentFailedData,
  buildBillingRenewalDueData,
} from "../email/templates.ts";
import {
  formatMinor,
  priceFor,
  type BillingInterval,
  type Currency,
} from "../../shared/billing/plans.ts";

export type NotifyDeps = {
  store?: AccountStore;
  enqueue?: typeof defaultEnqueueEmail;
  config?: ReturnType<typeof readEmailConfig>;
  now?: Date;
  readAlert?: typeof readBillingAlert;
  writeAlert?: typeof writeBillingAlert;
};

export type BillingAlertRow = {
  state: string | null;
  lastSentAt: string | null;
};

export async function readBillingAlert(
  admin: SupabaseClient,
  alertKey: string,
): Promise<BillingAlertRow | null> {
  const { data, error } = await admin
    .from("billing_alerts")
    .select("state, last_sent_at")
    .eq("alert_key", alertKey)
    .maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const row = data as { state?: unknown; last_sent_at?: unknown };
  return {
    state: typeof row.state === "string" ? row.state : null,
    lastSentAt: typeof row.last_sent_at === "string" ? row.last_sent_at : null,
  };
}

export async function writeBillingAlert(
  admin: SupabaseClient,
  i: { alertKey: string; state: string; lastSentAt: string },
): Promise<void> {
  const { error } = await admin
    .from("billing_alerts")
    .upsert(
      {
        alert_key: i.alertKey.slice(0, 100),
        state: i.state.slice(0, 50),
        last_sent_at: i.lastSentAt,
      },
      { onConflict: "alert_key" },
    );
  if (error) throw error;
}

export type FloatLowPool = {
  provider: string;
  headroomUsd: number | null;
  status?: string;
};

export type FloatLowSummary = {
  pools: FloatLowPool[];
  minHeadroomUsd?: number;
};

const DEFAULT_MIN_HEADROOM_USD = 25;
const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

function dedupeKey(template: string, scope: string, period: string): string {
  return `billing:${template}:${scope}:${period}`;
}

function appUrlFor(
  env: Record<string, string | undefined>,
  deps: NotifyDeps,
): string {
  return (deps.config?.appUrl ?? readEmailConfig(env).appUrl).replace(/\/+$/, "");
}

function minHeadroomUsd(env: Record<string, string | undefined>): number {
  const raw = env.BILLING_FLOAT_MIN_HEADROOM_USD;
  if (typeof raw === "string" && raw.trim() !== "") {
    const value = Number(raw.trim());
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return DEFAULT_MIN_HEADROOM_USD;
}

/** The account's current billing period key and start, for once-per-period dedupe. */
export function billingPeriodWindow(
  account: Pick<BillingAccount, "currentPeriodStart">,
  now: Date,
): { key: string; startMs: number } {
  if (account.currentPeriodStart) {
    const parsed = Date.parse(account.currentPeriodStart);
    if (Number.isFinite(parsed)) {
      return { key: new Date(parsed).toISOString().slice(0, 10), startMs: parsed };
    }
  }
  const startMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  return { key: now.toISOString().slice(0, 7), startMs };
}

export function planLabelFor(account: BillingAccount): string {
  const parts = [
    `${account.brands} brand${account.brands === 1 ? "" : "s"}`,
    `${account.creditsPerMonth.toLocaleString("en-US")} credits a month`,
  ];
  if (account.currency && account.priceMinor !== null) {
    parts.push(`${formatMinor(account.priceMinor, account.currency)} a month`);
  }
  return parts.join(" · ").slice(0, 200);
}

/**
 * The amount an invoice-mode renewal will charge. Pending downgrades/upgrades
 * apply at renewal, so the order carries the price of the pending selection;
 * otherwise the account's stored price stands.
 */
export function renewalDueAmount(
  account: BillingAccount,
  env: Record<string, string | undefined> = process.env,
): {
  amountMinor: number;
  taxMinor: number;
  currency: Currency;
  brands: number;
  credits: number;
  interval: BillingInterval;
} {
  const currency: Currency = account.currency ?? "INR";
  const interval: BillingInterval = account.interval ?? "month";
  const brands = account.pendingBrands ?? account.brands;
  const credits = account.pendingCredits ?? account.creditsPerMonth;
  const hasPending = account.pendingBrands !== null || account.pendingCredits !== null;

  if (!hasPending && account.priceMinor !== null) {
    return {
      amountMinor: account.priceMinor,
      taxMinor: account.taxMinor ?? 0,
      currency,
      brands,
      credits,
      interval,
    };
  }

  try {
    const price = priceFor({ brands, credits }, currency, interval, env);
    return {
      amountMinor: price.totalMinor,
      taxMinor: price.taxMinor,
      currency,
      brands,
      credits,
      interval,
    };
  } catch (err) {
    if (account.priceMinor !== null) {
      return {
        amountMinor: account.priceMinor,
        taxMinor: account.taxMinor ?? 0,
        currency,
        brands,
        credits,
        interval,
      };
    }
    throw err;
  }
}

export async function notifyPaymentFailed(
  admin: SupabaseClient,
  accountId: string,
  stage: "retrying" | "halted",
  env: Record<string, string | undefined> = process.env,
  deps: NotifyDeps = {},
): Promise<void> {
  const store = deps.store ?? createAccountStore(admin);
  const account = await store.get(accountId);
  if (!account) return;

  const now = deps.now ?? new Date();
  const appUrl = appUrlFor(env, deps);
  const data = buildBillingPaymentFailedData(
    { stage, planLabel: planLabelFor(account) },
    { appUrl, actionUrl: `${appUrl}/portal/settings/billing` },
  );
  const period = billingPeriodWindow(account, now).key;
  const ownerUserId = account.ownerUserId;
  if (!ownerUserId) return; // owner deleted: nobody to email
  const enqueue = deps.enqueue ?? defaultEnqueueEmail;
  await enqueue(admin, {
    kind: "transactional",
    template: "billing_payment_failed",
    userId: ownerUserId,
    brandKey: null,
    // The retry notice and the halted notice may both go out in one period.
    dedupeKey: dedupeKey("billing_payment_failed", accountId, `${period}:${stage}`),
    data,
  });
}

export async function notifyCreditsLow(
  admin: SupabaseClient,
  accountId: string,
  env: Record<string, string | undefined> = process.env,
  deps: NotifyDeps = {},
): Promise<void> {
  const store = deps.store ?? createAccountStore(admin);
  const account = await store.get(accountId);
  if (!account) return;
  if (account.creditsPerMonth <= 0) return;
  if (
    account.status !== "active" &&
    account.status !== "past_due" &&
    account.status !== "comped"
  ) {
    return;
  }

  const now = deps.now ?? new Date();
  const { key, startMs } = billingPeriodWindow(account, now);
  if (account.creditsLowNotifiedAt) {
    const notifiedMs = Date.parse(account.creditsLowNotifiedAt);
    if (Number.isFinite(notifiedMs) && notifiedMs >= startMs) return;
  }

  const balance = await store.balance(accountId);
  const threshold = account.creditsPerMonth * 0.1;
  if (!(balance.available < threshold)) return;

  const appUrl = appUrlFor(env, deps);
  const data = buildBillingCreditsLowData(
    { available: balance.available },
    { appUrl, actionUrl: `${appUrl}/portal/settings/billing` },
  );
  const ownerUserId = account.ownerUserId;
  if (!ownerUserId) return; // owner deleted: nobody to email
  const enqueue = deps.enqueue ?? defaultEnqueueEmail;
  await enqueue(admin, {
    kind: "transactional",
    template: "billing_credits_low",
    userId: ownerUserId,
    brandKey: null,
    dedupeKey: dedupeKey("billing_credits_low", accountId, key),
    data,
  });
  await store.update(accountId, { credits_low_notified_at: now.toISOString() });
}

export async function notifyRenewalDue(
  admin: SupabaseClient,
  accountId: string,
  link: string,
  env: Record<string, string | undefined> = process.env,
  deps: NotifyDeps = {},
): Promise<void> {
  const store = deps.store ?? createAccountStore(admin);
  const account = await store.get(accountId);
  if (!account) return;

  const now = deps.now ?? new Date();
  const appUrl = appUrlFor(env, deps);
  const due = renewalDueAmount(account, env);
  const data = buildBillingRenewalDueData(
    { amount: formatMinor(due.amountMinor, due.currency), dueDate: account.currentPeriodEnd ?? now.toISOString() },
    { appUrl, payUrl: link },
  );
  const periodKey = account.currentPeriodEnd ?? billingPeriodWindow(account, now).key;
  const ownerUserId = account.ownerUserId;
  if (!ownerUserId) return; // owner deleted: nobody to email
  const enqueue = deps.enqueue ?? defaultEnqueueEmail;
  await enqueue(admin, {
    kind: "transactional",
    template: "billing_renewal_due",
    userId: ownerUserId,
    brandKey: null,
    dedupeKey: dedupeKey("billing_renewal_due", accountId, periodKey),
    data,
  });
}

export async function notifyFloatLow(
  admin: SupabaseClient,
  summary: FloatLowSummary,
  env: Record<string, string | undefined> = process.env,
  deps: NotifyDeps = {},
): Promise<void> {
  const alertUserId =
    typeof env.BILLING_ALERT_USER_ID === "string"
      ? env.BILLING_ALERT_USER_ID.trim()
      : "";
  if (!alertUserId) return;

  const threshold =
    typeof summary.minHeadroomUsd === "number" &&
    Number.isFinite(summary.minHeadroomUsd)
      ? summary.minHeadroomUsd
      : minHeadroomUsd(env);
  const now = deps.now ?? new Date();
  const bucket = String(Math.floor(now.getTime() / SIX_HOURS_MS));
  const appUrl = appUrlFor(env, deps);
  const enqueue = deps.enqueue ?? defaultEnqueueEmail;
  const readAlert = deps.readAlert ?? readBillingAlert;
  const writeAlert = deps.writeAlert ?? writeBillingAlert;

  for (const pool of summary.pools) {
    if (pool.headroomUsd === null || !Number.isFinite(pool.headroomUsd)) continue;
    if (!(pool.headroomUsd < threshold)) continue;
    const provider = String(pool.provider);
    const alertKey = `billing_float_low:${provider}`.slice(0, 100);

    let lastSentAt: string | null = null;
    try {
      const existing = await readAlert(admin, alertKey);
      lastSentAt = existing?.lastSentAt ?? null;
    } catch (err) {
      lastSentAt = null;
    }
    if (lastSentAt) {
      const lastMs = Date.parse(lastSentAt);
      const elapsed = now.getTime() - lastMs;
      if (Number.isFinite(lastMs) && elapsed >= 0 && elapsed < SIX_HOURS_MS) continue;
    }

    const data = buildBillingFloatLowData(
      { provider, headroom: pool.headroomUsd },
      { appUrl },
    );
    await enqueue(admin, {
      kind: "transactional",
      template: "billing_float_low",
      userId: alertUserId,
      brandKey: null,
      dedupeKey: dedupeKey("billing_float_low", provider, bucket),
      data,
    });
    try {
      await writeAlert(admin, {
        alertKey,
        state: String(pool.status ?? "low"),
        lastSentAt: now.toISOString(),
      });
    } catch (err) {
      console.warn("[billing] alert state write failed");
    }
  }
}
