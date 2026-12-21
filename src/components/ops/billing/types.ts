/** Shapes returned by `GET /api/ops/billing` (mirrors the service types). */

export type PoolStatus = "ok" | "low" | "short" | "unknown";

export type OpsFloatPool = {
  provider: "dataforseo" | "openrouter";
  balanceUsd: number | null;
  fetchedAt: string | null;
  ok: boolean;
  committedUsd: number;
  headroomUsd: number | null;
  status: PoolStatus;
};

export type OpsFloat = {
  pools: OpsFloatPool[];
  soloPlansCoverable: number;
};

export type OpsControls = {
  purchasesPaused: boolean;
  autoPaused: boolean;
  pausedReason: string | null;
};

export type OpsBillingPlan = {
  planKey: string;
  currency: string;
  unitAmountMinor: number;
};

export type OpsAllocationWorkspace = {
  brandKey: string;
  displayName: string;
  slotState: "active" | "over_limit";
};

export type OpsAllocationRow = {
  accountId: string;
  ownerEmail: string | null;
  status: string;
  billingMode: string | null;
  currency: string | null;
  interval: string | null;
  brands: number;
  creditsPerMonth: number;
  priceMinor: number | null;
  periodEnd: string | null;
  creditsAvailable: number;
  budgetUsd: number;
  spentUsd: number;
  remainingUsd: number;
  workspaces: OpsAllocationWorkspace[];
};

export type OpsBilling = {
  razorpay: {
    configured: boolean;
    mode: "test" | "live" | null;
    webhookConfigured: boolean;
    lastWebhookAt: string | null;
    plans: OpsBillingPlan[];
  };
  controls: OpsControls;
  float: OpsFloat;
  totals: { payingAccounts: number; mrrUsd: number };
  accounts: OpsAllocationRow[];
};
