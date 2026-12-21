/**
 * F30 §6.5 — `PUT /api/ops/billing/controls`.
 *
 * Operator pause/unpause. An operator action clears the automatic-pause mark so
 * the float monitor will not auto-unpause a manual pause on recovery.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../../shared/supabase/admin.js";
import { setControls } from "../../../../../server/billing/ops.ts";
import { opsControlsPutBody } from "../../../../../server/billing/ops.contract.ts";

export const dynamic = "force-dynamic";

export type OpsBillingControlsDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  setControls?: typeof setControls;
};

export async function PUT(
  request: Request,
  deps: OpsBillingControlsDeps = {},
): Promise<Response> {
  try {
    const body = opsControlsPutBody.parse(await readJsonBody(request));
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const result = await (deps.setControls ?? setControls)(admin, body, { env });
    return jsonOk(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
