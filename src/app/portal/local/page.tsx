"use client";

import { usePortal } from "@/components/portal/PortalShell";
import { EmptyState } from "@/components/app/EmptyState";
import { LocalSeoPage } from "@/components/portal/local/LocalSeoPage";
import { ResearchFeatureGate } from "@/components/portal/keywords/ResearchFeatureGate";

const localSeoOn = (features: Record<string, boolean>) => features.local_seo === true;

export default function LocalPageRoute() {
  const { brandKey, brand } = usePortal();

  // The gate waits for the flags: rendering before they land fired business
  // API calls (404 feature_unavailable) and showed the page to workspaces
  // without it.
  return (
    <ResearchFeatureGate isEnabled={localSeoOn} unavailableDescription="Ask Perceev support to turn on Local SEO.">
      {brandKey ? (
        <LocalSeoPage brandKey={brandKey} workspaceDisplayName={brand?.display_name} />
      ) : (
        <EmptyState title="Workspace required" description="Select a workspace to view Local SEO." />
      )}
    </ResearchFeatureGate>
  );
}
