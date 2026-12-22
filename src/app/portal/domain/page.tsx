"use client";

import { usePortal } from "@/components/portal/PortalShell";
import { DomainOverviewPage } from "@/components/portal/domain/DomainOverviewPage";
import { ResearchFeatureGate } from "@/components/portal/keywords/ResearchFeatureGate";

const domainResearchOn = (features: Record<string, boolean>) => features.domain_research !== false;

export default function DomainRoutePage() {
  const { brandKey, brand, features } = usePortal();

  const marketBrand = brand
    ? {
        website_host: brand.website
          ? brand.website.replace(/^https?:\/\//, "").split("/")[0]
          : null,
      }
    : null;

  return (
    <ResearchFeatureGate
      isEnabled={domainResearchOn}
      unavailableDescription="Ask Perceev support to turn on domain research."
    >
      <DomainOverviewPage
        brandKey={brandKey || ""}
        brand={marketBrand}
        hasProjectMemory={features?.project_memory !== false}
        canSaveKeywords={features?.keyword_research !== false}
      />
    </ResearchFeatureGate>
  );
}
