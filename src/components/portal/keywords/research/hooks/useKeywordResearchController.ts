// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   openseo:src/client/features/keywords/state/useKeywordResearchController.ts
//   openseo:src/client/features/keywords/state/keywordControllerActions.ts
//   openseo:src/client/features/keywords/state/keywordControllerInternals.ts
//   openseo:src/client/features/keywords/hooks/useKeywordControlsForm.ts
//   openseo:src/client/features/keywords/state/useKeywordOverviewState.ts
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { z } from "zod";
import { DEFAULT_LOCATION_CODE, LOCATION_OPTIONS, workspaceMarket } from "@/shared/keyword-locations";
import { usePortal } from "@/components/portal/PortalShell";
import { useUrlSearchState } from "@/components/app/hooks/useUrlSearchState";
import { useLocalPref } from "@/components/app/hooks/useLocalPref";
import { useKeywordResearchData, type KeywordRow } from "./useKeywordResearchData";
import { useKeywordSerpAnalysis, type KeywordSerpResponse } from "./useKeywordSerpAnalysis";
import { useKeywordHistory } from "./useKeywordHistory";
import { useKeywordSearchTabs } from "./useKeywordSearchTabs";
import { usePriceQuote } from "@/components/app/cost/usePriceQuote";
import { quoteCreditsOf } from "@/components/app/cost/CostReviewDialog";
import { isApiError } from "@/shared/query/fetchJson";
import { MAX_KEYWORDS_PER_SUBMIT } from "@/shared/keywords";

const searchSchema = z.object({
  q: z.string(),
  loc: z.number().int().positive(),
  locName: z.string(),
  kLimit: z.union([z.literal(150), z.literal(300), z.literal(500)]),
  mode: z.enum(["auto", "related", "suggestions", "ideas"]),
  cs: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()),
  grp: z.preprocess((value) => value === "true" ? true : value === "false" ? false : value, z.boolean()),
  sort: z.enum(["searchVolume", "keywordDifficulty", "cpc", "competition", "keyword"]),
  order: z.enum(["asc", "desc"]),
});

const defaults = {
  q: "", loc: DEFAULT_LOCATION_CODE, locName: "", kLimit: 150 as const,
  mode: "auto" as const, cs: false, grp: false, sort: "searchVolume" as const, order: "desc" as const,
};

// Sorting is local. All other URL inputs identify the search the user priced.
function searchKey(brandKey: string, { q, loc, locName, kLimit, mode, cs, grp }: z.infer<typeof searchSchema>) {
  return JSON.stringify([brandKey, q, loc, locName, kLimit, mode, cs, grp]);
}

export function useKeywordResearchController() {
  const { brandKey, brand, features } = usePortal();
  const market = workspaceMarket({ website_host: brand?.website });
  const [locationPref, setLocationPref] = useLocalPref("keyword-location", z.number().int().positive(), market.locationCode, { brandKey });
  const [params, setParams] = useUrlSearchState(searchSchema, { ...defaults, loc: locationPref });
  const [draft, setDraft] = useState(params.q);
  // F13 P8: the city picker edits a draft; a search commits it to `locName`.
  const [areaDraft, setAreaDraft] = useState<string | undefined>(params.locName || undefined);
  const key = searchKey(brandKey, params);
  const [researchApproval, setResearchApproval] = useState<{ key: string; maxUsd: number }>();
  const [serpApproval, setSerpApproval] = useState<{ key: string; keyword: string; depth: 20 | 100; maxUsd: number }>();
  // Compare during render, before either query can dispatch on a market switch.
  const researchApprovedMaxUsd = researchApproval?.key === key ? researchApproval.maxUsd : undefined;
  const researchLiveMode = researchApprovedMaxUsd !== undefined;
  const [serpDepth, setSerpDepth] = useState<20 | 100>(20);
  const [serpTop20Result, setSerpTop20Result] = useState<KeywordSerpResponse | undefined>();
  const [selectedKeyword, setSelectedKeyword] = useState(params.q);
  const [selectedKeywords, setSelectedKeywords] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState("keywords");
  const [pageSize, setPageSize] = useState<50 | 100 | 300 | 500>(50);
  const [page, setPage] = useState(1);
  const [priceChanged, setPriceChanged] = useState<{ approvedMaxUsd: number; quote: NonNullable<ReturnType<typeof usePriceQuote>["data"]> } | null>(null);
  const lastHistoryKey = useRef("");
  const history = useKeywordHistory(brandKey);
  const tabs = useKeywordSearchTabs(brandKey);

  useEffect(() => { setDraft(params.q); setSelectedKeyword(params.q); }, [params.q]);
  useEffect(() => { setAreaDraft(params.locName || undefined); }, [params.locName]);
  useEffect(() => {
    // Returning through history must not restore a previous spending approval.
    setResearchApproval((current) => current?.key === key ? current : undefined);
    setSerpApproval((current) => current?.key === key ? current : undefined);
    setPriceChanged(null);
    setSerpDepth(20);
    setSerpTop20Result(undefined);
  }, [key]);

  const location = LOCATION_OPTIONS.find((item) => item.code === params.loc) ?? LOCATION_OPTIONS[0];
  // Priced only once there is a keyword: a placeholder quote showed the
  // "searching again within 24 hours is free" note on an empty page.
  const quoteKeyword = params.q || draft.split("\n")[0]?.trim() || "";
  const researchQuote = usePriceQuote({
    brandKey,
    action: "keywords.research.run",
    input: {
      keyword: quoteKeyword || "keyword",
      locationCode: params.loc,
      languageCode: location?.languageCode ?? "en",
      resultLimit: params.kLimit,
      mode: params.mode,
      clickstream: params.cs,
      groupKeywords: params.grp,
      ...(areaDraft ? { locationName: areaDraft } : {}),
    },
  }, { enabled: Boolean(brandKey && quoteKeyword) });
  // The disabled quote keeps the last keyword's data as a placeholder; its
  // notes belong to that keyword, not to an empty search box.
  const researchWarnings = quoteKeyword ? researchQuote.data?.warnings ?? [] : [];
  const localVolumeUsd = areaDraft && !researchQuote.isPlaceholderData
    ? researchQuote.data?.lines.find((line) => line.label.startsWith("Local volume"))?.totalUsd
    : undefined;
  const priceInCredits = Boolean(quoteCreditsOf(researchQuote.data));

  const queryInput = useMemo(() => params.q ? ({
    brand_key: brandKey,
    keyword: params.q,
    locationCode: params.loc,
    languageCode: location?.languageCode ?? "en",
    resultLimit: params.kLimit,
    mode: params.mode,
    clickstream: params.cs,
    groupKeywords: params.grp,
    ...(params.locName ? { locationName: params.locName } : {}),
    cacheOnly: !researchLiveMode,
    ...(researchLiveMode && researchApprovedMaxUsd !== undefined ? { maxUsd: researchApprovedMaxUsd } : {}),
  }) : null, [brandKey, location?.languageCode, params, researchApprovedMaxUsd, researchLiveMode]);
  const research = useKeywordResearchData(queryInput);
  const rows: KeywordRow[] = research.data?.rows ?? [];

  useEffect(() => {
    if (!params.q || !research.data || research.data.notCached || research.isError) return;
    const key = `${brandKey}:${params.q}:${params.loc}:${params.locName}`;
    if (lastHistoryKey.current === key) return;
    lastHistoryKey.current = key;
    const entry = { keyword: params.q, locationCode: params.loc, locationName: params.locName || null };
    history.addSearch(entry);
    tabs.openTab({ label: params.locName ? `${params.q} · ${params.locName}` : params.q, input: entry });
  }, [brandKey, history.addSearch, params.loc, params.locName, params.q, research.data, research.isError, tabs.openTab]);

  const serpQuote = usePriceQuote({
    brandKey,
    action: "keywords.serp.run",
    input: { keyword: selectedKeyword || params.q || "keyword", locationCode: params.loc, languageCode: location?.languageCode ?? "en", depth: 20 },
  }, { enabled: Boolean(brandKey && (selectedKeyword || params.q)) });
  // A displayed estimate is never an approval to buy results for another keyword.
  const serpMaxUsd = serpQuote.isPlaceholderData ? undefined : serpQuote.data?.totalUsd;
  // The same quote in credits, for a billing-managed workspace's price note.
  const serpCredits = serpQuote.isPlaceholderData ? null : quoteCreditsOf(serpQuote.data)?.required ?? null;
  const serpLiveMode = serpApproval?.key === key && serpApproval.keyword === selectedKeyword && serpApproval.depth === serpDepth;
  const serpInput = selectedKeyword && rows.length && !research.data?.notCached ? {
    brand_key: brandKey,
    keyword: selectedKeyword,
    locationCode: params.loc,
    languageCode: location?.languageCode ?? "en",
    depth: serpDepth,
    cacheOnly: !serpLiveMode,
    ...(serpLiveMode ? { maxUsd: serpApproval.maxUsd } : {}),
  } : null;
  const serp = useKeywordSerpAnalysis(serpInput);

  useEffect(() => {
    setSerpDepth(20);
    setSerpTop20Result(undefined);
  }, [selectedKeyword]);
  useEffect(() => {
    if (serpDepth === 20 && serp.data?.items?.length) setSerpTop20Result(serp.data);
  }, [serp.data, serpDepth]);

  const runSearch = (maxUsd: number, seedSerpUsd?: number) => {
    const keywords = draft.split("\n").map((line) => line.trim()).filter(Boolean).slice(0, MAX_KEYWORDS_PER_SUBMIT);
    const keyword = keywords[0];
    if (!keyword) return;
    for (const tabKeyword of keywords) {
      const input = { keyword: tabKeyword, locationCode: params.loc, locationName: areaDraft ?? null };
      tabs.openTab({ label: areaDraft ? `${tabKeyword} · ${areaDraft}` : tabKeyword, input });
    }
    const next = { ...params, q: keyword, locName: areaDraft ?? "" };
    const nextKey = searchKey(brandKey, next);
    setResearchApproval({ key: nextKey, maxUsd });
    setSerpDepth(20);
    // Only the quote the user accepted can authorize the bundled seed SERP.
    setSerpApproval(seedSerpUsd === undefined ? undefined : { key: nextKey, keyword, depth: 20, maxUsd: seedSerpUsd });
    setSelectedKeyword(keyword);
    setPage(1);
    setSelectedKeywords([]);
    setParams(next, { replace: false });
  };

  const runSerp = (maxUsd: number) => {
    setSerpDepth(20);
    setSerpApproval({ key, keyword: selectedKeyword, depth: 20, maxUsd });
  };

  const runSerpDeep = (maxUsd: number) => {
    setSerpDepth(100);
    setSerpApproval({ key, keyword: selectedKeyword, depth: 100, maxUsd });
  };

  const showSerpTop20 = () => setSerpDepth(20);
  const selectKeyword = (keyword: string) => {
    if (keyword !== selectedKeyword) setSerpApproval(undefined);
    setSelectedKeyword(keyword);
  };

  const retryResearch = () => { void research.refetch(); };
  const handleResearchError = (error: unknown) => {
    if (isApiError(error) && error.code === "price_changed" && researchQuote.data) {
      setPriceChanged({ approvedMaxUsd: researchApprovedMaxUsd ?? 0, quote: researchQuote.data });
    }
  };
  useEffect(() => { if (research.error) handleResearchError(research.error); }, [research.error]);

  const toggleSelected = (keyword: string) => setSelectedKeywords((current) =>
    current.includes(keyword) ? current.filter((item) => item !== keyword) : [...current, keyword],
  );
  const clearSelectedKeywords = () => setSelectedKeywords([]);
  const featureEnabled = features?.keyword_research === true;

  return {
    brandKey, brand, featureEnabled, params, setParams, draft, setDraft, areaDraft, setAreaDraft, localVolumeUsd, priceInCredits,
    setLocationPref, location, research, researchQuote, researchWarnings, rows, selectedKeyword,
    setSelectedKeyword: selectKeyword, selectedKeywords, toggleSelected, clearSelectedKeywords, filtersOpen, setFiltersOpen,
    mobileTab, setMobileTab, pageSize, setPageSize, page, setPage,
    liveMode: researchLiveMode, runSearch, runSerp, runSerpDeep, showSerpTop20,
    serp, serpPending: serp.isFetching, serpMaxUsd, serpCredits, serpDepth, serpTop20Result, retryResearch,
    priceChanged, setPriceChanged, history, tabs,
  };
}
