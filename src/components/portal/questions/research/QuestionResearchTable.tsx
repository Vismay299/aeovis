"use client";

// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/ai-visibility/PromptResearchTable.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import * as React from "react";
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/app/EmptyState";
import { safeHttpUrl } from "@/shared/safe-url";

export function QuestionResearchTable({
  searched = true,
  questions,
  selected,
  onSelectedChange,
}: {
  /** False before the first search: show a prompt, not "No questions found". */
  searched?: boolean;
  questions: any[];
  selected: Record<string, boolean>;
  onSelectedChange: (next: Record<string, boolean>) => void;
}) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  if (!searched) {
    return (
      <EmptyState
        size="sm"
        title="Search a keyword to see questions"
        description="Type a keyword or pick one above, then search. Matching questions appear here for you to add."
      />
    );
  }
  if (!questions.length) {
    return <EmptyState kind="filtered" size="sm" title="No questions found" description="Try a broader keyword." />;
  }
  return (
    <div className="overflow-hidden rounded-md border border-border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10"><span className="sr-only">Select</span></TableHead>
            <TableHead>Question</TableHead>
            <TableHead>Sources</TableHead>
            <TableHead><span className="sr-only">Details</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {questions.map((q) => {
            const own = (q.sources || []).some((s: any) => s.own);
            return (
              <React.Fragment key={q.text}>
                <TableRow className="align-top">
                  <TableCell className="align-top">
                    <Checkbox
                      disabled={Boolean(q.tracked)}
                      checked={Boolean(selected[q.text])}
                      onCheckedChange={(v) => onSelectedChange({ ...selected, [q.text]: Boolean(v) })}
                      aria-label={`Select ${q.text}`}
                    />
                  </TableCell>
                  <TableCell className="align-top">
                    <div className="space-y-1">
                      <div>{q.text}</div>
                      <div className="flex flex-wrap gap-1">
                        {q.tracked ? <Badge variant="secondary">Tracked</Badge> : null}
                        {(q.variants?.length || 0) > 0 ? <Badge variant="outline">+{q.variants.length} similar questions merged</Badge> : null}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="align-top">
                    {(q.sources || []).length ? `${q.sources.length} sources` : "No sources"}
                    {own ? <Badge className="ml-1" variant="outline">You</Badge> : null}
                  </TableCell>
                  <TableCell className="align-top">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-expanded={Boolean(expanded[q.text])}
                      aria-label={`${expanded[q.text] ? "Hide" : "Expand"} sources for “${q.text}”`}
                      onClick={() => setExpanded((e) => ({ ...e, [q.text]: !e[q.text] }))}
                    >
                      {expanded[q.text] ? "Hide" : "Expand"}
                    </Button>
                  </TableCell>
                </TableRow>
                {expanded[q.text] ? (
                  <TableRow>
                    <TableCell />
                    <TableCell colSpan={3} className="space-y-2 whitespace-normal">
                      {(q.sources || []).length ? (
                        <ul className="space-y-1">
                          {(q.sources || []).map((s: any, i: number) => (
                            <li key={i}>
                              <a href={safeHttpUrl(s.url) ?? undefined} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">{s.title || s.domain}</a>
                              {s.own ? <Badge className="ml-1" variant="outline">Your site is cited</Badge> : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted-foreground">The AI answered from memory and cited no sources.</p>
                      )}
                      <p className="text-sm text-muted-foreground">
                        {q.brandMentioned ? "Your brand is mentioned" : "Your brand is not mentioned"}
                      </p>
                    </TableCell>
                  </TableRow>
                ) : null}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
