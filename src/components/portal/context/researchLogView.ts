// How a research-log entry reads to the customer: summaries without internal
// lookup ids, and a cost in credits for billing-managed workspaces.

const PROFILE_MISS = /^No Google Business Profile matched (.+?)\.?$/;
// Google Maps CIDs (long digit runs), place ids ("ChIJ…") and feature ids
// ("0x…:0x…") are lookup keys, not words a customer recognises.
const LOOKUP_ID = /^(?:\d{6,}|ChIJ[\w-]{10,}|0x[0-9a-f]+:0x[0-9a-f]+)$/i;
const INLINE_LOOKUP_ID = /\b(?:\d{12,}|ChIJ[\w-]{10,}|0x[0-9a-f]+:0x[0-9a-f]+)\b/gi;

export function isLookupId(value: string): boolean {
  return LOOKUP_ID.test(value.trim());
}

/** The summary in customer words, with internal lookup ids removed. */
export function friendlyResearchSummary(summary: string): string {
  const text = summary.trim();
  const miss = PROFILE_MISS.exec(text);
  if (miss) {
    const target = miss[1].trim();
    if (!target || target === "the lookup" || isLookupId(target)) {
      return "Business profile lookup found no matching Google Business Profile.";
    }
    return `No Google Business Profile matched “${target.replace(/^[“"]|[”"]$/g, "")}”.`;
  }
  return text.replace(INLINE_LOOKUP_ID, "this business");
}

/** A short form of the summary for button names. */
export function truncateSummary(summary: string, max = 60): string {
  const text = summary.replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The delete-button name for each entry, in order. Several entries can share a
 * date and summary (the same lookup bought twice on one day), so repeats get
 * "(2 of 2)" and every button name is unique (qa18-5).
 */
export function researchLogDeleteLabels(
  entries: readonly { entryDate: string; summary: string }[],
): string[] {
  const base = entries.map(
    (entry) =>
      `Delete log entry from ${entry.entryDate}: ${truncateSummary(friendlyResearchSummary(entry.summary))}`,
  );
  const totals = new Map<string, number>();
  for (const label of base) totals.set(label, (totals.get(label) ?? 0) + 1);
  const seen = new Map<string, number>();
  return base.map((label) => {
    const total = totals.get(label) ?? 1;
    if (total === 1) return label;
    const index = (seen.get(label) ?? 0) + 1;
    seen.set(label, index);
    return `${label} (${index} of ${total})`;
  });
}

// Research-log kinds are spend features. Only kinds that map to exactly one
// rate-card action whose credits depend on the USD total alone are listed:
// for the rest (one feature behind several actions, or rates that need units
// the log does not keep) no honest credit figure exists, so none is shown.
const KIND_TO_ACTION: Readonly<Record<string, string>> = {
  "keywords.research": "keywords.research.run",
  "keywords.metrics_refresh": "keywords.metrics_refresh.run",
  "keywords.clustering": "keywords.clustering.run",
  "domain.competitors": "domain.competitors.run",
  "local.reviews": "local.reviews.collect",
  "local.serp": "local.serp.search",
  "local.grid": "local.grid.run",
  "questions.setup": "questions.setup.run",
  "questions.generate": "questions.generate.run",
  "questions.research": "questions.research.run",
  "rank_tracking.suggestions": "rank_tracking.suggestions.run",
  "rank_tracking.metrics": "rank_tracking.metrics.run",
  "content.draft": "content.draft.run",
};

/** The rate-card action a research-log kind was bought through, if exactly one. */
export function researchLogAction(kind: string): string | null {
  return Object.hasOwn(KIND_TO_ACTION, kind) ? KIND_TO_ACTION[kind] : null;
}
