// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/lighthouse/issues/LighthouseIssueRow.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

import { useId, useState } from "react";
import { ChevronRight } from "lucide-react";
import { Markdown } from "@/components/app/Markdown";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { cn } from "@/shared/utils";
import { SeverityBadge } from "../shared.tsx";
import type { LighthouseIssue } from "./types.ts";
import { categoryLabel, describeLighthouseItem, formatBytes } from "./utils.ts";

function impactText(issue: LighthouseIssue): string | null {
  if (issue.impactMs != null) return `${Math.round(issue.impactMs).toLocaleString("en-US")} ms`;
  if (issue.impactBytes != null) return formatBytes(issue.impactBytes);
  return null;
}

function AffectedItems({ items }: { items: string[] }) {
  const views = items.slice(0, 10).map(describeLighthouseItem);
  return (
    <div className="mt-3 space-y-1.5">
      <p className="text-xs font-medium text-muted-foreground">
        Affected {views.length === 1 ? "item" : `items (${views.length})`}
      </p>
      <ul className="divide-y divide-border rounded-md border border-border text-sm">
        {views.map((view, i) => (
          <li
            key={i}
            className="flex flex-col gap-1 px-3 py-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
          >
            <div className="min-w-0 space-y-1">
              {view.href ? (
                <a
                  href={view.href}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all text-primary underline-offset-2 hover:underline"
                >
                  {view.primary}
                </a>
              ) : (
                <span className="break-all">{view.primary}</span>
              )}
              {view.snippet ? (
                <code className="block break-all rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
                  {view.snippet}
                </code>
              ) : null}
            </div>
            {view.details.length ? (
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums sm:text-right">
                {view.details.join(" · ")}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function LighthouseIssueRow({ issue }: { issue: LighthouseIssue }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  return (
    <>
      <TableRow>
        <TableCell className="w-10">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            aria-label={open ? `Hide details for ${issue.title}` : `Show details for ${issue.title}`}
            onClick={() => setOpen((v) => !v)}
          >
            <ChevronRight
              aria-hidden
              className={cn("transition-transform motion-reduce:transition-none", open && "rotate-90")}
            />
          </Button>
        </TableCell>
        <TableCell className="w-24">
          <SeverityBadge severity={issue.severity} />
        </TableCell>
        <TableCell className="whitespace-normal">
          <span className="font-medium">{issue.title}</span>
          {issue.displayValue ? <span className="ml-2 text-sm text-muted-foreground">{issue.displayValue}</span> : null}
        </TableCell>
        <TableCell className="hidden w-28 sm:table-cell">{categoryLabel(issue.category)}</TableCell>
        <TableCell className="hidden w-28 md:table-cell text-right tabular-nums">{impactText(issue) ?? "—"}</TableCell>
        <TableCell className="w-14 text-right tabular-nums">{issue.score ?? "—"}</TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailId}>
          <TableCell colSpan={6} className="whitespace-normal">
            {issue.description ? (
              <Markdown className="text-sm text-muted-foreground">{issue.description}</Markdown>
            ) : null}
            {issue.items.length ? <AffectedItems items={issue.items} /> : null}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
