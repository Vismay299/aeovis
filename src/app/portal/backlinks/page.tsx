"use client";

import { usePortal } from "@/components/portal/PortalShell";
import { BacklinksPage } from "@/components/portal/backlinks/BacklinksPage";
import { ResearchFeatureGate } from "@/components/portal/keywords/ResearchFeatureGate";

const backlinksOn = (features: Record<string, boolean>) => features.backlinks === true;

export default function BacklinksRoutePage() {
  const { brandKey } = usePortal();
  return (
    <ResearchFeatureGate isEnabled={backlinksOn} unavailableDescription="Ask Perceev support to turn on backlinks.">
      <BacklinksPage brandKey={brandKey || ""} />
    </ResearchFeatureGate>
  );
}
