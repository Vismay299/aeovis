"use client";

// The research pages (Keywords, Saved Keywords, Domain, Backlinks, Local) are
// each behind a workspace feature flag. The flags arrive with
// /api/customer/features after the shell renders, so until then `features` is
// null. Reading null as "off" flashed "This page is not available for your
// workspace yet" on every cold load. This gate shows the page skeleton until
// the flags are known, a retryable error if they could not be read, and the
// unavailable state only when the flag really is off.

import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { EmptyState } from "@/components/app/EmptyState";
import { ErrorState } from "@/components/app/ErrorState";
import { SkeletonPageContent } from "@/components/app/SkeletonPresets";
import { useWorkspace } from "@/components/app/workspace/WorkspaceContext";
import { featuresQueryOptions } from "@/shared/query/portalQueries";

export type FeatureGateState = "loading" | "error" | "unavailable" | "ready";

/** What the gate shows for a flag map that may not have loaded yet. */
export function featureGateState(
  features: Record<string, boolean> | null | undefined,
  isEnabled: (features: Record<string, boolean>) => boolean,
  loadFailed: boolean,
): FeatureGateState {
  if (!features) return loadFailed ? "error" : "loading";
  return isEnabled(features) ? "ready" : "unavailable";
}

export function ResearchFeatureGate({
  isEnabled,
  unavailableDescription,
  children,
}: {
  /** Whether the loaded flags turn the page on. */
  isEnabled: (features: Record<string, boolean>) => boolean;
  /** The second line of the unavailable state, e.g. "Ask Perceev support…". */
  unavailableDescription: string;
  children: ReactNode;
}) {
  const workspace = useWorkspace();
  const brandKey = workspace?.brandKey ?? "";
  const features = workspace?.features ?? null;
  // The shell owns this query; observing the same key (without fetching)
  // tells the gate whether it failed and lets the reader retry it.
  const featuresQuery = useQuery({
    ...featuresQueryOptions(brandKey),
    enabled: false,
  });
  const state = featureGateState(features, isEnabled, featuresQuery.isError);

  if (state === "loading") return <SkeletonPageContent />;
  if (state === "error") {
    return (
      <ErrorState
        variant="page"
        title="We could not load this page"
        message="Your workspace settings did not load. Try again."
        onRetry={() => void featuresQuery.refetch()}
        isRetrying={featuresQuery.isFetching}
      />
    );
  }
  if (state === "unavailable") {
    return (
      <EmptyState
        title="This page is not available for your workspace yet."
        description={unavailableDescription}
      />
    );
  }
  return <>{children}</>;
}
