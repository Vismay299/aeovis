// Guards for the shared surface fixes from the launch QA. These rules live in
// CSS and class lists, so the guard reads them.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFile(path.join(here, rel), "utf8");

test("qa15-3: the page entrance leaves nothing behind once it lands", async () => {
  const css = await read("motion.css");
  const rule = css.match(/@utility animate-page-in \{([^}]*)\}/)[1];
  assert.match(rule, /animation: page-in [^;]* backwards;/);
  assert.doesNotMatch(rule, /\bboth\b|\bforwards\b/, "a fill that outlives the animation keeps a containing block");
});

test("qa04-4: the scroll bar rests empty when its pane cannot scroll", async () => {
  const css = await read("motion.css");
  assert.match(css, /^\.scroll-progress \{\s*scale: 0 1;\s*\}/m);
});

test("qa18-7: a rounded-full control keeps its round shape", async () => {
  const css = await read("shapes.css");
  assert.match(css, /\[data-shape\] \[data-slot="button"\]:not\(\.rounded-full\),/);
});

test("qa04-2 / qa14-9 / qa20-10: facade buttons and cards take the shared metrics", async () => {
  const css = await read("../components/design-system/primitives.css");
  assert.match(css, /\.pv-btn\.group\\\/button \{[^}]*min-height: revert-layer;[^}]*font: revert-layer;/);
  assert.match(css, /\.pv-btn--sm:not\(\.group\\\/button\) \{/);
  assert.match(css, /\.pv-btn--danger:not\(\.group\\\/button\) \{/);
  assert.match(css, /\.pv-card:not\(\.group\\\/card\) \.pv-card__title \{/);
});

test("qa11-1 / qa12-2 / qa12-6: the slider keeps a usable width and uses the app tokens", async () => {
  const src = await read("../components/kokonutui/slide-to-confirm.tsx");
  assert.match(src, /"relative w-full min-w-56 max-w-sm grow select-none"/);
  assert.doesNotMatch(src, /zinc|emerald/);
});

test("qa04-5 / qa20-2: the sidebar list shows a scroll cue and keeps the current row in view", async () => {
  const src = await read("../components/ui/sidebar.tsx");
  assert.doesNotMatch(src, /no-scrollbar/);
  assert.match(src, /data-scroll-fade=\{fade\}/);
  assert.match(src, /revealCurrentRow\(el\)/);
});
