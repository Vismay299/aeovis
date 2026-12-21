/**
 * F30 §6.5 — wire contract for the operator billing routes.
 *
 * The operator token is enforced by the `/api` perimeter before these routes
 * run. Request bodies are closed (`strictObject`); responses are open
 * (`looseObject`) so new fields do not break older clients.
 */

import { z } from "zod";
import { defineRouteContract } from "../../shared/http/routeContract.ts";
import type { RouteContract } from "../../shared/http/routeContract.ts";

const BILLING_FILE = "src/app/api/ops/billing/route.ts";
const REFRESH_FILE = "src/app/api/ops/billing/balances/refresh/route.ts";
const CONTROLS_FILE = "src/app/api/ops/billing/controls/route.ts";
const CREDITS_FILE = "src/app/api/ops/billing/accounts/[accountId]/credits/route.ts";
const COMP_FILE = "src/app/api/ops/billing/accounts/[accountId]/comp/route.ts";
const RESYNC_FILE = "src/app/api/ops/billing/accounts/[accountId]/resync/route.ts";

export const opsAccountIdParam = z.uuid();

export const opsControlsPutBody = z.strictObject({
  purchasesPaused: z.boolean(),
  reason: z.string().trim().min(1).max(300).optional(),
});

export const opsCreditsBody = z.strictObject({
  delta: z
    .int()
    .min(-1_000_000)
    .max(1_000_000)
    .refine((value) => value !== 0, { message: "Choose a non-zero credit adjustment." }),
  note: z.string().trim().min(5).max(500),
});

export const opsCompBody = z.strictObject({
  status: z.enum(["comped", "exempt", "trial"]),
  brands: z.int().min(1).max(50).optional(),
  creditsPerMonth: z.int().min(0).max(1_000_000).optional(),
  note: z.string().trim().min(1).max(500),
});

const poolStatusSchema = z.enum(["ok", "low", "short", "unknown"]);
const razorpayModeSchema = z.enum(["test", "live"]).nullable();

const workspaceSchema = z.looseObject({
  brandKey: z.string(),
  displayName: z.string(),
  slotState: z.enum(["active", "over_limit"]),
});

export const opsAllocationRow = z.looseObject({
  accountId: z.string(),
  ownerEmail: z.string().nullable(),
  status: z.string(),
  billingMode: z.string().nullable(),
  currency: z.string().nullable(),
  interval: z.string().nullable(),
  brands: z.int(),
  creditsPerMonth: z.int(),
  priceMinor: z.number().nullable(),
  periodEnd: z.string().nullable(),
  creditsAvailable: z.int(),
  budgetUsd: z.number(),
  spentUsd: z.number(),
  remainingUsd: z.number(),
  workspaces: z.array(workspaceSchema),
});

const controlsSchema = z.looseObject({
  purchasesPaused: z.boolean(),
  autoPaused: z.boolean(),
  pausedReason: z.string().nullable(),
});

const floatPoolSchema = z.looseObject({
  provider: z.enum(["dataforseo", "openrouter"]),
  balanceUsd: z.number().nullable(),
  fetchedAt: z.string().nullable(),
  ok: z.boolean(),
  committedUsd: z.number(),
  headroomUsd: z.number().nullable(),
  status: poolStatusSchema,
});

const floatSchema = z.looseObject({
  pools: z.array(floatPoolSchema),
  soloPlansCoverable: z.int().min(0),
});

export const opsBillingResponse = z.looseObject({
  razorpay: z.looseObject({
    configured: z.boolean(),
    mode: razorpayModeSchema,
    webhookConfigured: z.boolean(),
    lastWebhookAt: z.string().nullable(),
    plans: z.array(
      z.looseObject({
        planKey: z.string(),
        currency: z.string(),
        unitAmountMinor: z.number(),
      }),
    ),
  }),
  controls: controlsSchema,
  float: floatSchema,
  totals: z.looseObject({
    payingAccounts: z.int().min(0),
    mrrUsd: z.number(),
  }),
  accounts: z.array(opsAllocationRow),
});

export const opsFloatResponse = z.looseObject({ float: floatSchema });
export const opsControlsResponse = z.looseObject({ controls: controlsSchema });
export const opsCreditsResponse = z.looseObject({ available: z.int() });

const billingAccountSchema = z.looseObject({
  id: z.string(),
  ownerUserId: z.string(),
  status: z.string(),
  billingMode: z.string().nullable(),
  currency: z.string().nullable(),
  interval: z.string().nullable(),
  brands: z.int(),
  creditsPerMonth: z.int(),
  priceMinor: z.number().nullable(),
  taxMinor: z.number().nullable(),
  currentPeriodStart: z.string().nullable(),
  currentPeriodEnd: z.string().nullable(),
  nextGrantAt: z.string().nullable(),
  pendingBrands: z.int().nullable(),
  pendingCredits: z.int().nullable(),
  pendingEffectiveAt: z.string().nullable(),
  reauthSubscriptionId: z.string().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  trialScanUsed: z.boolean(),
  billingEmail: z.string().nullable(),
  billingName: z.string().nullable(),
  billingCountry: z.string().nullable(),
  gstin: z.string().nullable(),
  compNote: z.string().nullable(),
  creditsLowNotifiedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const opsAccountResponse = z.looseObject({ account: billingAccountSchema });

const EXAMPLE_FLOAT = {
  pools: [
    {
      provider: "dataforseo",
      balanceUsd: 500,
      fetchedAt: "2026-12-21T10:00:00.000Z",
      ok: true,
      committedUsd: 8.31,
      headroomUsd: 491.69,
      status: "ok",
    },
    {
      provider: "openrouter",
      balanceUsd: 500,
      fetchedAt: "2026-12-21T10:00:00.000Z",
      ok: true,
      committedUsd: 12.41,
      headroomUsd: 487.59,
      status: "ok",
    },
  ],
  soloPlansCoverable: 114,
};

const EXAMPLE_ACCOUNT = {
  id: "7c9e6679-7425-40de-944b-e07fc1f90ae7",
  ownerUserId: "9b2f4c1a-5d6e-4f7a-8b9c-0d1e2f3a4b5c",
  status: "comped",
  billingMode: "invoice",
  currency: "INR",
  interval: "month",
  brands: 1,
  creditsPerMonth: 1000,
  priceMinor: 103840,
  taxMinor: 15840,
  currentPeriodStart: "2026-12-21T00:00:00.000Z",
  currentPeriodEnd: "2027-01-21T00:00:00.000Z",
  nextGrantAt: "2026-12-21T10:00:00.000Z",
  pendingBrands: null,
  pendingCredits: null,
  pendingEffectiveAt: null,
  reauthSubscriptionId: null,
  cancelAtPeriodEnd: false,
  trialScanUsed: false,
  billingEmail: null,
  billingName: null,
  billingCountry: null,
  gstin: null,
  compNote: "Pilot workspace comped by operator",
  creditsLowNotifiedAt: null,
  createdAt: "2026-12-21T09:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
};

export const contracts: RouteContract[] = [
  defineRouteContract({
    id: "ops.billing.get",
    method: "GET",
    path: "/api/ops/billing",
    file: BILLING_FILE,
    auth: "operator",
    response: opsBillingResponse,
    errorCodes: ["storage_unavailable", "billing_unavailable"],
    examples: [
      {
        response: {
          razorpay: {
            configured: false,
            mode: null,
            webhookConfigured: false,
            lastWebhookAt: null,
            plans: [],
          },
          controls: { purchasesPaused: false, autoPaused: false, pausedReason: null },
          float: {
            pools: [
              {
                provider: "dataforseo",
                balanceUsd: null,
                fetchedAt: null,
                ok: false,
                committedUsd: 0,
                headroomUsd: null,
                status: "unknown",
              },
              {
                provider: "openrouter",
                balanceUsd: null,
                fetchedAt: null,
                ok: false,
                committedUsd: 0,
                headroomUsd: null,
                status: "unknown",
              },
            ],
            soloPlansCoverable: 0,
          },
          totals: { payingAccounts: 0, mrrUsd: 0 },
          accounts: [],
        },
      },
    ],
  }),
  defineRouteContract({
    id: "ops.billing.balances.refresh",
    method: "POST",
    path: "/api/ops/billing/balances/refresh",
    file: REFRESH_FILE,
    auth: "operator",
    response: opsFloatResponse,
    errorCodes: ["storage_unavailable", "billing_unavailable"],
    examples: [{ response: { float: EXAMPLE_FLOAT } }],
  }),
  defineRouteContract({
    id: "ops.billing.controls.put",
    method: "PUT",
    path: "/api/ops/billing/controls",
    file: CONTROLS_FILE,
    auth: "operator",
    request: opsControlsPutBody,
    response: opsControlsResponse,
    errorCodes: ["invalid_json", "invalid_request", "storage_unavailable", "billing_unavailable"],
    examples: [
      {
        response: {
          controls: {
            purchasesPaused: true,
            autoPaused: false,
            pausedReason: "Paused by operator",
          },
        },
      },
    ],
  }),
  defineRouteContract({
    id: "ops.billing.accounts.credits",
    method: "POST",
    path: "/api/ops/billing/accounts/[accountId]/credits",
    file: CREDITS_FILE,
    auth: "operator",
    request: opsCreditsBody,
    response: opsCreditsResponse,
    errorCodes: [
      "invalid_json",
      "invalid_request",
      "storage_unavailable",
      "billing_unavailable",
      "account_not_found",
    ],
    examples: [{ response: { available: 1500 } }],
  }),
  defineRouteContract({
    id: "ops.billing.accounts.comp",
    method: "PUT",
    path: "/api/ops/billing/accounts/[accountId]/comp",
    file: COMP_FILE,
    auth: "operator",
    request: opsCompBody,
    response: opsAccountResponse,
    errorCodes: [
      "invalid_json",
      "invalid_request",
      "storage_unavailable",
      "billing_unavailable",
      "account_not_found",
    ],
    examples: [{ response: { account: EXAMPLE_ACCOUNT } }],
  }),
  defineRouteContract({
    id: "ops.billing.accounts.resync",
    method: "POST",
    path: "/api/ops/billing/accounts/[accountId]/resync",
    file: RESYNC_FILE,
    auth: "operator",
    response: opsAccountResponse,
    errorCodes: [
      "invalid_request",
      "storage_unavailable",
      "billing_unavailable",
      "billing_not_configured",
      "account_not_found",
      "no_subscription",
      "payment_provider_error",
      "payment_provider_unavailable",
      "payment_provider_rejected",
    ],
    examples: [{ response: { account: EXAMPLE_ACCOUNT } }],
  }),
];
