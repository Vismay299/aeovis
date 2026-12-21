import { AppError, jsonOk, toErrorResponse } from "../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../server/workspace/requireWorkspace.ts";
import { getOverview as defaultGetOverview } from "../../../../server/billing/lifecycle.ts";
import { billingGetQuerySchema } from "../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  getOverview?: typeof defaultGetOverview;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function GET(
  request: Request,
  _ctx?: unknown,
  deps?: BillingRouteDeps
): Promise<Response> {
  try {
    const parsed = billingGetQuerySchema.safeParse(
      Object.fromEntries(new URL(request.url).searchParams)
    );
    if (!parsed.success) {
      throw new AppError(400, "invalid_request", "Check the query and try again.");
    }
    const query = parsed.data;

    const reqWs = deps?.requireWorkspace ?? defaultRequireWorkspace;
    const workspace = await reqWs(request, { brandKey: query.brand_key }, deps);

    const isFlagOn = deps?.isFeatureEnabled ?? defaultIsFeatureEnabled;
    const enabled = await isFlagOn("billing", workspace.brandKey, {
      env: deps?.env ?? process.env,
      admin: workspace.admin,
    });
    if (!enabled) {
      throw new AppError(404, "feature_unavailable", FEATURE_UNAVAILABLE);
    }

    const getOverview = deps?.getOverview ?? defaultGetOverview;
    const overview = await getOverview(workspace.admin, {
      userId: workspace.user.id,
      email: workspace.user.email || null,
      brandKey: workspace.brandKey,
      role: workspace.role,
      env: deps?.env ?? process.env,
    });
    return jsonOk(overview);
  } catch (err) {
    return toErrorResponse(err);
  }
}
