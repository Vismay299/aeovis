import { AppError } from "../../../../../shared/http/appError.ts";
import { toErrorResponse } from "../../../../../shared/http/errors.ts";
import { isFeatureEnabled } from "../../../../../server/features/flags.ts";
import {
  requireWorkspace,
  type RequireWorkspaceDeps,
} from "../../../../../server/workspace/requireWorkspace.ts";
import { requireApprovedPrice } from "../../../../../shared/pricing/pricedActions.ts";
import "../../../../../shared/pricing/actions/domain.ts";
import { parseResearchTargetOrThrow } from "../../../../../server/research/target.ts";
import {
  isLabsLocationCode,
  resolveLabsMarket,
  workspaceMarket,
} from "../../../../../shared/keyword-locations.ts";
import {
  domainBrandQuery,
  domainKeywordsRequestBody,
} from "../../../../../server/domain/domain.contract.ts";
import {
  getKeywordsPage,
  type DomainServiceDeps,
} from "../../../../../server/domain/domainService.ts";
import { createLabsClient } from "../../../../../shared/providers/dataforseo/labs.ts";
import { toResearchError } from "../../../../../server/research/providerErrors.ts";
import type { CreditCharge } from "../../../../../server/billing/credits.ts";

async function refundCharge(charge: CreditCharge | null, reason: string): Promise<void> {
  if (!charge) return;
  try {
    await charge.refund(reason);
  } catch (err) {
    const code =
      err && typeof err === "object" && "code" in err
        ? String((err as { code?: unknown }).code ?? "")
        : "";
    console.error("[billing] credit refund failed", { reason, code: code || null });
  }
}

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export type DomainKeywordsRouteDeps = RequireWorkspaceDeps & {
  isFeatureEnabled?: typeof isFeatureEnabled;
  requireApprovedPrice?: typeof requireApprovedPrice;
  getKeywordsPage?: typeof getKeywordsPage;
  createLabsClient?: typeof createLabsClient;
  serviceDeps?: Partial<DomainServiceDeps>;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function queryBrandKey(request: Request): string | undefined {
  const raw: Record<string, string> = {};
  for (const [key, value] of new URL(request.url).searchParams) raw[key] = value;
  const parsed = domainBrandQuery.safeParse(raw);
  if (!parsed.success) {
    throw new AppError(400, "invalid_request", "Check the query and try again.");
  }
  return parsed.data.brand_key;
}

export async function POST(
  request: Request,
  _ctx?: unknown,
  deps?: DomainKeywordsRouteDeps,
): Promise<Response> {
  try {
    let bodyRaw: unknown;
    try {
      bodyRaw = await request.json();
    } catch {
      throw new AppError(400, "invalid_request", "The request body must be JSON.");
    }

    const parsed = domainKeywordsRequestBody.safeParse(bodyRaw);
    if (!parsed.success) {
      throw new AppError(
        400,
        "invalid_request",
        "Check the highlighted fields and try again.",
      );
    }
    const body = parsed.data;

    const brandKey = queryBrandKey(request);
    const workspace = await requireWorkspace(request, { brandKey }, deps);

    const checkFlag = deps?.isFeatureEnabled ?? isFeatureEnabled;
    if (!(await checkFlag("domain_research", workspace.brandKey))) {
      throw new AppError(
        404,
        "feature_unavailable",
        "This page is not available for your workspace yet.",
      );
    }

    const target = parseResearchTargetOrThrow(body.domain, body.scope);

    if (body.locationCode !== undefined && !isLabsLocationCode(body.locationCode)) {
      throw new AppError(
        400,
        "invalid_location",
        "Domain research is not available for this country.",
      );
    }

    const market = resolveLabsMarket(
      { locationCode: body.locationCode, languageCode: body.languageCode },
      workspaceMarket(workspace.brand),
    );

    let charge: CreditCharge | null = null;
    if (!body.cacheOnly) {
      const approveFn = deps?.requireApprovedPrice ?? requireApprovedPrice;
      const approved = await approveFn(
        "domain.keywords.page",
        {
          brandKey: workspace.brandKey,
          admin: workspace.admin,
          env: process.env,
          now: new Date(),
        },
        {
          domain: target.display,
          scope: target.scope,
          locationCode: market.locationCode,
          languageCode: market.languageCode,
          pageSize: body.pageSize,
        },
        body.maxUsd,
        { idempotencyKey: `domain.research:${body.requestId}:keywords` },
      );
      charge = approved.charge ?? null;
    }

    const labs = (deps?.createLabsClient ?? createLabsClient)();
    const serviceDeps: DomainServiceDeps = {
      labs,
      brandKey: workspace.brandKey,
      requestId: body.requestId,
      maxUsd: body.maxUsd,
      cacheOnly: body.cacheOnly,
      ...deps?.serviceDeps,
    };

    let result;
    try {
      const getKeywordsPageFn = deps?.getKeywordsPage ?? getKeywordsPage;
      result = await getKeywordsPageFn(
        {
          domain: body.domain,
          scope: body.scope,
          locationCode: market.locationCode,
          languageCode: market.languageCode,
          page: body.page,
          pageSize: body.pageSize,
          sortMode: body.sortMode,
          sortOrder: body.sortOrder,
          filters: body.filters,
          search: body.search,
        },
        serviceDeps,
      );
    } catch (err) {
      await refundCharge(charge, "domain_page_failed");
      throw toResearchError(err, {
        unavailableCode: "domain_unavailable",
        unavailableMessage: "Domain data is unavailable right now. Please retry.",
      });
    }

    if (!result) {
      await refundCharge(charge, "not_cached");
      return json({
        status: "not_cached",
        domain: target.hostname,
        page: body.page,
        pageSize: body.pageSize,
      });
    }

    await charge?.complete();

    return json({
      status: "ok",
      domain: target.hostname,
      page: result.page,
      pageSize: result.pageSize,
      totalCount: result.totalCount,
      hasMore: result.hasMore,
      keywords: result.keywords,
      cached: result.cached,
      fetchedAt: result.fetchedAt,
      provenance: result.provenance,
    });
  } catch (err) {
    return toErrorResponse(err);
  }
}
