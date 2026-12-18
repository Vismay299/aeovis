import assert from "node:assert/strict";
import { once } from "node:events";
import { register } from "node:module";
import test from "node:test";
import { isMainThread, Worker, workerData } from "node:worker_threads";

// Each route can be the first module loaded in a fresh Worker. Importing the
// quote endpoint or another route first would hide missing action registrations.
if (isMainThread) {
  for (const [route, action] of Object.entries({
    "domain/overview": "domain.lookup.run",
    "domain/keywords": "domain.keywords.page",
    "domain/pages": "domain.pages.page",
    "domain/competitors": "domain.competitors.run",
    "backlinks/overview": "backlinks.lookup.run",
    "backlinks/rows": "backlinks.page",
    "backlinks/referring-domains": "backlinks.page",
    "backlinks/top-pages": "backlinks.page",
  })) {
    test(`cold POST ${route} can price ${action} before spending`, async () => {
      const worker = new Worker(new URL(import.meta.url), { workerData: { route, action } });
      const [code] = await once(worker, "exit");
      assert.equal(code, 0);
    });
  }
} else {
  register(new URL("../customerRoutes.test.hooks.mjs", import.meta.url));
  const { route, action } = workerData;
  const { POST } = await import(`../../app/api/customer/${route}/route.ts`);
  const brandKey = "offcult.in";
  const request = new Request(`https://perceev.test/api/customer/${route}?brand_key=${brandKey}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...(route.startsWith("domain/") ? { domain: brandKey } : { target: brandKey }),
      ...(route === "domain/competitors" ? { keywords: ["blinds"] } : {}),
      requestId: crypto.randomUUID(),
      cacheOnly: false,
      maxUsd: 0.000001, // Force a fresh quote to be returned before any provider call.
    }),
  });
  const response = await POST(request, {}, {
    getCustomerContext: async () => ({
      user: { id: "user-1" },
      brands: [{ brandKey, role: "owner", is_active: true }],
    }),
    getSupabaseAdmin: () => ({}),
    isFeatureEnabled: async () => true,
    createLabsClient: () => assert.fail("Unexpected Labs call"),
    createBacklinksClient: () => assert.fail("Unexpected Backlinks call"),
    labs: {},
  });
  const result = await response.json();
  assert.equal(result.code, "price_changed");
  assert.equal(response.status, 409);
  assert.equal(result.details.quote.action, action);
}
