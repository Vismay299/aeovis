// qa12-1: changing the Domain page's inner tab (or sort) opened another
// identical "example.com" search tab, because tabs were keyed on the whole
// input. Tabs are now kept one per label.
import test from "node:test";
import assert from "node:assert/strict";
import { dedupeTabsByLabel, openOrReuseTabState } from "./searchTabLabels.ts";

type Input = { domain: string; tab: string };
const tab = (id: string, label: string, input: Input) => ({
  id,
  label,
  input,
  createdAt: 1,
  viewedAt: null,
});

test("a new input under an open label moves that tab instead of opening another", () => {
  const start = {
    tabs: [tab("a", "example.com", { domain: "example.com", tab: "keywords" })],
    activeTabId: "a",
  };
  const next = openOrReuseTabState(start, {
    label: "example.com",
    input: { domain: "example.com", tab: "pages" },
    id: "b",
    now: 2,
  });
  assert.equal(next.tabs.length, 1);
  assert.equal(next.activeTabId, "a");
  assert.deepEqual(next.tabs[0].input, { domain: "example.com", tab: "pages" });
});

test("a new label still opens a new tab, and an identical input reuses its tab", () => {
  const start = {
    tabs: [tab("a", "example.com", { domain: "example.com", tab: "keywords" })],
    activeTabId: null,
  };
  const other = openOrReuseTabState(start, {
    label: "other.com",
    input: { domain: "other.com", tab: "keywords" },
    id: "b",
    now: 2,
  });
  assert.deepEqual(other.tabs.map((t) => t.id), ["a", "b"]);
  assert.equal(other.activeTabId, "b");

  const same = openOrReuseTabState(other, {
    label: "example.com",
    input: { domain: "example.com", tab: "keywords" },
    id: "c",
    now: 3,
  });
  assert.deepEqual(same.tabs.map((t) => t.id), ["a", "b"]);
  assert.equal(same.activeTabId, "a");
});

test("stored duplicates fold into one tab per label, keeping the active one", () => {
  const stored = {
    tabs: [
      tab("a", "example.com", { domain: "example.com", tab: "keywords" }),
      tab("b", "example.com", { domain: "example.com", tab: "pages" }),
      tab("c", "other.com", { domain: "other.com", tab: "keywords" }),
      tab("d", "example.com", { domain: "example.com", tab: "competitors" }),
    ],
    activeTabId: "b",
  };
  const folded = dedupeTabsByLabel(stored);
  assert.deepEqual(folded.tabs.map((t) => t.id), ["b", "c"]);
  assert.equal(folded.activeTabId, "b");

  const noActive = dedupeTabsByLabel({ ...stored, activeTabId: null });
  assert.deepEqual(noActive.tabs.map((t) => t.id), ["c", "d"], "the newest of each label");

  const clean = { tabs: [stored.tabs[0], stored.tabs[2]], activeTabId: null };
  assert.equal(dedupeTabsByLabel(clean), clean, "nothing to fold returns the same state");
});
