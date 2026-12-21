import { AppError, jsonOk, readJsonBody, toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled as defaultIsFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace as defaultRequireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { startCheckout as defaultStartCheckout } from "../../../../../server/billing/lifecycle.ts";
import { billingCheckoutBodySchema } from "../../../../../server/billing/billing.contract.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type BillingCheckoutRouteDeps = RequireWorkspaceDeps & {
  requireWorkspace?: typeof defaultRequireWorkspace;
  isFeatureEnabled?: typeof defaultIsFeatureEnabled;
  startCheckout?: typeof defaultStartCheckout;
  env?: Record<string, string | undefined>;
};

const FEATURE_UNAVAILABLE = "Billing is not available for this workspace yet.";

export async function POST(
  request: Request,
  _ctx?: unknown,
  deps?: BillingCheckoutRouteDeps
): Promise<Response> {
  try {
    const body = billingCheckoutBodySchema.parse(await readJsonBody(request));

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

    const checkout = await (deps?.startCheckout ?? defaultStartCheckout)(workspace.admin, {
      userId: workspace.user.id,
      email: workspace.user.email || null,
      brandKey: workspace.brandKey,
      input: {
        brands: body.brands,
        credits: body.credits,
        interval: body.interval,
        currency: body.currency,
        billingName: body.billingName ?? null,
        billingCountry: body.billingCountry,
        gstin: body.gstin ?? null,
        idempotencyKey: body.idempotencyKey,
      },
      env: deps?.env ?? process.env,
    });
    return jsonOk({ checkout });
  } catch (err) {
    return toErrorResponse(err);
  }
}
