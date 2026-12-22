// Content Studio is off on production (wrangler.jsonc), so no public page may
// present it as available. When it launches, drop these labels and this test.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = (rel) => readFile(new URL(`../${rel}`, import.meta.url), "utf8");

test("the home page labels Content Studio as coming soon", async () => {
  assert.match(await read("components/landing2/Studio.jsx"), /Content Studio <span className="lp2-chip">Coming soon<\/span>/);
  assert.match(await read("components/landing2/Faq.jsx"), /Content Studio is coming soon\./);
});

test("the use-cases and demo pages label Content Studio as coming soon", async () => {
  const useCases = await read("app/use-cases/page.jsx");
  assert.match(useCases, /Content Studio is coming soon\./);
  assert.doesNotMatch(useCases, /Use the Content Studio/);
  const demo = await read("app/demo/page.jsx");
  assert.match(demo, /Content Studio, which is coming soon/);
  assert.match(demo, /title="Content workflow \(coming soon\)"/);
  assert.match(demo, /title="Agents \(coming soon\)"/);
});
