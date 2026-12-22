// qa10-3 / qa10-5: the saved-keywords list returns the FILTERED total. The
// empty state and the stats refresh (which covers every saved keyword) need to
// know whether the workspace has any saved keywords at all, whatever the
// filters say.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx } from "../../../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const zod = await import("zod");

async function load() {
  return compileJsx(path.join(here, "hooks", "useSavedKeywordsQuery.ts"), {
    typescript: true,
    autoNull: ["@/", "@tanstack/react-query"],
    modules: new Map([
      ["react", React],
      ["zod", zod],
      ["@/shared/keywords", { SAVED_KEYWORD_PAGE_SIZES: [50, 100, 250] }],
    ]),
  });
}

test("no filters: the list's own total is the workspace total", async () => {
  const { workspaceSavedTotal } = await load();
  assert.equal(workspaceSavedTotal({ activeFilterCount: 0, filteredTotal: 0, unfilteredTotal: undefined }), 0);
  assert.equal(workspaceSavedTotal({ activeFilterCount: 0, filteredTotal: 12, unfilteredTotal: undefined }), 12);
  assert.equal(workspaceSavedTotal({ activeFilterCount: 0, filteredTotal: undefined, unfilteredTotal: undefined }), null);
});

test("filters matching nothing in an empty workspace: still zero saved", async () => {
  const { workspaceSavedTotal } = await load();
  assert.equal(workspaceSavedTotal({ activeFilterCount: 1, filteredTotal: 0, unfilteredTotal: 0 }), 0);
});

test("filters matching nothing in a full workspace: not zero", async () => {
  const { workspaceSavedTotal } = await load();
  assert.equal(workspaceSavedTotal({ activeFilterCount: 2, filteredTotal: 0, unfilteredTotal: 40 }), 40);
  // Unknown until the unfiltered read lands, never a false 0.
  assert.equal(workspaceSavedTotal({ activeFilterCount: 2, filteredTotal: 0, unfilteredTotal: undefined }), null);
  // Filtered rows already prove the workspace has some.
  assert.ok(workspaceSavedTotal({ activeFilterCount: 1, filteredTotal: 3, unfilteredTotal: undefined }) > 0);
});
