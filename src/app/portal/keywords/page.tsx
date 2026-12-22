"use client";

import { Suspense } from "react";
import { KeywordResearchPage } from "@/components/portal/keywords/research/KeywordResearchPage";
import { KeywordResearchLoadingState } from "@/components/portal/keywords/research/KeywordResearchLoadingState";
import { ResearchFeatureGate } from "@/components/portal/keywords/ResearchFeatureGate";

const keywordResearchOn = (features: Record<string, boolean>) => features.keyword_research === true;

export default function KeywordsPage() {
  return (
    <ResearchFeatureGate isEnabled={keywordResearchOn} unavailableDescription="Ask Perceev support to turn on keyword research.">
      <Suspense fallback={<KeywordResearchLoadingState />}>
        <KeywordResearchPage />
      </Suspense>
    </ResearchFeatureGate>
  );
}
