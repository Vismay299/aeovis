import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * qa20-3 / qa20-7 — the legacy /dashboard routes and a signed-in customer.
 *
 * Source-level, like src/server/dashboardLoadState.test.mjs: this repo has no
 * render harness for these client routes, so the assertions pin the decisions
 * that carry the behaviour.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFile(path.join(HERE, rel), "utf8");

test("qa20-3: a customer refused by the operator scan read goes to the workspace's reports", async () => {
  const src = await read("[brand]/page.js");
  assert.match(src, /res\.status === 401 \|\| res\.status === 403/);
  assert.match(src, /router\.replace\("\/portal\/scans"\)/);
  // The 401/403 branch runs before the generic failure branch.
  assert.ok(src.indexOf("res.status === 401") < src.indexOf("if (!res.ok)"));
});

test("qa20-3: no raw HTTP status and no unstyled error markup reach a customer", async () => {
  const src = await read("[brand]/page.js");
  assert.doesNotMatch(src, /HTTP \$\{/, "the error copy must not name an HTTP status");
  assert.doesNotMatch(src, /<main role="alert">/, "errors render through DashboardShell's styled state");
  assert.match(src, /<DashboardShell[^>]*error=\{error\}/);
});

test("qa20-7: /dashboard sends a signed-in visitor with nothing handed over to /portal", async () => {
  const src = await read("page.js");
  assert.match(src, /auth\s*\.getSession\(\)/);
  assert.match(src, /if \(data\?\.session\) router\.replace\("\/portal"\)/);
  // The session check sits in the nothing-handed-over branch; the sample and
  // handed-over scan paths below it are unchanged.
  assert.ok(src.indexOf("if (!current)") < src.indexOf("getSession"));
  assert.ok(src.indexOf("current.isSample") > src.indexOf("getSession"));
  assert.match(src, /setMode\("empty"\)/, "a visitor with no session keeps the first-run state");
});
