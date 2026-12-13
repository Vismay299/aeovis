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

export type ScanStartDeps = {
  reserveSpend?: typeof reserveSpend;
  releaseSpend?: typeof releaseSpend;
  createScanJob?: typeof createScanJob;
  recordApproval?: typeof recordApproval;
  repairWorkflowStore?: typeof repairWorkflowStore;
  keepAlive?: typeof keepAlive;
  runScanChunk?: (jobId: string) => Promise<unknown> | void;
  randomUUID?: () => string;
};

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
