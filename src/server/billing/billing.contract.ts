/**
 * F30 §6.5 — wire contracts for the customer billing routes and the Razorpay
 * webhook. Requests and queries are closed (`z.strictObject`), responses are
 * loose (`z.looseObject`) so added fields never break an older client.
 */

import { z } from "zod";
import { defineRouteContract } from "../../shared/http/routeContract.ts";
import type { RouteContract } from "../../shared/http/routeContract.ts";

const currencySchema = z.enum(["INR", "USD"]);
const intervalSchema = z.enum(["month", "year"]);

const ACCOUNT_STATUSES = [
  "trial",
  "active",
  "past_due",
  "halted",
  "cancelled",
  "comped",
  "exempt",
] as const;

export const billingGetQuerySchema = z.strictObject({
  brand_key: z.string().min(1).max(200).optional(),
});

export const billingCheckoutBodySchema = z.strictObject({
  brand_key: z.string().min(1).max(200),
  brands: z.int(),
  credits: z.int(),
  interval: intervalSchema,
  currency: currencySchema,
  billingName: z.string().trim().max(200).nullable().optional(),
  billingCountry: z.string().trim().regex(/^[A-Za-z]{2}$/),
  gstin: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[0-9A-Z]{15}$/)
    .nullable()
    .optional(),
  idempotencyKey: z.string().trim().min(1).max(128),
});

export const billingConfirmBodySchema = z
  .strictObject({
    brand_key: z.string().min(1).max(200),
    kind: z.enum(["subscription", "order"]),
    subscriptionId: z.string().trim().min(1).max(200).optional(),
    orderId: z.string().trim().min(1).max(200).optional(),
    paymentId: z.string().trim().min(1).max(200),
    signature: z.string().trim().min(1).max(512),
  })
  .refine(
    (body) => (body.kind === "subscription" ? Boolean(body.subscriptionId) : Boolean(body.orderId)),
    { message: "The checkout reference is required." }
  );

export const billingChangeBodySchema = z.strictObject({
  brand_key: z.string().min(1).max(200),
  brands: z.int(),
  credits: z.int(),
  idempotencyKey: z.string().trim().min(1).max(128),
});

export const billingCancelBodySchema = z.strictObject({
  brand_key: z.string().min(1).max(200),
});

export const billingTopupBodySchema = z.strictObject({
  brand_key: z.string().min(1).max(200),
  blocks: z.int(),
  idempotencyKey: z.string().trim().min(1).max(128),
});

export const billingBrandsBodySchema = z.strictObject({
  brand_key: z.string().min(1).max(200),
  activeBrandKeys: z.array(z.string().trim().min(1).max(200)).max(50),
});

export const billingUsageQuerySchema = z.strictObject({
  brand_key: z.string().min(1).max(200).optional(),
  range: z.enum(["period", "30d"]).default("period"),
});

const prefillSchema = z.looseObject({
  email: z.string().nullable(),
  name: z.string().nullable(),
});

const checkoutBase = {
  keyId: z.string(),
  amountMinor: z.int().min(0),
  currency: currencySchema,
  name: z.string(),
  description: z.string(),
  prefill: prefillSchema,
};

export const checkoutOptionsSchema = z.union([
  z.looseObject({
    kind: z.literal("subscription"),
    subscriptionId: z.string(),
    ...checkoutBase,
  }),
  z.looseObject({
    kind: z.literal("order"),
    orderId: z.string(),
    ...checkoutBase,
  }),
  z.looseObject({
    kind: z.literal("none"),
    applied: z.literal(true),
  }),
]);

export const billingOverviewSchema = z.looseObject({
  brandKey: z.string(),
  managed: z.boolean(),
  role: z.enum(["owner", "member"]).optional(),
  isAccountOwner: z.boolean().optional(),
  accountOwnerEmail: z.string().optional(),
  status: z.enum(ACCOUNT_STATUSES).optional(),
  billingMode: z.enum(["subscription", "invoice"]).nullable().optional(),
  currency: currencySchema.nullable().optional(),
  interval: intervalSchema.nullable().optional(),
  plan: z
    .looseObject({
      brands: z.int().min(0),
      credits: z.int().min(0),
      priceMinor: z.int().min(0),
      taxMinor: z.int().min(0),
      display: z.string(),
    })
    .optional(),
  period: z
    .looseObject({
      start: z.string().nullable(),
      end: z.string().nullable(),
    })
    .optional(),
  pending: z
    .union([
      z.null(),
      z.looseObject({
        brands: z.int().min(0),
        credits: z.int().min(0),
        effectiveAt: z.string(),
        needsReauthorization: z.boolean(),
        reauthorizeUrl: z.string().nullable(),
      }),
    ])
    .optional(),
  cancelAtPeriodEnd: z.boolean().optional(),
  credits: z
    .looseObject({
      available: z.int().min(0),
      held: z.int().min(0),
      planRemaining: z.int().min(0),
      topupRemaining: z.int().min(0),
      nextExpiry: z.string().nullable(),
    })
    .optional(),
  trial: z
    .looseObject({
      scanAvailable: z.boolean(),
    })
    .optional(),
  workspaces: z
    .array(
      z.looseObject({
        brandKey: z.string(),
        displayName: z.string(),
        slotState: z.enum(["active", "over_limit"]),
      })
    )
    .optional(),
  payments: z
    .array(
      z.looseObject({
        id: z.string(),
        createdAt: z.string(),
        kind: z.string(),
        amountMinor: z.int().min(0),
        taxMinor: z.int().min(0),
        currency: currencySchema,
        status: z.string(),
        display: z.string(),
      })
    )
    .optional(),
  checkout: z
    .looseObject({
      available: z.boolean(),
      reason: z.string().nullable(),
      keyId: z.string().nullable(),
      mode: z.enum(["test", "live"]).nullable(),
      inrUnitPaise: z.int().min(0),
    })
    .optional(),
  reauthorizeUrl: z.string().nullable().optional(),
});

export const billingCheckoutResponseSchema = z.looseObject({
  checkout: checkoutOptionsSchema,
});

export const billingConfirmResponseSchema = z.looseObject({
  overview: billingOverviewSchema,
});

export const billingChangeResponseSchema = z.looseObject({
  checkout: checkoutOptionsSchema.nullable(),
  scheduled: z
    .looseObject({
      brands: z.int().min(0),
      credits: z.int().min(0),
      effectiveAt: z.string(),
    })
    .nullable(),
});

export const billingCancelResponseSchema = z.looseObject({
  overview: billingOverviewSchema,
});

export const billingTopupResponseSchema = z.looseObject({
  checkout: checkoutOptionsSchema,
});

export const billingBrandsResponseSchema = z.looseObject({
  overview: billingOverviewSchema,
});

export const billingUsageResponseSchema = z.looseObject({
  groups: z.array(
    z.looseObject({
      group: z.string(),
      label: z.string(),
      credits: z.int().min(0),
    })
  ),
  recent: z.array(
    z.looseObject({
      kind: z.string(),
      credits: z.int().min(0),
      action: z.string().nullable(),
      label: z.string(),
      brandKey: z.string().nullable(),
      createdAt: z.string(),
    })
  ),
  totalCredits: z.int().min(0),
});

export const billingWebhookResponseSchema = z.looseObject({
  ok: z.boolean().optional(),
  ignored: z.boolean().optional(),
  duplicate: z.boolean().optional(),
  error: z.string().optional(),
  code: z.string().optional(),
});

const MANAGED_OVERVIEW_EXAMPLE = {
  brandKey: "acme",
  managed: true,
  role: "owner",
  isAccountOwner: true,
  accountOwnerEmail: "o***@acme.example",
  status: "active",
  billingMode: "subscription",
  currency: "INR",
  interval: "month",
  plan: {
    brands: 1,
    credits: 1000,
    priceMinor: 519200,
    taxMinor: 79200,
    display: "₹5,192 a month",
  },
  period: { start: "2026-12-21T00:00:00.000Z", end: "2027-01-21T00:00:00.000Z" },
  pending: null,
  cancelAtPeriodEnd: false,
  credits: {
    available: 940,
    held: 0,
    planRemaining: 940,
    topupRemaining: 0,
    nextExpiry: "2027-01-21T00:00:00.000Z",
  },
  trial: { scanAvailable: false },
  workspaces: [{ brandKey: "acme", displayName: "Acme", slotState: "active" }],
  payments: [
    {
      id: "0c2a4b1e-8d1f-4f35-9b5e-2e0c6f1a7d90",
      createdAt: "2026-12-21T00:00:00.000Z",
      kind: "subscription_charge",
      amountMinor: 519200,
      taxMinor: 79200,
      currency: "INR",
      status: "captured",
      display: "₹5,192",
    },
  ],
  checkout: {
    available: true,
    reason: null,
    keyId: "rzp_test_EXAMPLE_KEY",
    mode: "test",
    inrUnitPaise: 88000,
  },
  reauthorizeUrl: null,
};

const CHECKOUT_PREFILL = { email: "owner@acme.example", name: "Acme" };

const SUBSCRIPTION_CHECKOUT_EXAMPLE = {
  kind: "subscription",
  keyId: "rzp_test_EXAMPLE_KEY",
  subscriptionId: "sub_00000000000001",
  amountMinor: 519200,
  currency: "INR",
  name: "Perceev",
  description: "1 brand · 1000 credits a month",
  prefill: CHECKOUT_PREFILL,
};

const ORDER_CHECKOUT_EXAMPLE = {
  kind: "order",
  keyId: "rzp_test_EXAMPLE_KEY",
  orderId: "order_00000000000001",
  amountMinor: 103840,
  currency: "INR",
  name: "Perceev",
  description: "1000 credits · valid 12 months",
  prefill: CHECKOUT_PREFILL,
};

const CUSTOMER_ERROR_CODES = [
  "invalid_request",
  "unauthenticated",
  "auth_not_configured",
  "membership_unavailable",
  "workspace_not_found",
  "storage_unavailable",
  "feature_unavailable",
];

export const contracts: RouteContract[] = [
  defineRouteContract({
    id: "customer.billing.get",
    method: "GET",
    path: "/api/customer/billing",
    file: "src/app/api/customer/billing/route.ts",
    auth: "workspace",
    query: billingGetQuerySchema,
    response: billingOverviewSchema,
    errorCodes: [...CUSTOMER_ERROR_CODES, "billing_unavailable"],
    examples: [
      { response: MANAGED_OVERVIEW_EXAMPLE },
      { response: { brandKey: "acme", managed: false } },
    ],
  }),
  defineRouteContract({
    id: "customer.billing.checkout.post",
    method: "POST",
    path: "/api/customer/billing/checkout",
    file: "src/app/api/customer/billing/checkout/route.ts",
    auth: "workspace_owner",
    request: billingCheckoutBodySchema,
    response: billingCheckoutResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "billing_not_configured",
      "purchases_paused",
      "already_subscribed",
      "invalid_plan",
      "billing_unavailable",
      "payment_provider_rejected",
      "payment_provider_error",
      "payment_provider_unavailable",
    ],
    examples: [{ response: { checkout: SUBSCRIPTION_CHECKOUT_EXAMPLE } }],
  }),
  defineRouteContract({
    id: "customer.billing.confirm.post",
    method: "POST",
    path: "/api/customer/billing/confirm",
    file: "src/app/api/customer/billing/confirm/route.ts",
    auth: "workspace_owner",
    request: billingConfirmBodySchema,
    response: billingConfirmResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "billing_not_configured",
      "invalid_signature",
      "payment_not_found",
      "payment_mismatch",
      "payment_not_captured",
      "billing_unavailable",
    ],
    examples: [{ response: { overview: MANAGED_OVERVIEW_EXAMPLE } }],
  }),
  defineRouteContract({
    id: "customer.billing.change.post",
    method: "POST",
    path: "/api/customer/billing/change",
    file: "src/app/api/customer/billing/change/route.ts",
    auth: "workspace_owner",
    request: billingChangeBodySchema,
    response: billingChangeResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "billing_not_configured",
      "purchases_paused",
      "no_active_plan",
      "no_active_period",
      "invalid_plan",
      "billing_unavailable",
    ],
    examples: [
      {
        response: {
          checkout: null,
          scheduled: { brands: 1, credits: 1000, effectiveAt: "2027-01-21T00:00:00.000Z" },
        },
      },
      { response: { checkout: ORDER_CHECKOUT_EXAMPLE, scheduled: null } },
    ],
  }),
  defineRouteContract({
    id: "customer.billing.cancel.post",
    method: "POST",
    path: "/api/customer/billing/cancel",
    file: "src/app/api/customer/billing/cancel/route.ts",
    auth: "workspace_owner",
    request: billingCancelBodySchema,
    response: billingCancelResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "billing_not_configured",
      "no_active_plan",
      "billing_unavailable",
    ],
    examples: [{ response: { overview: MANAGED_OVERVIEW_EXAMPLE } }],
  }),
  defineRouteContract({
    id: "customer.billing.topup.post",
    method: "POST",
    path: "/api/customer/billing/topup",
    file: "src/app/api/customer/billing/topup/route.ts",
    auth: "workspace_owner",
    request: billingTopupBodySchema,
    response: billingTopupResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "billing_not_configured",
      "purchases_paused",
      "invalid_topup",
      "billing_unavailable",
      "payment_provider_error",
    ],
    examples: [{ response: { checkout: ORDER_CHECKOUT_EXAMPLE } }],
  }),
  defineRouteContract({
    id: "customer.billing.brands.put",
    method: "PUT",
    path: "/api/customer/billing/brands",
    file: "src/app/api/customer/billing/brands/route.ts",
    auth: "workspace_owner",
    request: billingBrandsBodySchema,
    response: billingBrandsResponseSchema,
    errorCodes: [
      ...CUSTOMER_ERROR_CODES,
      "billing_owner_only",
      "invalid_brands",
      "too_many_brands",
      "billing_unavailable",
    ],
    examples: [{ response: { overview: MANAGED_OVERVIEW_EXAMPLE } }],
  }),
  defineRouteContract({
    id: "customer.billing.usage.get",
    method: "GET",
    path: "/api/customer/billing/usage",
    file: "src/app/api/customer/billing/usage/route.ts",
    auth: "workspace",
    query: billingUsageQuerySchema,
    response: billingUsageResponseSchema,
    errorCodes: [...CUSTOMER_ERROR_CODES, "billing_unavailable"],
    examples: [
      {
        response: {
          groups: [{ group: "research", label: "Research", credits: 135 }],
          recent: [
            {
              kind: "debit",
              credits: 120,
              action: "keywords.research.run",
              label: "Keyword research",
              brandKey: "acme",
              createdAt: "2026-12-21T10:00:00.000Z",
            },
          ],
          totalCredits: 135,
        },
      },
    ],
  }),
  defineRouteContract({
    id: "billing.razorpay.webhook.post",
    method: "POST",
    path: "/api/billing/razorpay/webhook",
    file: "src/app/api/billing/razorpay/webhook/route.ts",
    // The webhook is not behind the operator token or a customer session; it
    // carries Razorpay's raw-body HMAC signature as its own gate.
    auth: "cron",
    response: billingWebhookResponseSchema,
    errorCodes: ["invalid_signature", "invalid_json", "webhook_failed"],
    examples: [{ response: { ok: true } }, { response: { ignored: true } }],
  }),
];
