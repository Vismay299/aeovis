import {
  openTabState,
  tabInputKey,
  type TabsState,
} from "../../../shared/query/searchTabsState.ts";

/**
 * One search tab per label.
 *
 * A tab's input can carry view state the reader never sees in the tab name:
 * the Domain page's inner tab, sort and order. Keyed on the whole input, each
 * change opened another identical "example.com" tab. Two tabs with the same
 * label cannot be told apart, so a new input whose label is already open
 * moves that tab to the new input and makes it active instead.
 */
export function openOrReuseTabState<I>(
  s: TabsState<I>,
  o: { label: string; input: I; id: string; now: number }
): TabsState<I> {
  const inputKey = tabInputKey(o.input);
  if (s.tabs.some((tab) => tabInputKey(tab.input) === inputKey)) {
    return openTabState(s, o);
  }
  const sameLabel = s.tabs.find((tab) => tab.label === o.label);
  if (!sameLabel) return openTabState(s, o);
  return {
    tabs: s.tabs.map((tab) =>
      tab.id === sameLabel.id ? { ...tab, input: o.input } : tab
    ),
    activeTabId: sameLabel.id,
  };
}

/**
 * Folds tabs that share a label (saved before tabs were kept one per label)
 * into one: the active tab if it is among them, otherwise the newest.
 */
export function dedupeTabsByLabel<I>(s: TabsState<I>): TabsState<I> {
  const keep = new Map<string, string>();
  for (const tab of s.tabs) {
    const kept = keep.get(tab.label);
    if (kept === undefined || kept !== s.activeTabId) keep.set(tab.label, tab.id);
  }
  if (keep.size === s.tabs.length) return s;
  const kept = new Set(keep.values());
  return {
    tabs: s.tabs.filter((tab) => kept.has(tab.id)),
    activeTabId: s.activeTabId,
  };
}
