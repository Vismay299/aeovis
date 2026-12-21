import { profileBody } from "../../../../../server/local/local.contract.ts";
import { lookupBusinessProfile } from "../../../../../server/local/profile.ts";
import { approve, gate, jsonOk, parseBody, refundCharge, respond, type LocalRouteDeps } from "../../../../../server/local/routeKit.ts";

export const dynamic = "force-dynamic";

export async function POST(request: Request, _ctx?: unknown, deps?: LocalRouteDeps): Promise<Response> {
  return respond(async () => {
    const body = await parseBody(request, profileBody);
    const ws = await gate(request, body.brand_key, deps);
    const { approvedMaxUsd, charge } = await approve(
      "local.profile.lookup",
      ws,
      { identifier: body.identifier, near: body.near, locationCode: body.locationCode },
      body.maxUsd,
      deps,
      { idempotencyKey: `local.profile:${body.requestId}` },
    );
    let result;
    try {
      result = await lookupBusinessProfile(
        ws,
        {
          identifier: body.identifier,
          near: body.near,
          locationCode: body.locationCode,
          languageCode: body.languageCode,
          save: body.save,
          maxUsd: approvedMaxUsd,
          requestId: body.requestId,
        },
        deps,
      );
    } catch (err) {
      await refundCharge(charge, "local_profile_failed");
      throw err;
    }
    await charge?.complete();
    return jsonOk(result);
  });
}
