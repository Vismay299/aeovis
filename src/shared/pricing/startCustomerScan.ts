import crypto from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { PriceQuote } from "../pricing.ts";
import { reserveSpend, releaseSpend } from "../spend/index.ts";
import { recordApproval } from "./pricedActions.ts";
import { createScanJob } from "../../server/db.js";
import { repairWorkflowStore } from "../../server/db/repairWorkflow.js";
import { DuplicateScanError } from "../../server/duplicateScan.js";
import { keepAlive } from "../../server/keepAlive.js";
import { runInBackground } from "../../server/background.js";
import { runScanChunk } from "../../server/workers/scanWorker.js";
import { AppError } from "../http/errors.ts";
import { startScanCharge, type CreditCharge } from "../../server/billing/credits.ts";
import { getBillingState } from "../../server/billing/state.ts";

export type ScanStartDeps = {
  reserveSpend?: typeof reserveSpend;
  releaseSpend?: typeof releaseSpend;
  createScanJob?: typeof createScanJob;
  recordApproval?: typeof recordApproval;
  repairWorkflowStore?: typeof repairWorkflowStore;
  keepAlive?: typeof keepAlive;
  runScanChunk?: (jobId: string) => Promise<unknown> | void;
  randomUUID?: () => string;
  getBillingState?: typeof getBillingState;
  startScanCharge?: typeof startScanCharge;
  env?: Record<string, string | undefined>;
  now?: () => Date;
};

async function unclaimIncludedScan(admin: SupabaseClient, jobId: string): Promise<void> {
  try {
    // Also resets trial_scan_used for a trial claim, so a failed start never burns the free scan.
    const { error } = await admin.rpc("billing_unclaim_included_scan", { p_scan_job: jobId });
    if (error) throw error;
  } catch (error) {
    // Best effort: a stuck included-scan row costs one week's included scan, never the job.
    console.error(`[customer] included scan unclaim failed for ${jobId}:`, error);
  }
}

export async function startCustomerScan(
  args: {
    admin: SupabaseClient;
    brandKey: string;
    userId?: string;
    quote: PriceQuote;
    approvedMaxUsd: number;
    source: "dialog" | "implicit";
    panelKey?: string;
    panelSnapshot?: any;
    brandDisplayName?: string;
    url?: string;
    legacy?: { industry?: string; competitors?: string };
    env?: Record<string, string | undefined>;
    now?: Date;
  },
  deps?: ScanStartDeps,
): Promise<{ jobId: string; approvedMaxUsd: number; quotedUsd: number }> {
  const panelKey = args.panelKey || "default";
  let panel = args.panelSnapshot;
  if (!panel) {
    const store = (deps?.repairWorkflowStore || repairWorkflowStore)(args.admin);
    const panels = await store.list(args.brandKey, "panel");
    panel = panels.find((p: any) => p.artifact_key === panelKey && p.state === "approved");
    if (!panel) {
      throw new AppError(
        409,
        "panel_not_approved",
        "Review and approve a question panel before starting measurement.",
      );
    }
  }

  const uuidGen = deps?.randomUUID || crypto.randomUUID;
  const jobId = uuidGen();
  const reserveFn = deps?.reserveSpend || reserveSpend;
  const releaseFn = deps?.releaseSpend || releaseSpend;
  const createJobFn = deps?.createScanJob || createScanJob;
  const recordApprovalFn = deps?.recordApproval || recordApproval;
  const keepAliveFn = deps?.keepAlive || keepAlive;
  const runScanChunkFn = deps?.runScanChunk || runScanChunk;

  const hold = await reserveFn({
    brandKey: args.brandKey,
    feature: "ai_visibility.scan" as any,
    estimateUsd: Math.max(args.quote.totalUsd, 0.000001),
    maxUsd: args.approvedMaxUsd,
    idempotencyKey: "scan:" + jobId,
    ttlSeconds: 86340,
    subject: { kind: "scan_job", id: jobId },
  });

  // A release that fails must not replace the error the caller is owed (a 409
  // for a running scan, a 500 otherwise); the hold expires on its own TTL.
  const releaseHold = async (reason: string) => {
    try {
      await releaseFn(hold.holdId, reason);
    } catch (releaseErr) {
      console.error(`[customer] spend release failed for ${args.brandKey}:`, releaseErr);
    }
  };

  // Billing-managed workspaces hold credits for the scan before its row exists;
  // a credit refusal releases the USD hold (F30-AC-11/13). Unmanaged workspaces
  // make no credit calls.
  const env = args.env ?? deps?.env ?? process.env;
  const now = args.now ?? (deps?.now ? deps.now() : new Date());
  let charge: CreditCharge | null = null;
  let included = false;
  try {
    const billingState = await (deps?.getBillingState ?? getBillingState)(
      args.admin,
      args.brandKey,
      { env },
    );
    if (billingState.managed) {
      const scanBilling = await (deps?.startScanCharge ?? startScanCharge)(args.admin, {
        brandKey: args.brandKey,
        scanJobId: jobId,
        engineAnswers:
          (args.quote as { engineAnswers?: Record<string, number> }).engineAnswers ?? {},
        questions: args.quote.units.find((unit) => unit.key === "questions")?.count ?? 0,
        now,
        env,
        state: billingState,
      });
      charge = scanBilling.charge;
      included = scanBilling.included;
    }
  } catch (error) {
    if (error instanceof AppError && error.status === 402) {
      await releaseHold("credits_refused");
      throw error;
    }
    await releaseHold("scan_create_failed");
    console.error(`[customer] scan billing failed for ${args.brandKey}:`, error);
    throw new AppError(500, "internal_error", "Could not start the scan. Please retry.");
  }

  try {
    await createJobFn({
      panelSnapshot: panel,
      measurementContext: panel?.payload?.context,
      brand: args.brandDisplayName || args.brandKey,
      brandKey: args.brandKey,
      url: args.url || "",
      industry: (args.legacy?.industry || "").trim(),
      competitors: (args.legacy?.competitors || "").trim(),
      jobId,
      approvedMaxUsd: args.approvedMaxUsd,
      priceQuote: args.quote,
    });
  } catch (error) {
    if (charge) {
      const reason =
        error instanceof DuplicateScanError ? "scan_already_running" : "scan_create_failed";
      try {
        await charge.refund(reason);
      } catch (refundErr) {
        console.error(`[customer] credit refund failed for ${args.brandKey}:`, refundErr);
      }
    }
    // The included-scan claim is keyed by the scan_job id; if the row was never
    // created the claim must not stick for the rest of the week.
    if (included) await unclaimIncludedScan(args.admin, jobId);
    if (error instanceof DuplicateScanError) {
      await releaseHold("scan_already_running");
      throw new AppError(
        409,
        "scan_already_running",
        "A scan is already running for this workspace.",
      );
    }
    await releaseHold("scan_create_failed");
    console.error(`[customer] scan creation failed for ${args.brandKey}:`, error);
    throw new AppError(500, "internal_error", "Could not start the scan. Please retry.");
  }

  try {
    await recordApprovalFn(args.admin, {
      brandKey: args.brandKey,
      action: "ai_visibility.scan.run",
      approvedMaxUsd: args.approvedMaxUsd,
      quote: args.quote,
      source: args.source,
      subject: { kind: "scan_job", id: jobId },
      approvedBy: args.userId,
    });
  } catch (approvalErr) {
    console.error(`[pricing] approval record failed ${jobId}:`, approvalErr);
  }

  runInBackground(
    { kind: "scan-chunk", jobId },
    async () => {
      await runScanChunkFn(jobId);
    },
    { hold: keepAliveFn },
  );

  return {
    jobId,
    approvedMaxUsd: args.approvedMaxUsd,
    quotedUsd: args.quote.totalUsd,
  };
}
