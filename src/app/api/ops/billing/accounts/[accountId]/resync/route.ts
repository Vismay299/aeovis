/**
 * F30 §6.5 — `POST /api/ops/billing/accounts/[accountId]/resync`.
 *
 * Refreshes an account's latest Razorpay subscription and applies its status.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, toErrorResponse } from "../../../../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../../../../shared/supabase/admin.js";
import { resyncAccount } from "../../../../../../../server/billing/ops.ts";
import { opsAccountIdParam } from "../../../../../../../server/billing/ops.contract.ts";

export const dynamic = "force-dynamic";

export type OpsBillingResyncDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  now?: Date;
  resyncAccount?: typeof resyncAccount;
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> },
  deps: OpsBillingResyncDeps = {},
): Promise<Response> {
  try {
    const { accountId } = await params;
    const parsedId = opsAccountIdParam.safeParse(accountId);
    if (!parsedId.success) {
      throw new AppError(400, "invalid_request", "Invalid billing account id.");
    }
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const result = await (deps.resyncAccount ?? resyncAccount)(
      admin,
      { accountId: parsedId.data },
      { env, now: deps.now },
    );
    return jsonOk(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
