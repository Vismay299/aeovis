import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { confirmCheckout as defaultConfirmCheckout } from "../../../../../server/billing/lifecycle.ts";
import { billingConfirmBodySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingConfirmRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  confirmCheckout?: typeof defaultConfirmCheckout;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function POST(
  request: Request,
  _ctx?: unknown,
  deps?: BillingConfirmRouteDeps
): Promise<Response> {
  try {
    const body = billingConfirmBodySchema.parse(await readJsonBody(request));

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

    const payload =
      body.kind === "subscription"
        ? {
            kind: "subscription" as const,
            subscriptionId: body.subscriptionId as string,
            paymentId: body.paymentId,
            signature: body.signature,
          }
        : {
            kind: "order" as const,
            orderId: body.orderId as string,
            paymentId: body.paymentId,
            signature: body.signature,
          };

    const overview = await (deps?.confirmCheckout ?? defaultConfirmCheckout)(workspace.admin, {
      userId: workspace.user.id,
      brandKey: workspace.brandKey,
      payload,
      env: deps?.env ?? process.env,
    });
    return jsonOk({ overview });
  } catch (err) {
    return toErrorResponse(err);
  }
}
