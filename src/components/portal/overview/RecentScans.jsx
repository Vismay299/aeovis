"use client";

import Link from "next/link";
import { Play, Radar } from "lucide-react";
import { PrefetchLink } from "@/components/app/PrefetchLink";
import { scanReportQueryOptions } from "@/shared/query/portalQueries";
import { Badge, Button, Card, EmptyState, SkeletonRows, formatDate, formatPct } from "../ui";
import { countText, scanTimestamp, toNumber, visibilityTone } from "./overviewModel";

export default function RecentScans({ overview, scan }) {
  const scans = overview ? (overview.scans || []).slice(0, 5) : null;

  let body;
  if (!scans) {
    body = <SkeletonRows rows={3} />;
  } else if (!scans.length) {
    body = (
      <EmptyState
        icon={Radar}
        title="No scans yet"
        action={<Button icon={Play} loading={scan.starting} disabled={scan.active} onClick={scan.start}>Run scan</Button>}
      >
        Run your first scan to see how answer engines describe your brand.
      </EmptyState>
    );
  } else {
    body = (
      <div className="stagger-children divide-y divide-border">
        {scans.map((item) => {
          const tracked = toNumber(item.prompts_tracked);
          const mentioned = toNumber(item.prompts_mentioned);
          const meta = tracked === null && mentioned === null
            ? "Results pending"
            : `${countText(tracked)} questions · ${countText(mentioned)} mentioned`;
          const measured = toNumber(item.visibility_pct) !== null;
          const finished = Boolean(item.scanned_at) || item.collection_partial === true;
          return (
            <PrefetchLink
              key={item.id}
              href={`/portal/scans/${encodeURIComponent(item.id)}`}
              prefetch={() => scanReportQueryOptions(item.id)}
              className="flex items-center justify-between gap-3 px-4 py-3 transition-colors hover:bg-muted/50"
            >
              <span className="flex min-w-0 flex-col">
                {/* With the time, two runs on the same day can be told apart. */}
                <span className="truncate text-sm font-medium text-foreground">
                  {formatDate(scanTimestamp(item), { withTime: true })}
                </span>
                <span className="text-xs text-muted-foreground">{meta}</span>
              </span>
              {measured ? (
                <Badge tone={visibilityTone(item.visibility_pct)}>{formatPct(item.visibility_pct)}</Badge>
              ) : (
                finished ? (
                  <Badge title="This scan finished without a visibility reading, so it was not measured.">
                    Not measured
                  </Badge>
                ) : (
                  <Badge>Pending</Badge>
                )
              )}
            </PrefetchLink>
          );
        })}
      </div>
    );
  }

  return (
    <Card
      title="Recent scans"
      description="Your last five runs, newest first"
      flush
      actions={<Button variant="ghost" size="sm" href="/portal/scans">View all</Button>}
    >
      {body}
    </Card>
  );
}
