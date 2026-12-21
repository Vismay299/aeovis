// F30-AC-23 — mirror billing accounts into F01 workspace spend caps.
//
// A billing-managed workspace's monthly cap is the worst-case provider budget
// for its plan (two brand scans plus its credits), the trial cap while on
// trial, and zero when the account cannot spend. `exempt` accounts and
// workspaces whose `billing` flag is off are never touched.

import type { SupabaseClient } from "@supabase/supabase-js";
import { monthlyCapUsd } from "../../shared/billing/providerBudget.ts";
import { isFeatureEnabled } from "../features/flags.ts";
import { createAccountStore, type AccountStatus, type AccountStore } from "./accounts.ts";

const DEFAULT_TRIAL_CAP_USD = 2;
const MISSING_SYNC_SCAN_LIMIT = 1000;
export const MISSING_SPEND_LIMIT_ACCOUNTS = 200;

export type BillingFlagFn = (name: "billing", brandKey: string) => Promise<boolean>;

export type SyncSpendLimitsDeps = {
  isFeatureEnabled?: BillingFlagFn;
  store?: AccountStore;
};

function trialCapUsd(env: Record<string, string | undefined>): number {
  const raw = env.BILLING_TRIAL_CAP_USD;
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_TRIAL_CAP_USD;
  const value = Number(raw.trim());
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_TRIAL_CAP_USD;
}

function maySpend(status: AccountStatus): boolean {
  return status === "active" || status === "past_due" || status === "comped";
}

export async function syncSpendLimits(
  admin: SupabaseClient,
  accountId: string,
  env: Record<string, string | undefined> = process.env,
  deps: SyncSpendLimitsDeps = {},
): Promise<{ updated: number }> {
  const store = deps.store ?? createAccountStore(admin);
  const account = await store.get(accountId);
  if (!account || account.status === "exempt") return { updated: 0 };

  const workspaces = await store.workspaces(accountId);
  if (workspaces.length === 0) return { updated: 0 };

  const flagEnabled =
    deps.isFeatureEnabled ?? ((name: "billing", brandKey: string) => isFeatureEnabled(name, brandKey, { env }));
  const enabledWorkspaces = [];
  for (const workspace of workspaces) {
    if (await flagEnabled("billing", workspace.brandKey)) enabledWorkspaces.push(workspace);
  }
  if (enabledWorkspaces.length === 0) return { updated: 0 };

  const balance = await store.balance(accountId);
  const trialCap = trialCapUsd(env);
  const planCap = maySpend(account.status)
    ? monthlyCapUsd({
        brands: account.brands,
        creditsPerMonth: account.creditsPerMonth,
        topupCredits: balance.topupRemaining,
        env,
      })
    : 0;

  const updatedAt = new Date().toISOString();
  const rows = enabledWorkspaces.map((workspace) => {
    let cap: number;
    if (workspace.slotState !== "active") cap = 0;
    else if (account.status === "trial") cap = trialCap;
    else if (maySpend(account.status)) cap = planCap;
    else cap = 0;
    return {
      brand_key: workspace.brandKey,
      daily_cap_usd: null,
      monthly_cap_usd: cap,
      updated_by: "billing",
      updated_at: updatedAt,
    };
  });

  const { error } = await admin
    .from("workspace_spend_limits")
    .upsert(rows, { onConflict: "brand_key" });
  if (error) throw new Error(error.message);
  return { updated: rows.length };
}

/**
 * F30-AC-23 (R3-F4): workspaces attached lazily (for example a trial account
 * created by the first quote) have no spend-limit row written by billing yet.
 * Sync up to `MISSING_SPEND_LIMIT_ACCOUNTS` such accounts per credit tick,
 * only when they have at least one billing-enabled workspace.
 */
export async function syncMissingSpendLimits(
  admin: SupabaseClient,
  env: Record<string, string | undefined> = process.env,
  deps: SyncSpendLimitsDeps = {},
): Promise<{ updated: number }> {
  const store = deps.store ?? createAccountStore(admin);
  const flagEnabled =
    deps.isFeatureEnabled ?? ((name: "billing", brandKey: string) => isFeatureEnabled(name, brandKey, { env }));
  const groups = await store.accountsMissingBillingSpendLimits(MISSING_SYNC_SCAN_LIMIT);
  let updated = 0;
  for (const group of groups) {
    if (updated >= MISSING_SPEND_LIMIT_ACCOUNTS) break;
    let enabled = false;
    for (const brandKey of group.brandKeys) {
      if (await flagEnabled("billing", brandKey)) {
        enabled = true;
        break;
      }
    }
    if (!enabled) continue;
    await syncSpendLimits(admin, group.accountId, env, { isFeatureEnabled: flagEnabled, store });
    updated += 1;
  }
  return { updated };
}
