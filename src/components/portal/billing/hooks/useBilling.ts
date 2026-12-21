"use client";

// F30 — the billing reads and mutations. Every write invalidates the workspace's
// billing and usage keys; the shared toast stays off because the page and the
// billing-details dialog show their own errors.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { BillingInterval, Currency } from "@/shared/billing/plans";
import { fetchJson, withBrand } from "@/shared/query/fetchJson";
import { keys } from "@/shared/query/keys";
import type {
  BillingOverviewResponse,
  BillingUsageRange,
  BillingUsageResponse,
  CheckoutOptions,
  ManagedBillingOverview,
} from "../types";

export function useBillingOverview(
  brandKey: string,
  opts?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: keys.billing(brandKey),
    queryFn: ({ signal }) =>
      fetchJson<BillingOverviewResponse>(withBrand("/api/customer/billing", brandKey), {
        signal,
      }),
    enabled: Boolean(brandKey) && (opts?.enabled ?? true),
    staleTime: 0,
  });
}

export function useBillingUsage(
  brandKey: string,
  range: BillingUsageRange,
  opts?: { enabled?: boolean },
) {
  return useQuery({
    queryKey: keys.billingUsage(brandKey, range),
    queryFn: ({ signal }) =>
      fetchJson<BillingUsageResponse>(
        withBrand("/api/customer/billing/usage", brandKey, { range }),
        { signal },
      ),
    enabled: Boolean(brandKey) && (opts?.enabled ?? true),
    staleTime: 30_000,
  });
}

function useInvalidateBilling(brandKey: string) {
  const queryClient = useQueryClient();
  return async () => {
    await queryClient.invalidateQueries({ queryKey: keys.billing(brandKey) });
    await queryClient.invalidateQueries({
      queryKey: ["billingUsage", brandKey],
    });
  };
}

export type StartCheckoutInput = {
  brands: number;
  credits: number;
  interval: BillingInterval;
  currency: Currency;
  billingName?: string | null;
  billingCountry: string;
  gstin?: string | null;
  idempotencyKey: string;
};

export function useStartCheckout(brandKey: string) {
  return useMutation({
    meta: { errorToast: false },
    mutationFn: (input: StartCheckoutInput) =>
      fetchJson<{ checkout: CheckoutOptions }>("/api/customer/billing/checkout", {
        method: "POST",
        body: { brand_key: brandKey, ...input },
      }),
  });
}

export type ConfirmCheckoutInput =
  | {
      kind: "subscription";
      subscriptionId: string;
      paymentId: string;
      signature: string;
    }
  | {
      kind: "order";
      orderId: string;
      paymentId: string;
      signature: string;
    };

export function useConfirmCheckout(brandKey: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateBilling(brandKey);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: (input: ConfirmCheckoutInput) =>
      fetchJson<{ overview: BillingOverviewResponse }>(
        "/api/customer/billing/confirm",
        {
          method: "POST",
          body: { brand_key: brandKey, ...input },
        },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(keys.billing(brandKey), data.overview);
    },
    onSettled: invalidate,
  });
}

export type ChangePlanInput = {
  brands: number;
  credits: number;
  idempotencyKey: string;
};

export type ChangePlanResult = {
  checkout: CheckoutOptions | null;
  scheduled: { brands: number; credits: number; effectiveAt: string } | null;
};

export function useChangePlan(brandKey: string) {
  const invalidate = useInvalidateBilling(brandKey);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: (input: ChangePlanInput) =>
      fetchJson<ChangePlanResult>("/api/customer/billing/change", {
        method: "POST",
        body: { brand_key: brandKey, ...input },
      }),
    onSettled: invalidate,
  });
}

export function useCancelPlan(brandKey: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateBilling(brandKey);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: () =>
      fetchJson<{ overview: BillingOverviewResponse }>(
        "/api/customer/billing/cancel",
        {
          method: "POST",
          body: { brand_key: brandKey },
        },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(keys.billing(brandKey), data.overview);
    },
    onSettled: invalidate,
  });
}

export function useTopup(brandKey: string) {
  return useMutation({
    meta: { errorToast: false },
    mutationFn: (input: { blocks: number; idempotencyKey: string }) =>
      fetchJson<{ checkout: CheckoutOptions }>("/api/customer/billing/topup", {
        method: "POST",
        body: { brand_key: brandKey, ...input },
      }),
  });
}

export function useChooseBrands(brandKey: string) {
  const queryClient = useQueryClient();
  const invalidate = useInvalidateBilling(brandKey);
  return useMutation({
    meta: { errorToast: false },
    mutationFn: (input: { activeBrandKeys: string[] }) =>
      fetchJson<{ overview: ManagedBillingOverview }>(
        "/api/customer/billing/brands",
        {
          method: "PUT",
          body: { brand_key: brandKey, ...input },
        },
      ),
    onSuccess: (data) => {
      queryClient.setQueryData(keys.billing(brandKey), data.overview);
    },
    onSettled: invalidate,
  });
}
