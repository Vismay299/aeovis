/**
 * F30 §6.5 — `POST /api/ops/billing/balances/refresh`.
 *
 * Fetches both provider balances now, stores snapshots, evaluates the float
 * (including auto-pause) and returns `{ float }`.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, toErrorResponse } from "../../../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../../../shared/supabase/admin.js";
import { evaluateFloat } from "../../../../../../server/billing/float.ts";

export const dynamic = "force-dynamic";

export type OpsBillingRefreshDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  now?: Date;
  evaluateFloat?: typeof evaluateFloat;
};

export async function POST(
  request: Request,
  deps: OpsBillingRefreshDeps = {},
): Promise<Response> {
  try {
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const now = deps.now ?? new Date();
    const outcome = await (deps.evaluateFloat ?? evaluateFloat)(admin, env, now);
    return jsonOk({ float: outcome.float });
  } catch (err) {
    return toErrorResponse(err);
  }
}
