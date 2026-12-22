// Labels for the Local SEO selects. Base UI's Select shows the raw `value` in
// a closed trigger unless the root is given `items` (value → label), so every
// select whose values are codes ("maps", "mobile", "2") passes one of these.

export type SelectOption = { value: string; label: string };

export const DEVICE_OPTIONS: readonly SelectOption[] = [
  { value: "mobile", label: "Mobile" },
  { value: "desktop", label: "Desktop" },
];

export const GRID_SPACING_KM = [0.5, 1, 2, 3, 5, 10] as const;
export const GRID_SPACING_OPTIONS: readonly SelectOption[] = GRID_SPACING_KM.map(
  (km) => ({ value: String(km), label: `${km} km` }),
);

export const GRID_ZOOM_LEVELS = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18] as const;
export const GRID_ZOOM_OPTIONS: readonly SelectOption[] = [
  { value: "auto", label: "Auto" },
  ...GRID_ZOOM_LEVELS.map((zoom) => ({ value: String(zoom), label: String(zoom) })),
];

export const RESULTS_TYPE_OPTIONS: readonly SelectOption[] = [
  { value: "maps", label: "Google Maps" },
  { value: "local_finder", label: "Local Finder" },
];

export const REVIEW_SORT_OPTIONS: readonly SelectOption[] = [
  { value: "newest", label: "Newest" },
  { value: "highest_rating", label: "Highest rating" },
  { value: "lowest_rating", label: "Lowest rating" },
  { value: "relevant", label: "Most relevant" },
];

export const NEARBY_CLAIMED_OPTIONS: readonly SelectOption[] = [
  { value: "any", label: "Any" },
  { value: "claimed", label: "Claimed" },
  { value: "unclaimed", label: "Unclaimed" },
];

export const NEARBY_SORT_OPTIONS: readonly SelectOption[] = [
  { value: "relevance", label: "Relevance" },
  { value: "rating", label: "Rating" },
  { value: "reviews", label: "Reviews" },
];

/** "12/3/2026 · 40 reviews" for an earlier collection, never its id. */
export function collectionLabel(
  item: { createdAt: string; itemCount?: number | null },
  noun: string,
): string {
  const count = item.itemCount ?? 0;
  return `${new Date(item.createdAt).toLocaleDateString()} · ${count} ${noun}`;
}

export function collectionOptions(
  history: ReadonlyArray<{ id: string; createdAt: string; itemCount?: number | null }>,
  noun: string,
): SelectOption[] {
  return history.map((item) => ({ value: item.id, label: collectionLabel(item, noun) }));
}
