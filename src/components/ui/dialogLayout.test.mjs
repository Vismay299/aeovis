// Shared dialog layout fixes from the launch QA:
// - qa06-3: a caller's bare `max-w-4xl` lost to the default `sm:max-w-sm`.
// - qa07-6 / qa09-4 / qa05-8 / qa16-3: full-screen mobile dialogs were a grid
//   whose rows stretched to 100dvh, floating the footer mid-screen.
// - qa16-2: a tall dialog clipped its footer; the footer is now sticky.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import React from "react";
import { compileJsx, renderToHtml, anyNamedExport } from "../../server/renderHarness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

const part = (tag = "div") =>
  function Part({ children, render, className, ...rest }) {
    if (render) return React.cloneElement(render, rest, children);
    const props = { className: typeof className === "string" ? className : undefined };
    for (const [key, value] of Object.entries(rest)) {
      if (key.startsWith("data-") && value !== undefined) props[key] = value;
    }
    return React.createElement(tag, props, children);
  };

async function loadDialog() {
  const utils = await import("../../shared/utils.ts");
  return compileJsx(path.join(here, "dialog.tsx"), {
    typescript: true,
    modules: new Map([
      ["react", React],
      ["@/shared/utils", utils],
      ["lucide-react", anyNamedExport],
      ["@/components/ui/button", { Button: part("button") }],
      [
        "@base-ui/react/dialog",
        {
          Dialog: {
            Root: part(),
            Trigger: part("button"),
            Portal: ({ children }) => children,
            Close: part("button"),
            Backdrop: part(),
            Popup: part(),
            Title: part("h2"),
            Description: part("p"),
          },
        },
      ],
    ]),
  });
}

test("a bare max-w from the caller sizes the dialog from sm up", async () => {
  const { dialogWidthClassName, DialogContent } = await loadDialog();
  assert.equal(dialogWidthClassName("max-w-4xl"), "sm:max-w-4xl");
  assert.equal(dialogWidthClassName("p-2 max-w-2xl"), "p-2 sm:max-w-2xl");
  assert.equal(dialogWidthClassName("sm:max-w-lg max-h-[85vh]"), "sm:max-w-lg max-h-[85vh]");
  assert.equal(dialogWidthClassName(undefined), undefined);

  const html = renderToHtml(DialogContent, { className: "max-w-4xl", children: "x" });
  assert.match(html, /sm:max-w-4xl/);
  assert.doesNotMatch(html, /sm:max-w-sm/);
  assert.match(html, /max-w-\[calc\(100%-2rem\)\]/, "the mobile margin stays");
});

test("a full-screen mobile dialog is a column, not a stretched grid", async () => {
  const { DialogContent } = await loadDialog();
  const html = renderToHtml(DialogContent, { fullScreenOnMobile: true, children: "x" });
  assert.match(html, /data-fullscreen=""/);
  assert.match(html, /max-sm:flex /);
  assert.match(html, /max-sm:flex-col/);
  assert.match(html, /max-sm:h-\[100dvh\]/);
});

test("the footer is sticky and opaque, and shapes.css pins it on mobile", async () => {
  const { DialogFooter } = await loadDialog();
  const html = renderToHtml(DialogFooter, { children: "x" });
  assert.match(html, /sticky -bottom-4/);
  assert.doesNotMatch(html, /bg-muted\/50/);

  const shapes = await readFile(path.join(here, "../../styles/shapes.css"), "utf8");
  const mobile = shapes.slice(shapes.indexOf("Full screen below `sm`"));
  assert.match(mobile, /\[data-fullscreen\] \[data-slot="dialog-footer"\] \{\s*margin-top: auto;/);
  assert.match(mobile, /border-radius: 0;/);
  assert.match(mobile, /> \[data-slot="dialog-close"\] \{\s*position: sticky;/);
  assert.match(mobile, /> :has\(\[data-slot="dialog-footer"\]\) \{\s*display: flex;/);
});
