import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { cancelPlan as defaultCancelPlan } from "../../../../../server/billing/lifecycle.ts";
import { billingCancelBodySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingCancelRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  cancelPlan?: typeof defaultCancelPlan;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function POST(
  request: Request,
  _ctx?: unknown,
  deps?: BillingCancelRouteDeps
): Promise<Response> {
  try {
    const body = billingCancelBodySchema.parse(await readJsonBody(request));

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

    const overview = await (deps?.cancelPlan ?? defaultCancelPlan)(workspace.admin, {
      userId: workspace.user.id,
      brandKey: workspace.brandKey,
      env: deps?.env ?? process.env,
    });
    return jsonOk({ overview });
  } catch (err) {
    return toErrorResponse(err);
  }
}
