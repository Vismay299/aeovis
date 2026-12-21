// F30 §6.2 — whether a workspace is billing-managed, and its credit state.

import type { SupabaseClient } from "@supabase/supabase-js";
import { isFeatureEnabled } from "../features/flags.ts";
import {
  createAccountStore,
  type BillingAccount,
  type CreditBalance,
} from "./accounts.ts";

export type BillingState =
  | { managed: false }
  | {
      managed: true;
      accountId: string;
      account: BillingAccount;
      slot: "active" | "over_limit";
      balance: CreditBalance;
      canSpend: boolean;
    };

export type BillingStateDeps = {
  env?: Record<string, string | undefined>;
  isFeatureEnabled?: (name: "billing", brandKey: string) => Promise<boolean>;
  store?: ReturnType<typeof createAccountStore>;
};

/**
 * The ISO Monday (UTC) that starts the week containing `d`, as `YYYY-MM-DD`.
 */
export function weekStartUtc(d: Date): string {
  const day = d.getUTCDay(); // 0 = Sunday .. 6 = Saturday
  const daysSinceMonday = (day + 6) % 7;
  const monday = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate() - daysSinceMonday,
  );
  return new Date(monday).toISOString().slice(0, 10);
}

/**
 * A workspace is billing-managed only when the `billing` flag is on for it, it
 * has an account, and that account is not `exempt`. With the flag off this
 * makes no billing database call at all, so unmanaged behaviour is unchanged.
 */
export async function getBillingState(
  admin: SupabaseClient,
  brandKey: string,
  deps?: BillingStateDeps,
): Promise<BillingState> {
  const enabled = deps?.isFeatureEnabled
    ? await deps.isFeatureEnabled("billing", brandKey)
    : await isFeatureEnabled("billing", brandKey, deps?.env ? { env: deps.env } : undefined);
  if (!enabled) return { managed: false };

  const store = deps?.store ?? createAccountStore(admin);
  const accountId = await store.accountIdForBrand(brandKey);
  if (!accountId) return { managed: false };

  const account = await store.get(accountId);
  if (!account || account.status === "exempt") return { managed: false };

  const slot = (await store.slotFor(brandKey)) === "active" ? "active" : "over_limit";
  const balance = await store.balance(accountId);
  const canSpend =
    slot === "active" &&
    (account.status === "active" ||
      account.status === "past_due" ||
      account.status === "comped");

  return { managed: true, accountId, account, slot, balance, canSpend };
}
