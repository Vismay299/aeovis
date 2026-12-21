// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/server/features/rank-tracking/services/rankCheckRunGuards.ts
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import { AppError } from "../http/appError.ts";
import { getJobStatus } from "../../server/jobs/status.ts";
import { enqueueJob } from "../../server/jobs/enqueue.ts";
import { createRankTrackingRepository } from "./repository.ts";
import type { PriceQuote } from "../pricing.ts";
import { devicesCount } from "../rank-tracking.ts";
import { beginCharge, type CreditCharge } from "../../server/billing/credits.ts";
import { getBillingState, type BillingState } from "../../server/billing/state.ts";
import { rateFor } from "../billing/rateCard.ts";

export type RunGuardsDeps = {
  repo?: ReturnType<typeof createRankTrackingRepository>;
  getJobStatus?: typeof getJobStatus;
  enqueueJob?: typeof enqueueJob;
  admin?: any;
  env?: Record<string, string | undefined>;
  getBillingState?: typeof getBillingState;
  beginCharge?: typeof beginCharge;
  rateFor?: typeof rateFor;
};

export type RunRow = any;

export interface RankRunView {
  id: string;
  status: string;
  trigger: string;
  method: string;
  phase: string | null;
  keywordsTotal: number;
  keywordsChecked: number;
  isSubsetRun: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  startedAt: string;
  completedAt: string | null;
  maybeStale: boolean;
  staleReason: string | null;
  pollAfterSeconds: number | null;
}

export async function staleReason(
  run: any,
  deps?: RunGuardsDeps,
): Promise<string | null> {
  const getStatus = deps?.getJobStatus ?? getJobStatus;
  if (run.status === "completed" || run.status === "failed") return "Run already finished";
  if (!run.job_id) {
    const age = Date.now() - new Date(run.started_at).getTime();
    if (age < 60000) return null;
    return "The check never started";
  }
  try {
    const job = await getStatus(run.job_id);
    if (["completed", "partial", "failed", "cancelled"].includes(job.status)) {
      return "The check stopped without finishing";
    }
  } catch {
    return "The check's job was not found";
  }
  return null;
}

export async function failRunIfActive(
  brandKey: string,
  runId: string,
  code: string,
  message: string,
  deps?: RunGuardsDeps & { repo?: ReturnType<typeof createRankTrackingRepository> },
): Promise<void> {
  const repo = deps?.repo ?? createRankTrackingRepository((deps as any)?.admin);
  try {
    // Never overwrite a run that already finished (e.g. run_superseded).
    const current = await repo.getRun(brandKey, runId);
    if (!current || (current.status !== "pending" && current.status !== "running")) return;
    await repo.updateRun(brandKey, runId, {
      status: "failed",
      completed_at: new Date().toISOString(),
      error_code: code,
      error_message: message,
    } as any);
  } catch {
    // ignore
  }
}

export async function beginRankCheckRun(
  ws: { brandKey: string; userId: string | null },
  i: {
    configId: string;
    trigger: "manual" | "scheduled";
    keywordIds?: string[];
    approvedMaxUsd: number;
    quote?: PriceQuote;
  },
  deps?: RunGuardsDeps & { admin?: any; repo?: ReturnType<typeof createRankTrackingRepository> },
): Promise<{ ok: true; runId: string; jobId: string } | { ok: false; reason: "already_running"; activeRunId: string | null }> {
  const repo = deps?.repo ?? createRankTrackingRepository(deps?.admin);
  const enqueue = deps?.enqueueJob ?? enqueueJob;
  const env = deps?.env ?? process.env;
  const admin = deps?.admin ?? null;
  const refundCharge = async (charge: CreditCharge | null, reason: string) => {
    if (!charge) return;
    try {
      await charge.refund(reason);
    } catch (refundErr) {
      console.error(`[rank-tracking] credit refund failed ${reason}:`, refundErr);
    }
  };
  // Billing-managed workspaces hold the check's credits in beginRankCheckRun so
  // manual and scheduled runs charge identically (F30-AC-10/13). With billing
  // off (or no admin in unit tests) this makes no billing call.
  const state: BillingState =
    deps?.getBillingState || admin
      ? await (deps?.getBillingState ?? getBillingState)(admin, ws.brandKey, { env })
      : { managed: false };
  for (let attempt = 0; attempt < 2; attempt++) {
    const runId = crypto.randomUUID();
    const method = i.trigger === "scheduled" ? "queued" : "live";
    let charge: CreditCharge | null = null;
    if (state.managed) {
      if (!state.canSpend) {
        const code =
          state.slot === "active" ? "subscription_required" : "brand_slot_required";
        throw new AppError(
          402,
          code,
          code === "brand_slot_required"
            ? "This workspace is not covered by your plan."
            : "Your plan is not active.",
          {
            recovery:
              code === "brand_slot_required"
                ? "Add a brand to your plan or choose it as an active brand in Settings → Billing."
                : "Choose a plan in Settings → Billing to keep running this.",
          },
        );
      }
      const quote = i.quote;
      let checks = 0;
      if (quote && Array.isArray(quote.units)) {
        checks = quote.units.find((unit) => unit.key === "checks")?.count ?? 0;
      } else {
        try {
          const [config, keywords] = await Promise.all([
            repo.getConfig(ws.brandKey, i.configId),
            repo.listKeywords(ws.brandKey, i.configId),
          ]);
          checks =
            (Array.isArray(keywords) ? keywords.length : 0) *
            devicesCount(((config as any)?.devices ?? "mobile") as "mobile" | "desktop" | "both");
        } catch {
          checks = 0;
        }
      }
      const rateEntry = (deps?.rateFor ?? rateFor)("rank_tracking.check.run");
      const credits = rateEntry
        ? rateEntry.credits({
            quote: {
              totalUsd: quote?.totalUsd ?? 0,
              units: [
                {
                  key: "keywords",
                  count:
                    quote?.units?.find((unit) => unit.key === "keywords")?.count ?? 0,
                },
                {
                  key: "devices",
                  count: quote?.units?.find((unit) => unit.key === "devices")?.count ?? 0,
                },
                { key: "checks", count: checks },
              ],
            },
            input: { configId: i.configId, keywordIds: i.keywordIds, method },
          })
        : 0;
      charge = await (deps?.beginCharge ?? beginCharge)(admin, {
        brandKey: ws.brandKey,
        accountId: state.accountId,
        action: "rank_tracking.check.run",
        credits,
        idempotencyKey: `rank_check:${runId}`,
        subject: { kind: "rank_check_run", id: runId },
      });
    }
    let ok = false;
    try {
      ok = await repo.tryCreateRun({
        brand_key: ws.brandKey,
        config_id: i.configId,
        id: runId,
        trigger: i.trigger,
        method,
        approved_max_usd: i.approvedMaxUsd,
        keyword_ids: i.keywordIds,
        created_by: ws.userId,
      } as any);
    } catch (err) {
      await refundCharge(charge, "rank_check_start_failed");
      throw err;
    }
    if (ok) {
      try {
        const { jobId } = await enqueue("rank_tracking.check", { runId }, {
          brandKey: ws.brandKey,
          singleActiveKey: "rank_tracking.check:" + i.configId,
          trigger: i.trigger,
          createdBy: ws.userId ?? undefined,
        } as any);
        await repo.updateRun(ws.brandKey, runId, { job_id: jobId } as any);
        return { ok: true, runId, jobId };
      } catch (err: any) {
        const conflict = err instanceof AppError && err.code === "job_already_running";
        await refundCharge(charge, conflict ? "job_already_running" : "job_start_failed");
        if (conflict) {
          await failRunIfActive(ws.brandKey, runId, "job_start_failed", "The check could not start.", { repo });
          return { ok: false, reason: "already_running", activeRunId: null };
        }
        await failRunIfActive(ws.brandKey, runId, "job_start_failed", "The check could not start.", { repo });
        throw err;
      }
    }
    // not inserted -> active run; this attempt's charge was never attached to a row
    await refundCharge(charge, "rank_check_already_running");
    const active = await repo.getActiveRun(ws.brandKey, i.configId);
    if (attempt === 0) {
      const sr = active ? await staleReason(active, deps) : null;
      if (sr) {
        if (active) await failRunIfActive(ws.brandKey, active.id, "stale_run", sr, { repo });
        continue;
      }
    }
    return { ok: false, reason: "already_running", activeRunId: active?.id ?? null };
  }
  const active = await repo.getActiveRun(ws.brandKey, i.configId);
  return { ok: false, reason: "already_running", activeRunId: active?.id ?? null };
}

export async function getLatestRunView(
  brandKey: string,
  configId: string,
  deps?: RunGuardsDeps & { admin?: any; repo?: ReturnType<typeof createRankTrackingRepository> },
): Promise<RankRunView | null> {
  const repo = deps?.repo ?? createRankTrackingRepository(deps?.admin);
  const run = await repo.getLatestRun(brandKey, configId);
  if (!run) return null;
  const sr = await staleReason(run, deps);
  let pollAfterSeconds: number | null = null;
  if (run.status === "pending" || run.status === "running") {
    if (run.phase === "checking" && run.method === "live") pollAfterSeconds = 3;
    else pollAfterSeconds = 20;
  }
  return {
    id: run.id,
    status: run.status,
    trigger: run.trigger,
    method: run.method,
    phase: run.phase,
    keywordsTotal: run.keywords_total,
    keywordsChecked: run.keywords_checked,
    isSubsetRun: run.is_subset_run,
    errorCode: run.error_code,
    errorMessage: run.error_message,
    startedAt: run.started_at,
    completedAt: run.completed_at,
    maybeStale: sr !== null,
    staleReason: sr,
    pollAfterSeconds,
  };
}
