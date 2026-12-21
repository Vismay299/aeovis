import { getLocalSerpResults } from "../../../../../server/local/localSerp.ts";
import { serpBody } from "../../../../../server/local/local.contract.ts";
import { approve, gate, jsonOk, parseBody, refundCharge, respond, type LocalRouteDeps } from "../../../../../server/local/routeKit.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request, _ctx?: unknown, deps?: LocalRouteDeps): Promise<Response> {
  return respond(async () => {
    const body = await parseBody(request, serpBody);
    const ws = await gate(request, body.brand_key, deps);
    const { brand_key: _brandKey, maxUsd, requestId, ...input } = body;
    const { approvedMaxUsd, charge } = await approve(
      "local.serp.search",
      ws,
      input,
      maxUsd,
      deps,
      { idempotencyKey: `local.serp:${requestId}` },
    );
    let result;
    try {
      result = await getLocalSerpResults(ws, { ...input, maxUsd: approvedMaxUsd, requestId }, deps);
    } catch (err) {
      await refundCharge(charge, "local_serp_failed");
      throw err;
    }
    await charge?.complete();
    return jsonOk(result);
  });
}
