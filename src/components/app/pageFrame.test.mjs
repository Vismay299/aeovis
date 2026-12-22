// qa04-1: seven pages rendered their own PageFrame inside the shell's, so
// their headers sat 24px right and down of every other page's. A nested
// PageFrame now adds no second padding, width or entrance.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml } from "../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

async function loadPageFrame() {
  const utils = await import("../../shared/utils.ts");
  return compileJsx(path.join(here, "PageFrame.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/shared/utils", utils],
    ]),
  });
}

test("one PageFrame pads and enters; a nested one adds only its className", async () => {
  const { PageFrame } = await loadPageFrame();
  const html = renderToHtml(() =>
    React.createElement(
      PageFrame,
      null,
      React.createElement(PageFrame, { className: "min-w-0 overflow-x-hidden" }, "page")
    )
  );
  assert.equal(html.match(/md:px-6/g)?.length, 1, "padding once");
  assert.equal(html.match(/animate-page-in/g)?.length, 1, "entrance once");
  assert.equal(html.match(/max-w-7xl/g)?.length, 1, "width once");
  assert.match(html, /data-nested="" class="space-y-5 min-w-0 overflow-x-hidden"/);
});

test("a PageFrame on its own keeps its padding and width", async () => {
  const { PageFrame } = await loadPageFrame();
  const html = renderToHtml(PageFrame, { children: "page" });
  assert.match(html, /px-4 py-4 pb-24 md:px-6 md:py-6 md:pb-8/);
  assert.match(html, /mx-auto animate-page-in space-y-5 max-w-7xl/);
  assert.doesNotMatch(html, /data-nested/);
});
