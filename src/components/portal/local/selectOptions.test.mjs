// qa11-3: Base UI's Select shows the raw value in a closed trigger unless the
// root gets `items`. These lists are what the Local SEO selects pass, so a
// trigger reads "2 km", "Mobile", "Google Maps", "Newest" — never "2",
// "mobile", "maps", "newest", or a collection's UUID.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEVICE_OPTIONS,
  GRID_SPACING_OPTIONS,
  GRID_ZOOM_OPTIONS,
  NEARBY_CLAIMED_OPTIONS,
  NEARBY_SORT_OPTIONS,
  RESULTS_TYPE_OPTIONS,
  REVIEW_SORT_OPTIONS,
  collectionOptions,
} from "./selectOptions.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const labelOf = (options, value) => options.find((o) => o.value === value)?.label;

test("the default value of every Local select has a human label", () => {
  assert.equal(labelOf(GRID_SPACING_OPTIONS, "2"), "2 km");
  assert.equal(labelOf(GRID_SPACING_OPTIONS, "0.5"), "0.5 km");
  assert.equal(labelOf(DEVICE_OPTIONS, "mobile"), "Mobile");
  assert.equal(labelOf(GRID_ZOOM_OPTIONS, "auto"), "Auto");
  assert.equal(labelOf(GRID_ZOOM_OPTIONS, "12"), "12");
  assert.equal(labelOf(RESULTS_TYPE_OPTIONS, "maps"), "Google Maps");
  assert.equal(labelOf(REVIEW_SORT_OPTIONS, "newest"), "Newest");
  assert.equal(labelOf(NEARBY_CLAIMED_OPTIONS, "any"), "Any");
  assert.equal(labelOf(NEARBY_SORT_OPTIONS, "relevance"), "Relevance");
});

test("an earlier collection is labelled by date and count, not its id", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const [option] = collectionOptions(
    [{ id, createdAt: "2026-12-01T10:00:00Z", itemCount: 40 }],
    "reviews",
  );
  assert.equal(option.value, id);
  assert.ok(!option.label.includes(id));
  assert.match(option.label, / · 40 reviews$/);
});

test("every Local select whose values are codes passes items to its root", () => {
  // Each Select root in these files must carry `items=`; the depth selects
  // (values equal their labels) are the only exemption.
  const files = ["GridTab.tsx", "LocalResultsTab.tsx", "ReviewsTab.tsx", "BusinessPicker.tsx"];
  for (const file of files) {
    const source = fs.readFileSync(path.join(here, file), "utf8");
    const roots = source.split(/<Select\b(?![A-Za-z])/).slice(1);
    for (const root of roots) {
      const props = root.slice(0, root.indexOf(">"));
      const value = /value=\{([^}]+)\}/.exec(props)?.[1] ?? "";
      if (/depth/i.test(value)) continue;
      assert.match(props, /items=\{/, `${file}: <Select value={${value}}> has no items`);
    }
  }
});

test("the Reviews sort select is not nested inside a tooltip button", () => {
  const source = fs.readFileSync(path.join(here, "ReviewsTab.tsx"), "utf8");
  assert.ok(!source.includes("TooltipTrigger"));
});
