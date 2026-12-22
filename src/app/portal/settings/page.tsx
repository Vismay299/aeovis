"use client";

import { CardShell } from "@/components/app/CardShell";
import { PermissionHint } from "@/components/app/PermissionHint";
import { SafeExternalLink } from "@/components/app/SafeExternalLink";
import { usePortal } from "@/components/portal/PortalShell";

/** The host of the workspace's website, without the scheme or a trailing slash. */
function hostOf(website: string | undefined | null): string {
  if (!website) return "";
  return website.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export default function SettingsPage() {
  const { brand, isOwner } = usePortal();
  const website = brand?.website ?? "";

  return (
    <div className="space-y-6">
      <CardShell title="Workspace">
        <dl className="space-y-3 text-sm">
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">Name</dt>
            <dd className="font-medium">{brand?.display_name ?? "—"}</dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">Website</dt>
            <dd>
              <SafeExternalLink
                url={website}
                label={hostOf(website) || "—"}
                className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 hover:underline"
              />
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4">
            <dt className="text-muted-foreground">Your role</dt>
            <dd className="font-medium">{isOwner ? "Owner" : "Member"}</dd>
          </div>
        </dl>
        {/* Only a member needs pointing at an owner; an owner is the person to ask. */}
        {isOwner ? null : (
          <PermissionHint
            action="change the workspace name or website"
            className="mt-4"
          />
        )}
      </CardShell>
    </div>
  );
}
