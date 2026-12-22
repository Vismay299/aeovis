"use client";

// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/search-tabs/useSearchTabs.ts
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import { useSearchTabs } from "@/components/app/search-tabs/useSearchTabs";
import { LOCATIONS } from "@/shared/keyword-locations";
import type { DomainSortMode, DomainTab, SortOrder } from "@/shared/domain";
import type { ResearchScope } from "@/shared/researchScope";

/**
 * One search tab per lookup: domain, scope and market. The inner tab (Top
 * Keywords / Top Pages / Competitors), sort and order are views of that
 * lookup, so they are not part of a tab's identity; keeping them in made every
 * inner-tab change or reload of a `tab=` URL open another identical tab.
 */
export type DomainTabInput = {
  domain: string;
  scope?: ResearchScope;
  loc?: number;
  /** Older stored tabs carry these; they are ignored. */
  sort?: DomainSortMode;
  order?: SortOrder;
  tab?: DomainTab;
};

/** A tab's identity: the lookup, without the view fields. */
export function domainTabIdentity(input: {
  domain: string;
  scope?: ResearchScope;
  loc?: number;
}): DomainTabInput {
  return {
    domain: input.domain.trim(),
    ...(input.scope ? { scope: input.scope } : {}),
    ...(typeof input.loc === "number" ? { loc: input.loc } : {}),
  };
}

export function parseDomainTabInput(raw: unknown): DomainTabInput | null {
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.domain !== "string" || candidate.domain.trim() === "") {
    return null;
  }
  // Stored tabs from before the view fields were dropped collapse onto the
  // same identity as new ones.
  return domainTabIdentity({
    domain: candidate.domain,
    scope: candidate.scope as ResearchScope | undefined,
    loc: typeof candidate.loc === "number" ? candidate.loc : undefined,
  });
}

export function formatDomainTabLabel(
  input: DomainTabInput,
  defaultLocationCode = 2840,
): string {
  if (input.loc && input.loc !== defaultLocationCode) {
    const suffix = LOCATIONS[input.loc] ?? String(input.loc);
    return `${input.domain} (${suffix})`;
  }
  return input.domain;
}

export function useDomainSearchTabs(brandKey: string) {
  return useSearchTabs<DomainTabInput>("domain", brandKey, parseDomainTabInput);
}
