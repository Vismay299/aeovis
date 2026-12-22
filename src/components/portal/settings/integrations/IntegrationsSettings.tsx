"use client";

import Link from "next/link";
import { EmptyState } from "@/components/app/EmptyState";
import { SkeletonCard } from "@/components/app/SkeletonPresets";
import { Button } from "@/components/ui/button";
import { usePortal } from "@/components/portal/PortalShell";
import { Ga4ConnectionCard } from "./Ga4ConnectionCard";
import { GoogleAccountsCard } from "./GoogleAccountsCard";
import { SearchConsoleNote } from "./SearchConsoleNote";

/** Settings → Integrations (F20 §6.6.2). */
export function IntegrationsSettings() {
  const { brandKey, features } = usePortal();
  if (!brandKey) return null;
  // The cards fetch GA4 state on mount, so they wait until the flag is known:
  // with `ga4` off every GA4 request answers 404.
  if (features === null || features === undefined) return <SkeletonCard />;
  if (features.ga4 !== true) {
    return (
      <EmptyState
        variant="card"
        title="Integrations aren't available for this workspace yet"
        description="Connecting Google Analytics isn't turned on for this workspace. Search Console is under My Site."
        action={
          <Button nativeButton={false} render={<Link href="/portal/search-console" />} variant="outline">
            Open Search Console
          </Button>
        }
      />
    );
  }
  return (
    <div className="space-y-8">
      <Ga4ConnectionCard brandKey={brandKey} returnTo="/portal/settings/integrations" />
      <GoogleAccountsCard brandKey={brandKey} />
      <SearchConsoleNote />
    </div>
  );
}
