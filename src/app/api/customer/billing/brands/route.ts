import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { chooseBrands as defaultChooseBrands } from "../../../../../server/billing/lifecycle.ts";
import { billingBrandsBodySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingBrandsRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  chooseBrands?: typeof defaultChooseBrands;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function PUT(
  request: Request,
  _ctx?: unknown,
  deps?: BillingBrandsRouteDeps
): Promise<Response> {
  try {
    const body = billingBrandsBodySchema.parse(await readJsonBody(request));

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

    const overview = await (deps?.chooseBrands ?? defaultChooseBrands)(workspace.admin, {
      userId: workspace.user.id,
      brandKey: workspace.brandKey,
      activeBrandKeys: body.activeBrandKeys,
      env: deps?.env ?? process.env,
    });
    return jsonOk({ overview });
  } catch (err) {
    return toErrorResponse(err);
  }
}
