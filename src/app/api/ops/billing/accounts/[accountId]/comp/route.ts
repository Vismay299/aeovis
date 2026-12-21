/**
 * F30 §6.5 — `PUT /api/ops/billing/accounts/[accountId]/comp`.
 *
 * Marks an account `comped` (entitlements without payment), `exempt` (not
 * billing-managed, for pilots) or back to `trial`, and re-syncs its spend caps.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../../../../shared/supabase/admin.js";
import { setComp } from "../../../../../../../server/billing/ops.ts";
import {
  opsAccountIdParam,
  opsCompBody,
} from "../../../../../../../server/billing/ops.contract.ts";

export const dynamic = "force-dynamic";

export type OpsBillingCompDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  setComp?: typeof setComp;
};

export async function PUT(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> },
  deps: OpsBillingCompDeps = {},
): Promise<Response> {
  try {
    const { accountId } = await params;
    const parsedId = opsAccountIdParam.safeParse(accountId);
    if (!parsedId.success) {
      throw new AppError(400, "invalid_request", "Invalid billing account id.");
    }
    const body = opsCompBody.parse(await readJsonBody(request));
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const result = await (deps.setComp ?? setComp)(
      admin,
      {
        accountId: parsedId.data,
        status: body.status,
        ...(body.brands !== undefined ? { brands: body.brands } : {}),
        ...(body.creditsPerMonth !== undefined ? { creditsPerMonth: body.creditsPerMonth } : {}),
        note: body.note,
      },
      { env },
    );
    return jsonOk(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
