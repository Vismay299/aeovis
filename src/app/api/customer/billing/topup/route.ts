import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { startTopup as defaultStartTopup } from "../../../../../server/billing/lifecycle.ts";
import { billingTopupBodySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingTopupRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  startTopup?: typeof defaultStartTopup;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function POST(
  request: Request,
  _ctx?: unknown,
  deps?: BillingTopupRouteDeps
): Promise<Response> {
  try {
    const body = billingTopupBodySchema.parse(await readJsonBody(request));

    const reqWs = deps?.requireWorkspace ?? defaultRequireWorkspace;
    const workspace = await reqWs(request, { brandKey: body.brand_key }, deps);

    const isFlagOn = deps?.isFeatureEnabled ?? defaultIsFeatureEnabled;
    const enabled = await isFlagOn("billing", workspace.brandKey, {
      env: deps?.env ?? process.env,
      admin: workspace.admin,
    });
    if (!enabled) {
      throw new AppError(404, "feature_unavailable", FEATURE_UNAVAILABLE);
    }

    const checkout = await (deps?.startTopup ?? defaultStartTopup)(workspace.admin, {
      userId: workspace.user.id,
      email: workspace.user.email || null,
      brandKey: workspace.brandKey,
      blocks: body.blocks,
      idempotencyKey: body.idempotencyKey,
      env: deps?.env ?? process.env,
    });
    return jsonOk({ checkout });
  } catch (err) {
    return toErrorResponse(err);
  }
}
