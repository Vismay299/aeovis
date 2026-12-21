// F30 §6.2 — billing account store. Wraps the migration 185–187 tables and RPCs
// and maps snake_case rows to the camelCase shapes every billing module uses.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { BillingInterval, BillingMode, Currency } from "../../shared/billing/plans.ts";

export type AccountStatus =
  | "trial"
  | "active"
  | "past_due"
  | "halted"
  | "cancelled"
  | "comped"
  | "exempt";

export type SubjectKind =
  | "job"
  | "scan_job"
  | "explore_run"
  | "site_audit"
  | "rank_check_run"
  | "content_job";

export type BillingAccount = {
  id: string;
  ownerUserId: string | null; // null once the owner user is deleted (ON DELETE SET NULL)
  status: AccountStatus;
  billingMode: BillingMode | null;
  currency: Currency | null;
  interval: BillingInterval | null;
  brands: number;
  creditsPerMonth: number;
  priceMinor: number | null;
  taxMinor: number | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  nextGrantAt: string | null;
  pendingBrands: number | null;
  pendingCredits: number | null;
  pendingEffectiveAt: string | null;
  reauthSubscriptionId: string | null;
  cancelAtPeriodEnd: boolean;
  trialScanUsed: boolean;
  billingEmail: string | null;
  billingName: string | null;
  billingCountry: string | null;
  gstin: string | null;
  compNote: string | null;
  creditsLowNotifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type CreditBalance = {
  available: number;
  held: number;
  planRemaining: number;
  topupRemaining: number;
  nextExpiry: string | null;
};

export type AccountWorkspace = {
  brandKey: string;
  displayName: string;
  slotState: "active" | "over_limit";
  attachedAt: string;
};

export type HoldResult = {
  granted: boolean;
  holdId: string | null;
  existing: boolean;
  available: number;
  reason?: "insufficient_credits" | "idempotency_mismatch";
};

export type SettleResult = {
  status: "debited" | "released" | "held";
  debited: number;
  released: number;
};

export type GrantSource = "plan" | "upgrade" | "topup" | "trial" | "adjustment";

export type UnifiedSettleResult = {
  debited: number;
  released: number;
  unclaimed: number;
};

export type LedgerRow = {
  kind: string;
  credits: number;
  availableDelta: number;
  action: string | null;
  brandKey: string | null;
  note: string | null;
  createdAt: string;
};

type Raw = Record<string, unknown>;

function asObject(value: unknown): Raw {
  return value !== null && typeof value === "object" ? (value as Raw) : {};
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function asNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function asNumber(value: unknown, fallback: number): number {
  const n = asNumberOrNull(value);
  return n === null ? fallback : n;
}

export function toBillingAccount(raw: unknown): BillingAccount {
  const row = asObject(raw);
  const billingMode = row.billing_mode === "subscription" || row.billing_mode === "invoice" ? row.billing_mode : null;
  const currency = row.currency === "INR" || row.currency === "USD" ? row.currency : null;
  const interval = row.billing_interval === "month" || row.billing_interval === "year" ? row.billing_interval : null;
  const status = (typeof row.status === "string" ? row.status : "trial") as AccountStatus;
  return {
    id: asString(row.id) ?? "",
    ownerUserId: asString(row.owner_user_id),
    status,
    billingMode,
    currency,
    interval,
    brands: asNumber(row.brands, 1),
    creditsPerMonth: asNumber(row.credits_per_month, 0),
    priceMinor: asNumberOrNull(row.price_minor),
    taxMinor: asNumberOrNull(row.tax_minor),
    currentPeriodStart: asString(row.current_period_start),
    currentPeriodEnd: asString(row.current_period_end),
    nextGrantAt: asString(row.next_grant_at),
    pendingBrands: asNumberOrNull(row.pending_brands),
    pendingCredits: asNumberOrNull(row.pending_credits),
    pendingEffectiveAt: asString(row.pending_effective_at),
    reauthSubscriptionId: asString(row.reauth_subscription_id),
    cancelAtPeriodEnd: row.cancel_at_period_end === true,
    trialScanUsed: row.trial_scan_used === true,
    billingEmail: asString(row.billing_email),
    billingName: asString(row.billing_name),
    billingCountry: asString(row.billing_country),
    gstin: asString(row.gstin),
    compNote: asString(row.comp_note),
    creditsLowNotifiedAt: asString(row.credits_low_notified_at),
    createdAt: asString(row.created_at) ?? "",
    updatedAt: asString(row.updated_at) ?? "",
  };
}

function toBalance(raw: unknown): CreditBalance {
  const row = asObject(raw);
  return {
    available: asNumber(row.available, 0),
    held: asNumber(row.held, 0),
    planRemaining: asNumber(row.plan_remaining, 0),
    topupRemaining: asNumber(row.topup_remaining, 0),
    nextExpiry: asString(row.next_expiry),
  };
}

function errorMessage(error: { message?: unknown } | null | undefined): string {
  return error && typeof error.message === "string" ? error.message : "billing database error";
}

export function createAccountStore(admin: SupabaseClient) {
  async function rpc(name: string, args: Record<string, unknown>): Promise<unknown> {
    const { data, error } = await admin.rpc(name, args);
    if (error) throw new Error(errorMessage(error));
    return data;
  }

  return {
    async accountIdForBrand(brandKey: string): Promise<string | null> {
      const data = await rpc("billing_account_for_brand", { p_brand: brandKey });
      return typeof data === "string" && data.length > 0 ? data : null;
    },

    async get(accountId: string): Promise<BillingAccount | null> {
      const { data, error } = await admin
        .from("billing_accounts")
        .select("*")
        .eq("id", accountId)
        .maybeSingle();
      if (error) throw new Error(errorMessage(error));
      return data ? toBillingAccount(data) : null;
    },

    async getByOwner(userId: string): Promise<BillingAccount | null> {
      const { data, error } = await admin
        .from("billing_accounts")
        .select("*")
        .eq("owner_user_id", userId)
        .maybeSingle();
      if (error) throw new Error(errorMessage(error));
      return data ? toBillingAccount(data) : null;
    },

    async update(accountId: string, patch: Record<string, unknown>): Promise<void> {
      const { error } = await admin
        .from("billing_accounts")
        .update(patch)
        .eq("id", accountId);
      if (error) throw new Error(errorMessage(error));
    },

    async workspaces(accountId: string): Promise<AccountWorkspace[]> {
      const { data, error } = await admin
        .from("billing_account_workspaces")
        .select("brand_key, slot_state, attached_at, customer_brands(display_name)")
        .eq("account_id", accountId)
        .order("attached_at", { ascending: true });
      if (error) throw new Error(errorMessage(error));
      const rows = Array.isArray(data) ? data : [];
      return rows.map((raw) => {
        const row = asObject(raw);
        const embedded = row.customer_brands;
        const brand = Array.isArray(embedded) ? embedded[0] : embedded;
        const displayName = asString(asObject(brand).display_name) ?? asString(row.brand_key) ?? "";
        const slotState = row.slot_state === "over_limit" ? "over_limit" : "active";
        return {
          brandKey: asString(row.brand_key) ?? "",
          displayName,
          slotState,
          attachedAt: asString(row.attached_at) ?? "",
        };
      });
    },

    async slotFor(brandKey: string): Promise<"active" | "over_limit" | null> {
      const { data, error } = await admin
        .from("billing_account_workspaces")
        .select("slot_state")
        .eq("brand_key", brandKey)
        .maybeSingle();
      if (error) throw new Error(errorMessage(error));
      if (!data) return null;
      const state = asObject(data).slot_state;
      return state === "active" || state === "over_limit" ? state : null;
    },

    async chooseActiveBrands(accountId: string, brandKeys: string[]): Promise<void> {
      await rpc("billing_choose_active_brands", { p_account: accountId, p_brands: brandKeys });
    },

    async setSlotStates(accountId: string): Promise<void> {
      await rpc("billing_set_slot_states", { p_account: accountId });
    },

    async balance(accountId: string): Promise<CreditBalance> {
      const data = await rpc("billing_account_balance", { p_account: accountId });
      return toBalance(data);
    },

    async grant(i: {
      accountId: string;
      source: GrantSource;
      credits: number;
      ref: string;
      expiresAt: string;
      periodStart?: string | null;
      note?: string;
    }): Promise<{ bucketId: string; created: boolean }> {
      const data = await rpc("billing_grant_credits", {
        p_account: i.accountId,
        p_source: i.source,
        p_credits: i.credits,
        p_ref: i.ref,
        p_expires_at: i.expiresAt,
        p_period_start: i.periodStart ?? null,
        p_note: i.note ?? null,
      });
      const row = asObject(data);
      return {
        bucketId: asString(row.bucket_id) ?? "",
        created: row.created === true,
      };
    },

    async adjust(i: {
      accountId: string;
      delta: number;
      note: string;
      ref: string;
    }): Promise<{ available: number }> {
      const data = await rpc("billing_adjust_credits", {
        p_account: i.accountId,
        p_delta: i.delta,
        p_note: i.note,
        p_ref: i.ref,
      });
      return { available: asNumber(asObject(data).available, 0) };
    },

    async hold(i: {
      accountId: string;
      brandKey: string;
      action: string;
      credits: number;
      idempotencyKey: string;
      subject?: { kind: SubjectKind; id: string } | null;
    }): Promise<HoldResult> {
      const data = await rpc("billing_hold_credits", {
        p_account: i.accountId,
        p_brand: i.brandKey,
        p_action: i.action,
        p_credits: i.credits,
        p_idempotency: i.idempotencyKey,
        p_subject_kind: i.subject?.kind ?? null,
        p_subject_id: i.subject?.id ?? null,
      });
      const row = asObject(data);
      const result: HoldResult = {
        granted: row.granted === true,
        holdId: asString(row.hold_id),
        existing: row.existing === true,
        available: asNumber(row.available, 0),
      };
      if (row.reason === "insufficient_credits" || row.reason === "idempotency_mismatch") {
        result.reason = row.reason;
      }
      return result;
    },

    async attach(holdId: string, subject: { kind: SubjectKind; id: string }): Promise<boolean> {
      const data = await rpc("billing_attach_hold", {
        p_hold: holdId,
        p_subject_kind: subject.kind,
        p_subject_id: subject.id,
      });
      return data === true;
    },

    async settle(holdId: string, creditsUsed: number, reason?: string): Promise<SettleResult> {
      const data = await rpc("billing_settle_hold", {
        p_hold: holdId,
        p_credits_used: creditsUsed,
        p_reason: reason ?? null,
      });
      const row = asObject(data);
      const status =
        row.status === "debited" || row.status === "released" || row.status === "held"
          ? row.status
          : "held";
      return {
        status,
        debited: asNumber(row.debited, 0),
        released: asNumber(row.released, 0),
      };
    },

    async claimIncludedScan(i: {
      brandKey: string;
      scanJobId: string;
      weekStart: string;
      trial: boolean;
    }): Promise<boolean> {
      const data = await rpc("billing_claim_included_scan", {
        p_brand: i.brandKey,
        p_scan_job: i.scanJobId,
        p_week_start: i.weekStart,
        p_trial: i.trial,
      });
      return data === true;
    },

    async unclaimIncludedScan(scanJobId: string): Promise<boolean> {
      const data = await rpc("billing_unclaim_included_scan", { p_scan_job: scanJobId });
      return data === true;
    },

    async settleSubjectHolds(limit = 200): Promise<UnifiedSettleResult> {
      const data = await rpc("billing_settle_subject_holds", { p_limit: limit });
      const row = asObject(data);
      return {
        debited: asNumber(row.debited, 0),
        released: asNumber(row.released, 0),
        unclaimed: asNumber(row.unclaimed, 0),
      };
    },

    async expireCredits(now?: Date): Promise<number> {
      const at = now ?? new Date();
      const data = await rpc("billing_expire_credits", { p_now: at.toISOString() });
      return asNumber(data, 0);
    },

    async monthlyGrants(now?: Date): Promise<number> {
      const at = now ?? new Date();
      const data = await rpc("billing_monthly_grants", { p_now: at.toISOString() });
      return asNumber(data, 0);
    },

    async applyDueRenewals(now?: Date): Promise<number> {
      const at = now ?? new Date();
      const data = await rpc("billing_apply_due_renewals", { p_now: at.toISOString() });
      return asNumber(data, 0);
    },

    async accountsWithExpiringCredits(now: Date): Promise<string[]> {
      const { data, error } = await admin
        .from("credit_buckets")
        .select("account_id")
        .lte("expires_at", now.toISOString())
        .gt("remaining", 0);
      if (error) throw new Error(errorMessage(error));
      const ids = new Set<string>();
      for (const raw of Array.isArray(data) ? data : []) {
        const id = asString(asObject(raw).account_id);
        if (id) ids.add(id);
      }
      return [...ids];
    },

    async accountsDueForMonthlyGrant(now: Date): Promise<string[]> {
      const { data, error } = await admin
        .from("billing_accounts")
        .select("id, status, billing_interval, current_period_end, next_grant_at")
        .in("status", ["active", "past_due", "comped"])
        .lte("next_grant_at", now.toISOString());
      if (error) throw new Error(errorMessage(error));
      const ids: string[] = [];
      for (const raw of Array.isArray(data) ? data : []) {
        const row = asObject(raw);
        const id = asString(row.id);
        if (!id) continue;
        const status = typeof row.status === "string" ? row.status : "";
        const interval = row.billing_interval === "year" ? "year" : "month";
        const endRaw = asString(row.current_period_end);
        if (status !== "comped" && interval === "year" && endRaw !== null) {
          const endMs = Date.parse(endRaw);
          const grantRaw = asString(row.next_grant_at);
          const grantMs = grantRaw === null ? NaN : Date.parse(grantRaw);
          if (!Number.isFinite(endMs) || !Number.isFinite(grantMs) || !(grantMs < endMs)) {
            continue;
          }
        }
        ids.push(id);
      }
      return ids;
    },

    async accountsWithUnappliedPaidRenewals(): Promise<string[]> {
      const { data, error } = await admin
        .from("billing_orders")
        .select("account_id, applied_at")
        .eq("kind", "renewal")
        .eq("status", "paid");
      if (error) throw new Error(errorMessage(error));
      const ids = new Set<string>();
      for (const raw of Array.isArray(data) ? data : []) {
        const row = asObject(raw);
        if (asString(row.applied_at) !== null) continue;
        const accountId = asString(row.account_id);
        if (accountId) ids.add(accountId);
      }
      return [...ids];
    },

    async accountsMissingBillingSpendLimits(
      limit: number,
    ): Promise<Array<{ accountId: string; brandKeys: string[] }>> {
      const [workspacesResult, limitsResult] = await Promise.all([
        admin
          .from("billing_account_workspaces")
          .select("account_id, brand_key")
          .order("attached_at", { ascending: true }),
        admin
          .from("workspace_spend_limits")
          .select("brand_key")
          .eq("updated_by", "billing"),
      ]);
      if (workspacesResult.error) throw new Error(errorMessage(workspacesResult.error));
      if (limitsResult.error) throw new Error(errorMessage(limitsResult.error));
      const synced = new Set<string>();
      for (const raw of Array.isArray(limitsResult.data) ? limitsResult.data : []) {
        const brandKey = asString(asObject(raw).brand_key);
        if (brandKey) synced.add(brandKey);
      }
      const grouped = new Map<string, string[]>();
      for (const raw of Array.isArray(workspacesResult.data) ? workspacesResult.data : []) {
        const row = asObject(raw);
        const accountId = asString(row.account_id);
        const brandKey = asString(row.brand_key);
        if (!accountId || !brandKey || synced.has(brandKey)) continue;
        const list = grouped.get(accountId);
        if (list) list.push(brandKey);
        else grouped.set(accountId, [brandKey]);
      }
      const capped = Math.max(0, Math.floor(limit));
      return [...grouped.entries()]
        .slice(0, capped)
        .map(([accountId, brandKeys]) => ({ accountId, brandKeys }));
    },

    async usage(accountId: string, sinceIso: string): Promise<Array<{ action: string; credits: number }>> {
      const { data, error } = await admin
        .from("credit_ledger")
        .select("action, credits")
        .eq("account_id", accountId)
        .eq("kind", "debit")
        .gte("created_at", sinceIso);
      if (error) throw new Error(errorMessage(error));
      const totals = new Map<string, number>();
      for (const raw of Array.isArray(data) ? data : []) {
        const row = asObject(raw);
        const action = asString(row.action) ?? "";
        totals.set(action, (totals.get(action) ?? 0) + asNumber(row.credits, 0));
      }
      return [...totals.entries()].map(([action, credits]) => ({ action, credits }));
    },

    async recentLedger(accountId: string, limit: number): Promise<LedgerRow[]> {
      const { data, error } = await admin
        .from("credit_ledger")
        .select("kind, credits, available_delta, action, brand_key, note, created_at")
        .eq("account_id", accountId)
        .eq("kind", "debit")
        .order("created_at", { ascending: false })
        .limit(limit);
      if (error) throw new Error(errorMessage(error));
      return (Array.isArray(data) ? data : []).map((raw) => {
        const row = asObject(raw);
        return {
          kind: asString(row.kind) ?? "",
          credits: asNumber(row.credits, 0),
          availableDelta: asNumber(row.available_delta, 0),
          action: asString(row.action),
          brandKey: asString(row.brand_key),
          note: asString(row.note),
          createdAt: asString(row.created_at) ?? "",
        };
      });
    },

    async listForOps(): Promise<BillingAccount[]> {
      const { data, error } = await admin
        .from("billing_accounts")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) throw new Error(errorMessage(error));
      return (Array.isArray(data) ? data : []).map(toBillingAccount);
    },

    async accountSpend(defaultSinceIso: string): Promise<Map<string, number>> {
      const data = await rpc("billing_account_spend", { p_default_since: defaultSinceIso });
      const map = new Map<string, number>();
      for (const raw of Array.isArray(data) ? data : []) {
        const row = asObject(raw);
        const accountId = asString(row.account_id);
        if (!accountId) continue;
        map.set(accountId, asNumber(row.spent_usd, 0));
      }
      return map;
    },
  };
}

export type AccountStore = ReturnType<typeof createAccountStore>;
