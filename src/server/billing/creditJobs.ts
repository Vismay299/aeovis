// F30 §6.2 — billing.credits periodic (every 60 s) and the billing.credits.tick
// system job that settles subject holds, expires buckets, grants monthly plan
// credits, applies due paid renewals, and re-syncs spend caps for the accounts
// whose credits changed (plus newly attached workspaces that have no billing cap).

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../shared/supabase/admin.js";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../features/flags.ts";
import { enqueueSystemJob } from "../jobs/enqueue.ts";
import type { EnqueueDeps } from "../jobs/enqueue.ts";
import { definePeriodic, listPeriodics } from "../jobs/periodic.ts";
import { defineJob, getJobDefinition } from "../jobs/registry.ts";
import { jobStore } from "../jobs/store.ts";
import type { JobStore } from "../jobs/store.ts";
import { DB_STEP } from "../jobs/stepConfigs.ts";
import { createAccountStore } from "./accounts.ts";
import {
  syncMissingSpendLimits,
  syncSpendLimits,
  type BillingFlagFn,
} from "./spendLimits.ts";

export const BILLING_CREDITS_PERIODIC = "billing.credits";
export const BILLING_CREDITS_TICK_KIND = "billing.credits.tick";
const SETTLE_LIMIT = 500;

export type BillingCreditJobDeps = {
  store?: JobStore | null;
  admin?: SupabaseClient | null;
  env?: Record<string, string | undefined> | null;
  now?: (() => Date) | null;
  selfContinue?: ((jobId: string) => unknown) | null;
  isFeatureEnabled?: BillingFlagFn | null;
};

let boundStore: JobStore | null = null;
let boundAdmin: SupabaseClient | null = null;
let boundEnv: Record<string, string | undefined> | null = null;
let boundNow: (() => Date) | null = null;
let boundSelfContinue: ((jobId: string) => unknown) | null = null;
let boundIsFeatureEnabled: BillingFlagFn | null = null;

const activeStore = (): JobStore => boundStore ?? jobStore();
const activeAdmin = (): SupabaseClient | null => boundAdmin ?? getSupabaseAdmin();
const activeEnv = (): Record<string, string | undefined> => boundEnv ?? process.env;
const activeNow = (): Date => (boundNow ?? (() => new Date()))();

function minuteSlot(now: Date): string {
  return now.toISOString().slice(0, 16);
}

function jobDefined(kind: string): boolean {
  return getJobDefinition(kind) !== undefined;
}

function periodicDefined(name: string): boolean {
  return listPeriodics().some((task) => task.name === name);
}

export function registerBillingCreditJobs(deps: BillingCreditJobDeps = {}): void {
  if ("store" in deps) boundStore = deps.store ?? null;
  if ("admin" in deps) boundAdmin = deps.admin ?? null;
  if ("env" in deps) boundEnv = deps.env ?? null;
  if ("now" in deps) boundNow = deps.now ?? null;
  if ("selfContinue" in deps) boundSelfContinue = deps.selfContinue ?? null;
  if ("isFeatureEnabled" in deps) boundIsFeatureEnabled = deps.isFeatureEnabled ?? null;

  if (!jobDefined(BILLING_CREDITS_TICK_KIND)) {
    defineJob(
      BILLING_CREDITS_TICK_KIND,
      async (ctx) => {
        const admin = activeAdmin();
        if (!admin) {
          throw new AppError(503, "database_unavailable", "Database is unavailable.");
        }
        const env = activeEnv();
        const now = activeNow();
        const store = createAccountStore(admin);
        const flagEnabled: BillingFlagFn =
          boundIsFeatureEnabled ??
          ((name, brandKey) => defaultIsFeatureEnabled(name, brandKey, { env }));
        const spendDeps = { isFeatureEnabled: flagEnabled };

        const settled = await ctx.step.do("settle-subject-holds", DB_STEP, () =>
          store.settleSubjectHolds(SETTLE_LIMIT),
        );
        const expiringAccounts = await store.accountsWithExpiringCredits(now);
        const expired = await ctx.step.do("expire-credits", DB_STEP, () =>
          store.expireCredits(now),
        );
        const grantAccounts = await store.accountsDueForMonthlyGrant(now);
        const granted = await ctx.step.do("monthly-grants", DB_STEP, () =>
          store.monthlyGrants(now),
        );
        const renewalAccounts = await store.accountsWithUnappliedPaidRenewals();
        const renewalsApplied = await ctx.step.do("apply-due-renewals", DB_STEP, () =>
          store.applyDueRenewals(now),
        );

        const changed = new Set<string>();
        if (expired > 0) for (const accountId of expiringAccounts) changed.add(accountId);
        if (granted > 0) for (const accountId of grantAccounts) changed.add(accountId);
        if (renewalsApplied > 0) for (const accountId of renewalAccounts) changed.add(accountId);

        let synced = 0;
        if (changed.size > 0) {
          synced = await ctx.step.do("sync-spend-limits", DB_STEP, async () => {
            let count = 0;
            for (const accountId of [...changed].sort()) {
              const account = await store.get(accountId);
              if (!account || account.status === "exempt") continue;
              const outcome = await syncSpendLimits(admin, accountId, env, spendDeps);
              if (outcome.updated > 0) count += 1;
            }
            return count;
          });
        }

        const missing = await ctx.step.do("sync-missing-spend-limits", DB_STEP, () =>
          syncMissingSpendLimits(admin, env, { store, isFeatureEnabled: flagEnabled }),
        );

        return { result: { settled, expired, granted, renewalsApplied, synced, missingSynced: missing.updated } };
      },
      { deadlineSeconds: 900 },
    );
  }

  if (!periodicDefined(BILLING_CREDITS_PERIODIC)) {
    definePeriodic({
      name: BILLING_CREDITS_PERIODIC,
      everySeconds: 60,
      run: async (now) => {
        const enqueueDeps: EnqueueDeps = { store: activeStore() };
        if (boundSelfContinue) enqueueDeps.selfContinue = boundSelfContinue;
        await enqueueSystemJob(
          BILLING_CREDITS_TICK_KIND,
          {},
          { dedupeKey: `${BILLING_CREDITS_PERIODIC}:${minuteSlot(now)}` },
          enqueueDeps,
        );
      },
    });
  }
}

export function resetBillingCreditJobDeps(): void {
  boundStore = null;
  boundAdmin = null;
  boundEnv = null;
  boundNow = null;
  boundSelfContinue = null;
  boundIsFeatureEnabled = null;
}

registerBillingCreditJobs();
