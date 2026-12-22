// rq08-3: while the billing overview loads, a credits-billed workspace must not
// see the USD branch of a price note. useCreditsBilling() is three-valued:
// true (credits), false (USD), null (not known yet: show no price text).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compileJsx } from "../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

async function load({ portal, overview }) {
  return compileJsx(path.join(here, "useCreditsBilling.ts"), {
    typescript: true,
    modules: new Map([
      ["@/components/portal/PortalShell", {
        usePortal() {
          if (!portal) throw new Error("outside PortalShell");
          return portal;
        },
      }],
      ["@/components/portal/billing/hooks/useBilling", { useBillingOverview: () => overview }],
      ["@/shared/billing/rateCard", await import("../../../shared/billing/rateCard.ts")],
    ]),
  });
}

test("creditsBillingState: known states and the loading gap", async () => {
  const { creditsBillingState } = await load({ portal: null, overview: {} });
  assert.equal(creditsBillingState({ billingEnabled: false, pending: true, managed: undefined }), false);
  assert.equal(creditsBillingState({ billingEnabled: true, pending: true, managed: undefined }), null);
  assert.equal(creditsBillingState({ billingEnabled: true, pending: false, managed: true }), true);
  assert.equal(creditsBillingState({ billingEnabled: true, pending: false, managed: false }), false);
  // A failed overview keeps the USD copy, as before.
  assert.equal(creditsBillingState({ billingEnabled: true, pending: false, managed: undefined }), false);
});

test("useCreditsBilling is null while a billing workspace's overview loads", async () => {
  const portal = { brandKey: "acme", features: { billing: true } };
  const loading = await load({ portal, overview: { isPending: true, data: undefined } });
  assert.equal(loading.useCreditsBilling(), null);
  const managed = await load({ portal, overview: { isPending: false, data: { managed: true } } });
  assert.equal(managed.useCreditsBilling(), true);
});

test("unmanaged workspaces keep USD at once, with no loading gap", async () => {
  const noFeature = await load({ portal: { brandKey: "acme", features: {} }, overview: { isPending: true } });
  assert.equal(noFeature.useCreditsBilling(), false);
  const outside = await load({ portal: null, overview: { isPending: true } });
  assert.equal(outside.useCreditsBilling(), false);
});
