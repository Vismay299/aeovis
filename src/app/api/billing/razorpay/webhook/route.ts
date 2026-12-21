import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseAdmin as defaultGetSupabaseAdmin } from "../../../../../shared/supabase/admin.js";
import { AppError } from "../../../../../shared/http/appError.ts";
import { handleRazorpayWebhook as defaultHandleRazorpayWebhook } from "../../../../../server/billing/webhook.ts";
import type { AccountStore } from "../../../../../server/billing/accounts.ts";
import type {
  BillingNotifyDeps,
  NowInput,
  SyncSpendLimitsFn,
} from "../../../../../server/billing/lifecycle.ts";
import type { RazorpayClient } from "../../../../../server/billing/razorpay/client.ts";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type RazorpayWebhookRouteDeps = {
  getSupabaseAdmin?: () => SupabaseClient | null;
  env?: Record<string, string | undefined>;
  handleRazorpayWebhook?: typeof defaultHandleRazorpayWebhook;
  razorpay?: RazorpayClient;
  store?: AccountStore;
  now?: NowInput;
  syncSpendLimits?: SyncSpendLimitsFn;
  notify?: BillingNotifyDeps;
};

function json(data: unknown, status: number): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * Razorpay webhook. Not a customer route: no cookie session, no workspace
 * check, no operator token (PUBLIC_EXACT in operatorPerimeter.js). The
 * raw-body HMAC in the handler is the only gate, so the body is read as text
 * and never parsed before signature verification.
 */
export async function POST(
  request: Request,
  _ctx?: unknown,
  deps: RazorpayWebhookRouteDeps = {}
): Promise<Response> {
  let rawBody: string;
  try {
    rawBody = await request.text();
  } catch (err) {
    void err;
    return json({ error: "Webhook processing failed.", code: "webhook_failed" }, 500);
  }

  const getAdmin = deps.getSupabaseAdmin ?? defaultGetSupabaseAdmin;
  const admin = getAdmin();
  if (!admin) {
    return json({ error: "Webhook processing failed.", code: "webhook_failed" }, 500);
  }

  try {
    const handler = deps.handleRazorpayWebhook ?? defaultHandleRazorpayWebhook;
    const result = await handler(admin, {
      rawBody,
      signature: request.headers.get("x-razorpay-signature"),
      eventId: request.headers.get("x-razorpay-event-id"),
      env: deps.env ?? process.env,
      razorpay: deps.razorpay,
      store: deps.store,
      now: deps.now,
      syncSpendLimits: deps.syncSpendLimits,
      notify: deps.notify,
    });
    return json(result.body, result.status);
  } catch (err) {
    const code = err instanceof AppError ? err.code : "error";
    console.error(`[billing] razorpay webhook failed code=${code}`);
    return json({ error: "Webhook processing failed.", code: "webhook_failed" }, 500);
  }
}
