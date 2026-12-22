"use client";

import { Play, PenLine } from "lucide-react";
import { usePortal } from "@/components/portal/PortalShell";
import { ScanProgressCard } from "@/components/portal/ScanProgressCard";
import { Button } from "@/components/portal/ui";
import OverviewHero from "@/components/portal/overview/OverviewHero";
import { QueryError } from "@/components/app/QueryState";
import { useWorkspace } from "@/components/app/workspace/WorkspaceContext";
import { SetupChecklist } from "@/components/portal/overview/SetupChecklist";
import KpiRow from "@/components/portal/overview/KpiRow";
import VisibilityTrend from "@/components/portal/overview/VisibilityTrend";
import EngineCards from "@/components/portal/overview/EngineCards";
import RecentScans from "@/components/portal/overview/RecentScans";
import ContentStudioCard from "@/components/portal/overview/ContentStudioCard";
import { websiteHost } from "@/components/portal/overview/overviewModel";
import { NextRunBadge } from "@/components/portal/schedule/NextRunBadge";

export default function OverviewPage() {
  const {
    brand,
    overview,
    overviewError,
    overviewQueryError,
    refreshOverview,
    gsc,
    scan,
  } = usePortal();
  const workspace = useWorkspace();
  const onboardingWizard = workspace?.features?.onboarding_wizard === true;
  const contentStudioOff = workspace?.features?.content_studio === false;

  const name = brand?.display_name || overview?.brand?.display_name || "Your brand";
  const host = websiteHost(brand?.website || overview?.brand?.website);

  return (
    <div className="space-y-6">
      <OverviewHero
        eyebrow={host || undefined}
        name={name}
        ready={Boolean(brand || overview)}
        description="How AI answer engines talk about your brand."
        latest={overview?.latest_scan || null}
        loading={!overview && !overviewError}
        busy={scan.active}
        actions={
          <>
            <Button icon={Play} onClick={scan.start} loading={scan.starting} disabled={scan.active}>
              Run scan
            </Button>
            {contentStudioOff ? null : (
              <Button variant="secondary" icon={PenLine} href="/portal/content?new=1">
                New draft
              </Button>
            )}
            <NextRunBadge />
          </>
        }
      />

      <div className="space-y-6">
        {overviewError ? (
          <QueryError
            error={overviewQueryError}
            fallback={overviewError}
            title="Overview could not load"
            onRetry={refreshOverview}
            variant="card"
          />
        ) : null}

        <ScanProgressCard showIdle={!overview?.scans?.length} />

        {onboardingWizard ? <SetupChecklist /> : null}

        <KpiRow overview={overview} gsc={gsc} />

        {/* Focus reveal is opt-in per list. These cards sit below the first
            screen, so each one sharpens as it scrolls in; the KPI row above
            never carries the attribute and never starts blurred. */}
        <div className="space-y-6" data-reveal="focus">
          <EngineCards overview={overview} />

          <VisibilityTrend overview={overview} />

          <div className="grid gap-5 lg:grid-cols-2 items-start">
            <RecentScans overview={overview} scan={scan} />
            <ContentStudioCard overview={overview} comingSoon={contentStudioOff} />
          </div>
        </div>
      </div>
    </div>
  );
}
