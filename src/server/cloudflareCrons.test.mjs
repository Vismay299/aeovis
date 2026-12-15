import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

// Each cron trigger in wrangler.jsonc must map to a route in cloudflare/worker.ts,
// or the Worker logs "no route mapped" and the job silently never runs.
const wrangler = fs.readFileSync(new URL("../../wrangler.jsonc", import.meta.url), "utf8");
const worker = fs.readFileSync(new URL("../../cloudflare/worker.ts", import.meta.url), "utf8");

const configured = JSON.parse(/"crons":\s*(\[[^\]]*\])/.exec(wrangler)[1]);
const block = /CRON_ROUTES[^=]*=\s*\{([\s\S]*?)\n\};/.exec(worker)[1];
const routes = new Map(
  [...block.matchAll(/^\s*"([^"]+)":\s*\[([^\]]*)\]/gm)].map((m) => [m[1], [...m[2].matchAll(/"([^"]+)"/g)].map((p) => p[1])])
);

test("every production cron trigger has a route, and every route has a trigger", () => {
  assert.deepEqual([...routes.keys()].sort(), [...configured].sort());
});

test("the 10-minute sweep runs the scan and content workers, and never the daily content batch", () => {
  assert.deepEqual(routes.get("*/10 * * * *"), ["/api/scan/worker", "/api/content/worker"]);
  const batchRuns = [...routes].filter(([, paths]) => paths.some((p) => p.includes("batch=1")));
  assert.deepEqual(batchRuns.map(([cron]) => cron), ["0 1 * * *"]);
});
