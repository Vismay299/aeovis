// F30 §6.2 / AC-24 / AC-25 — provider float monitoring.
//
// Reads the two prepaid provider balances (DataForSEO and OpenRouter) and
// compares them with what paying accounts are entitled to consume this period
// (their worst-case provider budget minus what they already spent). The result
// powers `/ops/billing`, the 10-minute balance job and shortfall auto-pause.

import type { SupabaseClient } from "@supabase/supabase-js";
import { AppError } from "../../shared/http/errors.ts";
import { fetchUserData } from "../../shared/providers/dataforseo/appendix.ts";
import { getLlmApiKey, getLlmBaseUrl } from "../../shared/llmConfig.js";
import {
  coverage,
  plansCoverable,
  providerBudget,
  type PoolStatus,
} from "../../shared/billing/providerBudget.ts";
import { inrUnitPaise } from "../../shared/billing/plans.ts";
import {
  createAccountStore,
  type AccountStatus,
  type AccountStore,
  type BillingAccount,
  type CreditBalance,
} from "./accounts.ts";
import { notifyFloatLow, type FloatLowSummary } from "./notify.ts";

export type ProviderKey = "dataforseo" | "openrouter";
const PROVIDERS: readonly ProviderKey[] = ["dataforseo", "openrouter"] as const;

const DEFAULT_MIN_HEADROOM_USD = 25;
const OPENROUTER_TIMEOUT_MS = 10_000;

export type ProviderBalance = {
  ok: boolean;
  balanceUsd: number | null;
  errorCode: string | null;
};

export type ProviderBalances = {
  dataforseo: ProviderBalance;
  openrouter: ProviderBalance;
};

export type FetchProviderBalancesDeps = {
  env?: Record<string, string | undefined>;
  fetchUserData?: () => Promise<{ money?: { balance?: number | string | null } | null } | undefined>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

function safeErrorCode(err: unknown): string {
  if (err && typeof err === "object") {
    const code = (err as { code?: unknown }).code;
    if (
      typeof code === "string" &&
      code.length > 0 &&
      code.length <= 100 &&
      /^[A-Za-z0-9_]+$/.test(code)
    ) {
      return code;
    }
    const name = (err as { name?: unknown }).name;
    if (name === "TimeoutError" || name === "AbortError") return "timeout";
  }
  return "fetch_failed";
}

function finiteNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

async function readDataforseoBalance(
  fetcher: () => Promise<{ money?: { balance?: number | string | null } | null } | undefined>,
): Promise<ProviderBalance> {
  try {
    const data = await fetcher();
    const balance = finiteNumberOrNull(data?.money?.balance);
    if (balance === null) {
      return { ok: false, balanceUsd: null, errorCode: "invalid_response" };
    }
    return { ok: true, balanceUsd: balance, errorCode: null };
  } catch (err) {
    return { ok: false, balanceUsd: null, errorCode: safeErrorCode(err) };
  }
}

async function readOpenrouterBalance(i: {
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}): Promise<ProviderBalance> {
  const apiKey = getLlmApiKey(i.env as NodeJS.ProcessEnv);
  if (!apiKey) {
    return { ok: false, balanceUsd: null, errorCode: "not_configured" };
  }
  const baseUrl = getLlmBaseUrl(i.env as NodeJS.ProcessEnv).replace(/\/+$/, "");
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, i.timeoutMs);

  try {
    const response = await i.fetchImpl(`${baseUrl}/credits`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${apiKey}`,
        accept: "application/json",
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, balanceUsd: null, errorCode: `http_${response.status}` };
    }
    let body: { data?: { total_credits?: unknown; total_usage?: unknown } } | null;
    try {
      body = (await response.json()) as {
        data?: { total_credits?: unknown; total_usage?: unknown };
      } | null;
    } catch (err) {
      if (err instanceof SyntaxError) {
        return { ok: false, balanceUsd: null, errorCode: "invalid_response" };
      }
      throw err;
    }
    const total = finiteNumberOrNull(body?.data?.total_credits);
    const usage = finiteNumberOrNull(body?.data?.total_usage);
    if (total === null || usage === null) {
      return { ok: false, balanceUsd: null, errorCode: "invalid_response" };
    }
    return { ok: true, balanceUsd: total - usage, errorCode: null };
  } catch (err) {
    if (timedOut) return { ok: false, balanceUsd: null, errorCode: "timeout" };
    return { ok: false, balanceUsd: null, errorCode: safeErrorCode(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads both prepaid provider balances. Errors become `{ ok: false, errorCode }`
 * and never carry a response body (which could hold account details).
 */
export async function fetchProviderBalances(
  deps: FetchProviderBalancesDeps = {},
): Promise<ProviderBalances> {
  const env = deps.env ?? process.env;
  const dataforseo = await readDataforseoBalance(deps.fetchUserData ?? fetchUserData);
  const openrouter = await readOpenrouterBalance({
    env,
    fetchImpl: deps.fetch ?? fetch,
    timeoutMs: deps.timeoutMs ?? OPENROUTER_TIMEOUT_MS,
  });
  return { dataforseo, openrouter };
}

export function floatMinHeadroomUsd(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.BILLING_FLOAT_MIN_HEADROOM_USD;
  if (typeof raw === "string" && raw.trim() !== "") {
    const value = Number(raw.trim());
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return DEFAULT_MIN_HEADROOM_USD;
}

export function pauseOnShortfallEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const raw = env.BILLING_PAUSE_ON_SHORTFALL;
  return !(typeof raw === "string" && raw.trim().toLowerCase() === "off");
}

export type BillingControls = {
  purchasesPaused: boolean;
  autoPaused: boolean;
  pausedReason: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
};

export type ControlsPatch = {
  purchasesPaused?: boolean;
  autoPaused?: boolean;
  pausedReason?: string | null;
  updatedBy: string;
};

type RawControlsRow = {
  purchases_paused?: unknown;
  auto_paused?: unknown;
  paused_reason?: unknown;
  updated_at?: unknown;
  updated_by?: unknown;
} | null;

function mapControlsRow(row: RawControlsRow): BillingControls {
  return {
    purchasesPaused: row?.purchases_paused === true,
    autoPaused: row?.auto_paused === true,
    pausedReason: typeof row?.paused_reason === "string" ? row.paused_reason : null,
    updatedAt: typeof row?.updated_at === "string" ? row.updated_at : null,
    updatedBy: typeof row?.updated_by === "string" ? row.updated_by : null,
  };
}

export async function readBillingControls(
  admin: SupabaseClient,
): Promise<BillingControls> {
  const { data, error } = await admin
    .from("billing_controls")
    .select("*")
    .eq("id", true)
    .maybeSingle();
  if (error) {
    throw new AppError(503, "billing_unavailable", "Billing is unavailable. Try again.");
  }
  return mapControlsRow((data ?? null) as RawControlsRow);
}

export async function writeBillingControls(
  admin: SupabaseClient,
  patch: ControlsPatch,
): Promise<BillingControls> {
  const columns: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
    updated_by: patch.updatedBy,
  };
  if (patch.purchasesPaused !== undefined) columns.purchases_paused = patch.purchasesPaused;
  if (patch.autoPaused !== undefined) columns.auto_paused = patch.autoPaused;
  if (patch.pausedReason !== undefined) columns.paused_reason = patch.pausedReason;

  const { data, error } = await admin
    .from("billing_controls")
    .update(columns)
    .eq("id", true)
    .select("*")
    .single();
  if (error) {
    throw new AppError(503, "billing_unavailable", "Billing is unavailable. Try again.");
  }
  return mapControlsRow((data ?? null) as RawControlsRow);
}

export async function ownerEmailFor(
  admin: SupabaseClient,
  userId: string,
): Promise<string | null> {
  try {
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error) return null;
    const email = data?.user?.email;
    return typeof email === "string" && email.length > 0 ? email : null;
  } catch (err) {
    return null;
  }
}

export type AllocationWorkspace = {
  brandKey: string;
  displayName: string;
  slotState: "active" | "over_limit";
};

export type AllocationRow = {
  accountId: string;
  ownerEmail: string | null;
  status: AccountStatus;
  billingMode: BillingAccount["billingMode"];
  currency: BillingAccount["currency"];
  interval: BillingAccount["interval"];
  brands: number;
  creditsPerMonth: number;
  priceMinor: number | null;
  periodEnd: string | null;
  creditsAvailable: number;
  budgetUsd: number;
  spentUsd: number;
  remainingUsd: number;
  workspaces: AllocationWorkspace[];
};

export type AllocationResult = {
  accounts: AllocationRow[];
  committed: { dataforseo: number; openrouter: number };
  totals: { payingAccounts: number; mrrUsd: number };
};

export type FloatDeps = {
  store?: AccountStore;
  lookupEmail?: (userId: string) => Promise<string | null>;
  fetchBalances?: typeof fetchProviderBalances;
  notifyFloatLow?: typeof notifyFloatLow;
  readControls?: (admin: SupabaseClient) => Promise<BillingControls>;
  writeControls?: (admin: SupabaseClient, patch: ControlsPatch) => Promise<BillingControls>;
};

const round6 = (n: number): number => Math.round(n * 1_000_000) / 1_000_000;
const round2 = (n: number): number => Math.round(n * 100) / 100;

export function isPayingStatus(status: AccountStatus): boolean {
  return status === "active" || status === "past_due" || status === "comped";
}

function monthStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

function monthlyRevenueUsd(
  account: BillingAccount,
  env: Record<string, string | undefined>,
): number {
  if (account.priceMinor === null) return 0;
  const months = account.interval === "year" ? 12 : 1;
  const grossMinor = account.priceMinor / months;
  const taxMinor = (account.taxMinor ?? 0) / months;
  const netMinor = Math.max(0, grossMinor - taxMinor);
  if ((account.currency ?? "INR") === "USD") return netMinor / 100;
  const unitPaise = inrUnitPaise(env);
  return (netMinor / unitPaise) * 10;
}

export async function computeAllocation(
  admin: SupabaseClient,
  env: Record<string, string | undefined>,
  now: Date,
  deps: FloatDeps = {},
): Promise<AllocationResult> {
  const store = deps.store ?? createAccountStore(admin);
  const lookupEmail =
    deps.lookupEmail ?? ((userId: string) => ownerEmailFor(admin, userId));

  const all = await store.listForOps();
  const paying = all.filter((account) => isPayingStatus(account.status));
  const spend = await store.accountSpend(monthStartIso(now));

  const emailCache = new Map<string, string | null>();
  async function emailFor(userId: string): Promise<string | null> {
    if (emailCache.has(userId)) return emailCache.get(userId) ?? null;
    const email = await lookupEmail(userId);
    emailCache.set(userId, email);
    return email;
  }

  const rows: AllocationRow[] = [];
  const committed = { dataforseo: 0, openrouter: 0 };
  let payingAccounts = 0;
  let mrrUsd = 0;

  for (const account of paying) {
    const balance: CreditBalance = await store.balance(account.id);
    const budget = providerBudget({
      brands: account.brands,
      creditsPerMonth: account.creditsPerMonth,
      topupCredits: balance.topupRemaining,
      env,
    });
    const rawSpent = spend.get(account.id) ?? 0;
    const spentUsd = Number.isFinite(rawSpent) ? Math.max(0, rawSpent) : 0;
    const remainingUsd = Math.max(0, budget.totalUsd - spentUsd);
    const poolsTotal = budget.byPool.dataforseo + budget.byPool.openrouter;
    if (poolsTotal > 0 && remainingUsd > 0) {
      committed.dataforseo += remainingUsd * (budget.byPool.dataforseo / poolsTotal);
      committed.openrouter += remainingUsd * (budget.byPool.openrouter / poolsTotal);
    }

    const workspaces = await store.workspaces(account.id);
    rows.push({
      accountId: account.id,
      ownerEmail: account.ownerUserId ? await emailFor(account.ownerUserId) : null,
      status: account.status,
      billingMode: account.billingMode,
      currency: account.currency,
      interval: account.interval,
      brands: account.brands,
      creditsPerMonth: account.creditsPerMonth,
      priceMinor: account.priceMinor,
      periodEnd: account.currentPeriodEnd,
      creditsAvailable: balance.available,
      budgetUsd: budget.totalUsd,
      spentUsd,
      remainingUsd,
      workspaces: workspaces.map((w) => ({
        brandKey: w.brandKey,
        displayName: w.displayName,
        slotState: w.slotState,
      })),
    });

    if (account.status === "active" || account.status === "past_due") {
      payingAccounts += 1;
      mrrUsd += monthlyRevenueUsd(account, env);
    }
  }

  return {
    accounts: rows,
    committed: {
      dataforseo: round6(committed.dataforseo),
      openrouter: round6(committed.openrouter),
    },
    totals: { payingAccounts, mrrUsd: round2(mrrUsd) },
  };
}

export type OpsFloatPool = {
  provider: ProviderKey;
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

export type ProviderBalanceView = {
  ok: boolean;
  balanceUsd: number | null;
  fetchedAt: string | null;
};

export function assembleOpsFloat(i: {
  balances: Record<ProviderKey, ProviderBalanceView>;
  committed: { dataforseo: number; openrouter: number };
  env?: Record<string, string | undefined>;
}): { float: OpsFloat; shortfall: boolean; minHeadroomUsd: number } {
  const env = i.env ?? process.env;
  const minHeadroomUsd = floatMinHeadroomUsd(env);
  const cov = coverage({
    balances: {
      dataforseo: i.balances.dataforseo.ok ? i.balances.dataforseo.balanceUsd : null,
      openrouter: i.balances.openrouter.ok ? i.balances.openrouter.balanceUsd : null,
    },
    committed: i.committed,
    minHeadroomUsd,
  });

  const pools: OpsFloatPool[] = PROVIDERS.map((provider) => {
    const view = i.balances[provider];
    const pool = cov.pools.find((p) => p.provider === provider);
    const committedUsd = pool?.committedUsd ?? i.committed[provider];
    const headroomUsd =
      pool?.headroomUsd ??
      (view.ok && view.balanceUsd !== null ? view.balanceUsd - committedUsd : null);
    return {
      provider,
      balanceUsd: view.ok ? view.balanceUsd : null,
      fetchedAt: view.fetchedAt,
      ok: view.ok,
      committedUsd,
      headroomUsd,
      status: pool?.status ?? "unknown",
    };
  });

  const allKnown = pools.every((pool) => pool.headroomUsd !== null);
  const soloPlansCoverable = allKnown
    ? plansCoverable(
        Math.min(...pools.map((pool) => pool.headroomUsd as number)),
        { brands: 1, credits: 1000 },
        env,
      )
    : 0;

  return {
    float: { pools, soloPlansCoverable },
    shortfall: cov.shortfall,
    minHeadroomUsd,
  };
}

export type BalanceSnapshotView = {
  ok: boolean;
  balanceUsd: number | null;
  fetchedAt: string | null;
};

export async function readLatestBalanceSnapshots(
  admin: SupabaseClient,
): Promise<Record<ProviderKey, BalanceSnapshotView>> {
  const out = {} as Record<ProviderKey, BalanceSnapshotView>;
  for (const provider of PROVIDERS) {
    const { data, error } = await admin
      .from("provider_balance_snapshots")
      .select("ok, balance_usd, fetched_at")
      .eq("provider", provider)
      .order("fetched_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) {
      throw new AppError(503, "billing_unavailable", "Billing is unavailable. Try again.");
    }
    const row = (data ?? null) as {
      ok?: unknown;
      balance_usd?: unknown;
      fetched_at?: unknown;
    } | null;
    if (!row) {
      out[provider] = { ok: false, balanceUsd: null, fetchedAt: null };
      continue;
    }
    const balance = row.ok === true ? finiteNumberOrNull(row.balance_usd) : null;
    out[provider] = {
      ok: row.ok === true && balance !== null,
      balanceUsd: balance,
      fetchedAt: typeof row.fetched_at === "string" ? row.fetched_at : null,
    };
  }
  return out;
}

export type EvaluateFloatDeps = FloatDeps & {
  balances?: ProviderBalances;
  allocation?: AllocationResult;
};

export type EvaluateFloatResult = {
  float: OpsFloat;
  controls: BillingControls;
  shortfall: boolean;
  accounts: AllocationRow[];
  totals: { payingAccounts: number; mrrUsd: number };
  alertsSent: boolean;
};

function signedUsd(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toFixed(2)}`;
}

function shortfallReason(pools: OpsFloatPool[]): string {
  const shorts = pools.filter((pool) => pool.status === "short");
  const detail = shorts
    .map((pool) => `${pool.provider} headroom ${signedUsd(pool.headroomUsd ?? 0)}`)
    .join(", ");
  return `Provider balance shortfall: ${detail || "headroom below zero"}`.slice(0, 300);
}

export async function evaluateFloat(
  admin: SupabaseClient,
  env: Record<string, string | undefined>,
  now: Date,
  deps: EvaluateFloatDeps = {},
): Promise<EvaluateFloatResult> {
  const balances =
    deps.balances ?? (await (deps.fetchBalances ?? fetchProviderBalances)({ env }));
  const fetchedAt = now.toISOString();

  for (const provider of PROVIDERS) {
    const balance = balances[provider];
    const { error } = await admin.from("provider_balance_snapshots").insert({
      provider,
      ok: balance.ok,
      balance_usd: balance.ok ? balance.balanceUsd : null,
      error_code: balance.ok ? null : (balance.errorCode ?? "fetch_failed"),
      fetched_at: fetchedAt,
    });
    if (error) {
      throw new AppError(503, "billing_unavailable", "Billing is unavailable. Try again.");
    }
  }

  const allocation =
    deps.allocation ??
    (await computeAllocation(admin, env, now, {
      store: deps.store,
      lookupEmail: deps.lookupEmail,
    }));

  const views: Record<ProviderKey, ProviderBalanceView> = {
    dataforseo: {
      ok: balances.dataforseo.ok,
      balanceUsd: balances.dataforseo.ok ? balances.dataforseo.balanceUsd : null,
      fetchedAt,
    },
    openrouter: {
      ok: balances.openrouter.ok,
      balanceUsd: balances.openrouter.ok ? balances.openrouter.balanceUsd : null,
      fetchedAt,
    },
  };
  const assembled = assembleOpsFloat({
    balances: views,
    committed: allocation.committed,
    env,
  });

  const readControls = deps.readControls ?? readBillingControls;
  const writeControls = deps.writeControls ?? writeBillingControls;
  let controls = await readControls(admin);

  if (assembled.shortfall && pauseOnShortfallEnabled(env) && !controls.purchasesPaused) {
    controls = await writeControls(admin, {
      purchasesPaused: true,
      autoPaused: true,
      pausedReason: shortfallReason(assembled.float.pools),
      updatedBy: "billing.float",
    });
  } else if (
    !assembled.shortfall &&
    controls.autoPaused &&
    assembled.float.pools.every((pool) => pool.status === "ok")
  ) {
    controls = await writeControls(admin, {
      purchasesPaused: false,
      autoPaused: false,
      pausedReason: null,
      updatedBy: "billing.float",
    });
  }

  let alertsSent = false;
  const needAlert = assembled.float.pools.some(
    (pool) =>
      pool.headroomUsd !== null &&
      pool.headroomUsd < assembled.minHeadroomUsd,
  );
  if (needAlert) {
    const summary: FloatLowSummary = {
      pools: assembled.float.pools.map((pool) => ({
        provider: pool.provider,
        headroomUsd: pool.headroomUsd,
        status: pool.status,
      })),
      minHeadroomUsd: assembled.minHeadroomUsd,
    };
    try {
      await (deps.notifyFloatLow ?? notifyFloatLow)(admin, summary, env);
      alertsSent = true;
    } catch (err) {
      console.warn("[billing] float alert notification failed");
    }
  }

  return {
    float: assembled.float,
    controls,
    shortfall: assembled.shortfall,
    accounts: allocation.accounts,
    totals: allocation.totals,
    alertsSent,
  };
}
