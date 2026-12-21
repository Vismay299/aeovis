import { AppError, jsonOk, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { getBillingUsage as defaultGetBillingUsage } from "../../../../../server/billing/lifecycle.ts";
import { billingUsageQuerySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingUsageRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  getBillingUsage?: typeof defaultGetBillingUsage;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function GET(
  request: Request,
  _ctx?: unknown,
  deps?: BillingUsageRouteDeps
): Promise<Response> {
  try {
    const parsed = billingUsageQuerySchema.safeParse(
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

    const usage = await (deps?.getBillingUsage ?? defaultGetBillingUsage)(workspace.admin, {
      brandKey: workspace.brandKey,
      range: query.range,
    });
    return jsonOk(usage);
  } catch (err) {
    return toErrorResponse(err);
  }
}
