// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/audit/results/ResultsView.tsx, src/client/features/audit/RenderingWarnings.tsx, src/client/features/audit/shared.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

// F18 phase 4 — the result banners: bot protection, robots, rate limits,
// abandoned pages, truncated discovery, app shells, unread pages and an
// incomplete link graph.

import { ShieldAlert } from "lucide-react";
import Link from "next/link";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { AuditSummary } from "./hooks/useAuditSummary";
import { AUDIT_ISSUE_TYPES } from "@/shared/audit-issues";
import { pageCount } from "./coverage";
import { ShopifyCrawlWarning } from "./crawlerAccess/ShopifyCrawlWarning";

export function AuditBanners({
  summary,
  brandKey,
  host,
  isOwner,
  crawlerAccessEnabled,
}: {
  summary: AuditSummary;
  brandKey: string;
  host: string;
  isOwner: boolean;
  crawlerAccessEnabled: boolean;
}) {
  const { audit, stats, issueGroups, flags } = summary;
  const rendered = Boolean(stats.pagesRendered);
  const hasRobotsBlock = issueGroups.some(
    (group) => group.issueType === "crawl-blocked-by-robots",
  );
  // F18 phase 9 — a Shopify audit limited by the store gets one Shopify-specific
  // notice in place of the four generic bot/rate-limit banners below.
  const shopifyWarning =
    crawlerAccessEnabled &&
    audit.sitePlatform === "shopify" &&
    (flags.siteBlocked ||
      stats.pagesBlocked > 0 ||
      flags.crawlStopped ||
      stats.pagesRateLimited > 0);

  const banners: Array<{
    key: string;
    variant: "destructive" | "warning";
    title: string;
    body: React.ReactNode;
  }> = [];

  if (!shopifyWarning && stats.pagesBlocked > 0) {
    banners.push({
      key: "access-blocked",
      variant: flags.siteBlocked ? "destructive" : "warning",
      title: `The site denied access to ${pageCount(stats.pagesBlocked)}.`,
      body: AUDIT_ISSUE_TYPES["blocked-page"].howToFix,
    });
  }

  if (hasRobotsBlock) {
    banners.push({
      key: "robots-blocked",
      variant: "destructive",
      title:
        "robots.txt blocks crawlers from your homepage, so we couldn't audit it.",
      body:
        "Remove or narrow the rule in the `User-agent: *` group that disallows `/`, then run the audit again.",
    });
  }

  if (!shopifyWarning && flags.crawlStopped) {
    banners.push({
      key: "crawl-stopped",
      variant: "warning",
      title: "The crawl stopped early because of the site's rate limit.",
      body:
        "The requested cooldown was longer than the audit allows, so some URLs were left unvisited. Run the audit again after the limit resets.",
    });
  }

  if (!shopifyWarning && stats.pagesRateLimited > 0 && !flags.crawlStopped) {
    banners.push({
      key: "rate-limited",
      variant: "warning",
      title: `The site rate limited requests for ${pageCount(stats.pagesRateLimited)}.`,
      body: AUDIT_ISSUE_TYPES["rate-limited-page"].howToFix,
    });
  }

  if (stats.pagesAbandoned > 0) {
    banners.push({
      key: "abandoned",
      variant: "warning",
      title: `We skipped ${pageCount(stats.pagesAbandoned)} because a crawl step failed.`,
      body:
        "We never repeat a paid page load, so these pages were skipped. Run a new audit to include them.",
    });
  }

  if (flags.discoveryTruncated) {
    banners.push({
      key: "discovery-truncated",
      variant: "warning",
      title: "We stopped reading sitemaps after 150 seconds.",
      body:
        "Some pages listed only in your sitemaps may be missing from this audit.",
    });
  }

  if (flags.hasShells) {
    banners.push({
      key: "app-shells",
      variant: "warning",
      title: "Some pages may need JavaScript to show their content.",
      body: rendered
        ? "We found limited content even with JavaScript rendering enabled."
        : "Check whether the initial HTML includes your main content and links.",
    });
  }

  if (stats.pagesUnread > 0) {
    banners.push({
      key: "unread",
      variant: stats.pagesUnread === audit.pagesCrawled ? "destructive" : "warning",
      title: `We couldn't read ${pageCount(stats.pagesUnread)}.`,
      body: (
        <span>
          Check that the URL opens in a browser and try again. If this keeps happening, contact Perceev support.{" "}
          <Link className="underline" href={`/portal/audit/${audit.id}?view=pages&fetchClass=error`}>
            View failed requests
          </Link>
        </span>
      ),
    });
  }

  if (!flags.linkGraphComplete) {
    banners.push({
      key: "link-graph",
      variant: "warning",
      title: "This site has more internal links than we store.",
      body: "Orphan pages weren't checked in this audit.",
    });
  }

  if (!shopifyWarning && banners.length === 0) return null;

  return (
    <div className="space-y-2">
      {shopifyWarning ? (
        <ShopifyCrawlWarning
          brandKey={brandKey}
          host={host}
          isOwner={isOwner}
          enabled={crawlerAccessEnabled}
        />
      ) : null}
      {banners.map((banner) => (
        <Alert key={banner.key} variant={banner.variant}>
          <ShieldAlert aria-hidden />
          <AlertTitle>{banner.title}</AlertTitle>
          <AlertDescription>{banner.body}</AlertDescription>
        </Alert>
      ))}
    </div>
  );
}
