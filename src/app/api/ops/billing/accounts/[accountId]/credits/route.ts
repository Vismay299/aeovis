/**
 * F30 §6.5 — `POST /api/ops/billing/accounts/[accountId]/credits`.
 *
 * Operator credit adjustment with a mandatory note (stored in the ledger).
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../../../shared/http/errors.ts";
import { getSupabaseAdmin } from "../../../../../../../shared/supabase/admin.js";
import { grantCredits } from "../../../../../../../server/billing/ops.ts";
import {
  opsAccountIdParam,
  opsCreditsBody,
} from "../../../../../../../server/billing/ops.contract.ts";

export const dynamic = "force-dynamic";

export type OpsBillingCreditsDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  grantCredits?: typeof grantCredits;
};

export async function POST(
  request: Request,
  { params }: { params: Promise<{ accountId: string }> },
  deps: OpsBillingCreditsDeps = {},
): Promise<Response> {
  try {
    const { accountId } = await params;
    const parsedId = opsAccountIdParam.safeParse(accountId);
    if (!parsedId.success) {
      throw new AppError(400, "invalid_request", "Invalid billing account id.");
    }
    const body = opsCreditsBody.parse(await readJsonBody(request));
    const admin = (deps.getSupabaseAdmin ?? getSupabaseAdmin)();
    if (!admin) {
      throw new AppError(503, "storage_unavailable", "Workspace storage is unavailable.");
    }
    const env = deps.env ?? process.env;
    const result = await (deps.grantCredits ?? grantCredits)(
      admin,
      { accountId: parsedId.data, delta: body.delta, note: body.note },
      { env },
    );
    return jsonOk(result);
  } catch (err) {
    return toErrorResponse(err);
  }
}
