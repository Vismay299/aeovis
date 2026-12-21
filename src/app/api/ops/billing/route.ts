/**
 * F30 §6.5 — `GET /api/ops/billing`.
 *
 * The operator token is checked by the `/api` perimeter, not here. The route
 * never reads a credential and never returns a secret.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, toErrorResponse } from "../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../shared/supabase/admin.js";
import { getOpsBilling } from "../../../../server/billing/ops.ts";

export const dynamic = "force-dynamic";

export type OpsBillingRouteDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  now?: Date;
  getOpsBilling?: typeof getOpsBilling;
};

export async function GET(
  request: Request,
  deps: OpsBillingRouteDeps = {},
): Promise<Response> {
  try {
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const result = await (deps.getOpsBilling ?? getOpsBilling)(admin, env, {
      now: deps.now,
    });
    return jsonOk(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
