"use client";

import { Suspense } from "react";
import { usePortal } from "@/components/portal/PortalShell";
import { SavedKeywordsPage } from "@/components/portal/keywords/saved/SavedKeywordsPage";
import { ResearchFeatureGate } from "@/components/portal/keywords/ResearchFeatureGate";
import { SkeletonTableRows } from "@/components/app/SkeletonPresets";
import { Card } from "@/components/ui/card";

const keywordResearchOn = (features: Record<string, boolean>) => features.keyword_research === true;

export default function SavedKeywordsRoute() {
  const { brandKey } = usePortal();

  return (
    <ResearchFeatureGate
      isEnabled={keywordResearchOn}
      unavailableDescription="Ask Perceev support to turn on keyword research."
    >
      <Suspense
        fallback={
          <Card className="p-4">
            <SkeletonTableRows rows={8} columns={8} />
          </Card>
        }
      >
        {/* The page stays mounted across a workspace switch (the saved-keywords
            nav item is the deepest match, so the switcher does not navigate).
            Keying by brandKey remounts it, clearing the selection, both modal
            targets, the tag manager's pending set and the refresh job/dialog. */}
        <SavedKeywordsPage key={brandKey} />
      </Suspense>
    </ResearchFeatureGate>
  );
}
