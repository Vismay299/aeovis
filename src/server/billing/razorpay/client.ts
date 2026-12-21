import { AppError } from "../../../shared/http/appError.ts";
import type { Currency } from "../../../shared/billing/plans.ts";

export type RzpPlanInput = {
  period: "monthly" | "yearly";
  interval: number;
  item: {
    name: string;
    amount: number;
    currency: Currency | string;
    description?: string;
  };
};

export type RzpPlan = {
  id: string;
  entity?: string;
  period?: string;
  interval?: number;
  item?: Record<string, unknown>;
  notes?: Record<string, string>;
  created_at?: number;
};

export type RzpSubscriptionStatus =
  | "created"
  | "authenticated"
  | "active"
  | "pending"
  | "halted"
  | "cancelled"
  | "completed"
  | "expired"
  | "paused";

export type RzpSubscription = {
  id: string;
  entity?: string;
  plan_id: string;
  customer_id?: string | null;
  status: RzpSubscriptionStatus | string;
  current_start?: number | null;
  current_end?: number | null;
  ended_at?: number | null;
  quantity?: number;
  charge_at?: number | null;
  start_at?: number | null;
  end_at?: number | null;
  total_count?: number;
  paid_count?: number;
  remaining_count?: number;
  customer_notify?: boolean;
  notes?: Record<string, string>;
  created_at?: number;
  short_url?: string | null;
  payment_method?: string | null;
  cancel_at_cycle_end?: boolean;
  has_scheduled_changes?: boolean;
};

export type RzpCreateSubscriptionInput = {
  plan_id: string;
  total_count: number;
  quantity: number;
  customer_notify?: 0 | 1 | boolean;
  notes?: Record<string, string>;
  start_at?: number;
};

export type RzpUpdateSubscriptionInput = {
  quantity?: number;
  schedule_change_at?: "cycle_end" | "now";
  plan_id?: string;
  remaining_count?: number;
  start_at?: number;
};

export type RzpCancelSubscriptionInput = {
  cancel_at_cycle_end?: 0 | 1 | boolean;
};

export type RzpOrder = {
  id: string;
  entity?: string;
  amount: number;
  amount_paid?: number;
  amount_due?: number;
  currency: string;
  receipt?: string | null;
  status?: string;
  attempts?: number;
  notes?: Record<string, string>;
  short_url?: string | null;
  created_at?: number;
};

export type RzpCreateOrderInput = {
  amount: number;
  currency: string;
  receipt: string;
  notes?: Record<string, string>;
};

export type RzpPayment = {
  id: string;
  entity?: string;
  amount: number;
  currency: string;
  status: string;
  method?: string | null;
  order_id?: string | null;
  invoice_id?: string | null;
  subscription_id?: string | null;
  captured?: boolean;
  amount_refunded?: number;
  refund_status?: string | null;
  email?: string | null;
  contact?: string | null;
  fee?: number | null;
  tax?: number | null;
  error_code?: string | null;
  error_description?: string | null;
  error_source?: string | null;
  error_step?: string | null;
  error_reason?: string | null;
  notes?: Record<string, string>;
  created_at?: number;
};

export type RzpPaymentLink = {
  id: string;
  entity?: string;
  short_url?: string | null;
  amount?: number;
  currency?: string;
  status?: string;
  amount_paid?: number;
  amount_due?: number;
  reference_id?: string | null;
  notes?: Record<string, string>;
  expire_by?: number | null;
  created_at?: number;
};

export type RzpCreatePaymentLinkInput = {
  amount: number;
  currency: string;
  description: string;
  customer?: { email?: string; name?: string; contact?: string };
  notify?: { email?: boolean; sms?: boolean };
  reminder_enable?: boolean;
  reference_id?: string;
  expire_by?: number;
  notes?: Record<string, string>;
};

export type RazorpayClient = {
  createPlan(input: RzpPlanInput): Promise<RzpPlan>;
  createSubscription(input: RzpCreateSubscriptionInput): Promise<RzpSubscription>;
  fetchSubscription(subscriptionId: string): Promise<RzpSubscription>;
  updateSubscription(subscriptionId: string, input: RzpUpdateSubscriptionInput): Promise<RzpSubscription>;
  cancelSubscription(
    subscriptionId: string,
    input: RzpCancelSubscriptionInput
  ): Promise<RzpSubscription>;
  createOrder(input: RzpCreateOrderInput): Promise<RzpOrder>;
  fetchPayment(paymentId: string): Promise<RzpPayment>;
  createPaymentLink(input: RzpCreatePaymentLinkInput): Promise<RzpPaymentLink>;
};

export type RazorpayClientDeps = {
  fetch?: typeof fetch;
  timeoutMs?: number;
  baseUrl?: string;
};

const DEFAULT_BASE_URL = "https://api.razorpay.com/v1";
const DEFAULT_TIMEOUT_MS = 20_000;

/**
 * A Razorpay failure mapped to Perceev's error contract. The customer message
 * is always our own copy: the provider response body is never surfaced or
 * logged (it could carry card/UPI or account details).
 */
export class RazorpayError extends AppError {
  readonly providerStatus: number | null;
  readonly providerCode: string | null;

  constructor(
    status: number,
    code: string,
    message: string,
    opts?: { providerStatus?: number | null; providerCode?: string | null; cause?: unknown }
  ) {
    const providerCode = opts?.providerCode ?? null;
    super(status, code, message, {
      details: { providerCode: providerCode ?? "unknown" },
      cause: opts?.cause,
    });
    this.name = "RazorpayError";
    this.providerStatus = opts?.providerStatus ?? null;
    this.providerCode = providerCode;
  }
}

class ProviderTimeoutError extends Error {
  constructor() {
    super("razorpay request timed out");
    this.name = "ProviderTimeoutError";
  }
}

function providerCodeFromBody(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as { error?: { code?: unknown } } | null;
    const code = parsed?.error?.code;
    if (typeof code === "string" && code.trim().length > 0) return code.trim().slice(0, 80);
    return null;
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const name = (err as { name?: unknown }).name;
  return name === "AbortError" || name === "ProviderTimeoutError";
}

export function createRazorpayClient(
  cfg: { keyId: string; keySecret: string },
  deps: RazorpayClientDeps = {}
): RazorpayClient {
  const fetchImpl = deps.fetch ?? fetch;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const baseUrl = (deps.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const auth = `Basic ${Buffer.from(`${cfg.keyId}:${cfg.keySecret}`, "utf8").toString("base64")}`;

  async function request<T>(
    method: "GET" | "POST" | "PATCH",
    path: string,
    body?: Record<string, unknown>
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new ProviderTimeoutError());
      }, timeoutMs);
    });

    const headers: Record<string, string> = {
      authorization: auth,
      accept: "application/json",
    };
    if (body !== undefined) headers["content-type"] = "application/json";

    let response: Response;
    try {
      const fetchPromise = fetchImpl(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      });
      response = await Promise.race([fetchPromise, timeout]);
    } catch (err) {
      throw new RazorpayError(
        502,
        "payment_provider_error",
        "The payment provider did not respond. Please try again later.",
        { cause: err }
      );
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }

    let text = "";
    try {
      text = await response.text();
    } catch (err) {
      throw new RazorpayError(
        502,
        "payment_provider_error",
        "The payment provider did not respond. Please try again later.",
        { cause: err }
      );
    }

    if (!response.ok) {
      const providerStatus = response.status;
      const providerCode = providerCodeFromBody(text);
      if (providerStatus === 401 || providerStatus === 403) {
        throw new RazorpayError(
          503,
          "payment_provider_unavailable",
          "Payments are temporarily unavailable. Please try again later.",
          { providerStatus, providerCode }
        );
      }
      if (providerStatus >= 500 || providerStatus === 429) {
        throw new RazorpayError(
          502,
          "payment_provider_error",
          "The payment provider could not complete this request. Please try again.",
          { providerStatus, providerCode }
        );
      }
      throw new RazorpayError(
        502,
        "payment_provider_rejected",
        "The payment provider could not complete this request.",
        { providerStatus, providerCode }
      );
    }

    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new RazorpayError(
        502,
        "payment_provider_error",
        "The payment provider did not respond. Please try again later.",
        { cause: err }
      );
    }
  }

  return {
    createPlan(input) {
      return request<RzpPlan>("POST", "/plans", input as unknown as Record<string, unknown>);
    },
    createSubscription(input) {
      return request<RzpSubscription>(
        "POST",
        "/subscriptions",
        input as unknown as Record<string, unknown>
      );
    },
    fetchSubscription(subscriptionId) {
      return request<RzpSubscription>(
        "GET",
        `/subscriptions/${encodeURIComponent(subscriptionId)}`
      );
    },
    updateSubscription(subscriptionId, input) {
      return request<RzpSubscription>(
        "PATCH",
        `/subscriptions/${encodeURIComponent(subscriptionId)}`,
        input as unknown as Record<string, unknown>
      );
    },
    cancelSubscription(subscriptionId, input) {
      return request<RzpSubscription>(
        "POST",
        `/subscriptions/${encodeURIComponent(subscriptionId)}/cancel`,
        input as unknown as Record<string, unknown>
      );
    },
    createOrder(input) {
      return request<RzpOrder>("POST", "/orders", input as unknown as Record<string, unknown>);
    },
    fetchPayment(paymentId) {
      return request<RzpPayment>("GET", `/payments/${encodeURIComponent(paymentId)}`);
    },
    createPaymentLink(input) {
      return request<RzpPaymentLink>(
        "POST",
        "/payment_links",
        input as unknown as Record<string, unknown>
      );
    },
  };
}

export function isAbortLike(err: unknown): boolean {
  return isAbortError(err);
}
