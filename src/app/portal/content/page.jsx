"use client";

import { Suspense } from "react";
import { PenLine } from "lucide-react";
import ContentStudio from "@/components/portal/content/ContentStudio";
import { usePortal } from "@/components/portal/PortalShell";
import { Button, EmptyState, PageHeader, SkeletonRows } from "@/components/portal/ui";

function ContentStudioComingSoon() {
  return (
    <>
      <PageHeader
        title="Content Studio"
        description="Turn the questions AI engines answer without you into articles they can cite."
      />
      <EmptyState
        icon={PenLine}
        title="Coming soon"
        action={<Button href="/portal/scans" variant="secondary">View your scans</Button>}
      >
        We&apos;re still building Content Studio. Your scans already show which questions you&apos;re missing from.
      </EmptyState>
    </>
  );
}

export default function ContentStudioPage() {
  const { features } = usePortal();
  // Wait for the flags, so neither view flashes before the other.
  if (!features) return <SkeletonRows rows={3} />;
  if (features.content_studio === false) return <ContentStudioComingSoon />;
  return (
    <Suspense fallback={null}>
      <ContentStudio />
    </Suspense>
  );
}
