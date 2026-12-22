// Launch QA qa02-1/-8/-9: the public demo lays out with Tailwind, not the
// retired pv-* layout classes, and speaks to a signed-out visitor.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFileSync } from "node:fs";

const src = readFileSync(path.join(import.meta.dirname, "page.jsx"), "utf8");

test("the demo uses no retired pv-* layout classes", () => {
  assert.doesNotMatch(src, /\bpv-(stack|grid)/);
  assert.match(src, /className="flex flex-col gap-6"/);
  assert.match(src, /className="grid gap-4 md:grid-cols-2"/);
});

test("the demo header offers sign-in, not a workspace a visitor does not have", () => {
  assert.doesNotMatch(src, /Back to workspace/);
  assert.match(src, /href="\/login\?next=%2Fportal%2Fscans"/);
  assert.match(src, /<h1[^>]*>Test the scan &amp; content workflow<\/h1>/);
});

test("the simulation disclaimer appears once (inside the mock scan panel)", () => {
  assert.doesNotMatch(src, /Simulation only/);
  assert.match(src, /<MockScanPanel \/>/);
});
