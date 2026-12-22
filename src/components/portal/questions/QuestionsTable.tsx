"use client";

import * as React from "react";
import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/app/EmptyState";
import { formatDate } from "@/components/portal/ui";
import { toast } from "sonner";
import { QuestionRowActions, QuestionOriginBadge } from "./QuestionRow";
import { ArchiveConfirm } from "./ArchiveConfirm";
import { useQuestionMutations, isRevisionConflict } from "./hooks/useQuestionMutations";
import type { QuestionsState } from "./hooks/useQuestions";

type Q = QuestionsState["questions"][number];

type SortKey = "text" | "topic" | "createdAt";
type SortState = { key: SortKey; dir: "asc" | "desc" } | null;

const EMPTY_COPY: Record<"active" | "paused" | "archived", { title: string; description: string }> = {
  active: { title: "No active questions", description: "Add questions, or restore archived ones." },
  paused: { title: "No paused questions", description: "Pause a question to stop measuring it without archiving it." },
  archived: { title: "Nothing archived", description: "Archived questions appear here and can be restored." },
};

function SortHeader({
  label,
  sortKey,
  sort,
  onSort,
  className,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSort: (key: SortKey) => void;
  className?: string;
}) {
  const active = sort?.key === sortKey;
  const Icon = !active ? ArrowUpDown : sort.dir === "asc" ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={className}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        className="-ml-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        onClick={() => onSort(sortKey)}
      >
        {label}
        <Icon className="size-3" aria-hidden="true" />
      </button>
    </TableHead>
  );
}

export function QuestionsTable({
  questions,
  tab,
  allQuestions,
  expectedRevision,
  brandKey,
  onEdit,
  onConflict,
  searchActive,
  onClearFilters,
}: {
  questions: Q[];
  tab: "active" | "paused" | "archived";
  allQuestions: Q[];
  expectedRevision: number;
  brandKey: string;
  onEdit: (q: Q) => void;
  onChanged: () => void;
  onConflict: () => void;
  searchActive: boolean;
  /** Resets the search box and topic filter in the editor. */
  onClearFilters?: () => void;
}) {
  const mutations = useQuestionMutations(brandKey);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [moveTopic, setMoveTopic] = useState<string>("");
  const [moving, setMoving] = useState(false);
  const [sort, setSort] = useState<SortState>(null);

  const sorted = useMemo(() => {
    if (!sort) return questions;
    const factor = sort.dir === "asc" ? 1 : -1;
    return [...questions].sort((a, b) => {
      const left = String(a[sort.key] ?? "");
      const right = String(b[sort.key] ?? "");
      return factor * (sort.key === "createdAt" ? left.localeCompare(right) : left.localeCompare(right, undefined, { sensitivity: "base" }));
    });
  }, [questions, sort]);

  const onSort = (key: SortKey) =>
    setSort((prev) => (prev?.key === key ? (prev.dir === "asc" ? { key, dir: "desc" } : null) : { key, dir: "asc" }));

  const selectedIds = useMemo(() => Object.keys(selected).filter((k) => selected[k]), [selected]);
  const topics = useMemo(() => {
    const names = new Set<string>();
    for (const q of allQuestions) if (q.status !== "archived") names.add(q.topic);
    return Array.from(names);
  }, [allQuestions]);

  async function runPatch(patch: any) {
    try {
      await mutations.patch.mutateAsync({ expectedRevision, patch });
      setSelected({});
    } catch (e) {
      if (isRevisionConflict(e)) onConflict();
      else toast.error((e as any)?.message || "Could not update questions.");
    }
  }

  const selectedRows = allQuestions.filter((q) => selected[q.id]);
  const anyPaused = selectedRows.some((q) => q.status === "paused");
  const anyActive = selectedRows.some((q) => q.status === "active");

  if (questions.length === 0) {
    if (searchActive) {
      return (
        <EmptyState
          kind="filtered"
          size="sm"
          title="No questions match"
          description="No question in this tab matches the search or topic filter."
          action={
            onClearFilters ? (
              <Button variant="outline" size="sm" onClick={onClearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      );
    }
    const copy = EMPTY_COPY[tab];
    return <EmptyState size="sm" title={copy.title} description={copy.description} />;
  }

  return (
    <div className="space-y-2">
      {selectedIds.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/30 p-2 text-sm">
          <span>{selectedIds.length} selected</span>
          {tab !== "archived" ? (
            <>
              {anyPaused ? (
                <Button size="sm" variant="secondary" onClick={() => runPatch({ questions: selectedIds.map((id) => ({ id, text: allQuestions.find(q=>q.id===id)?.text || "", paused: false })) })}>Resume</Button>
              ) : null}
              {anyActive ? (
                <Button size="sm" variant="secondary" onClick={() => runPatch({ questions: selectedIds.map((id) => ({ id, text: allQuestions.find(q=>q.id===id)?.text || "", paused: true })) })}>Pause</Button>
              ) : null}
              <div className="flex items-center gap-1">
                <Select value={moveTopic} items={topics.map((t) => ({ value: t, label: t }))} onValueChange={(v) => setMoveTopic(v ?? "")}>
                  <SelectTrigger size="sm" aria-label="Move selected questions to topic" className="w-[160px]"><SelectValue placeholder="Move to topic…" /></SelectTrigger>
                  <SelectContent>{topics.map(t => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                </Select>
                <Button size="sm" variant="secondary" disabled={!moveTopic || moving} onClick={async () => { setMoving(true); await runPatch({ setTopic: { ids: selectedIds, topic: moveTopic } }); setMoving(false); }}>Move</Button>
              </div>
              <ArchiveConfirm
                ariaLabel={`Archive ${selectedIds.length} selected ${selectedIds.length === 1 ? "question" : "questions"}`}
                onConfirm={() => runPatch({ archiveIds: selectedIds })}
              />
            </>
          ) : (
            <Button size="sm" variant="secondary" onClick={() => runPatch({ reviveIds: selectedIds })}>Restore</Button>
          )}
        </div>
      ) : null}

      <div className="overflow-hidden rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10"><span className="sr-only">Select</span></TableHead>
              <SortHeader label="Question" sortKey="text" sort={sort} onSort={onSort} />
              <SortHeader label="Topic" sortKey="topic" sort={sort} onSort={onSort} />
              <SortHeader label="Added" sortKey="createdAt" sort={sort} onSort={onSort} />
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((q) => (
              <TableRow key={q.id} data-state={selected[q.id] ? "selected" : undefined} className="align-top">
                <TableCell className="align-top">
                  <Checkbox
                    aria-label={`Select ${q.text}`}
                    checked={Boolean(selected[q.id])}
                    onCheckedChange={(v) => setSelected((s) => ({ ...s, [q.id]: Boolean(v) }))}
                  />
                </TableCell>
                <TableCell className="min-w-56 align-top">
                  <div className="space-y-1">
                    <div>{q.text}</div>
                    <div className="flex flex-wrap gap-1">
                      {q.branded ? <Badge variant="outline">Branded · diagnostic</Badge> : null}
                      <QuestionOriginBadge origin={q.origin} />
                    </div>
                  </div>
                </TableCell>
                <TableCell className="align-top">{q.topic}</TableCell>
                <TableCell className="align-top whitespace-nowrap">{formatDate(q.createdAt)}</TableCell>
                <TableCell className="align-top">
                  <QuestionRowActions
                    question={q}
                    tab={tab}
                    onEdit={onEdit}
                    onPauseResume={(item) => runPatch({ questions: [{ id: item.id, text: item.text, paused: item.status !== "paused" }] })}
                    onArchive={(item) => runPatch({ archiveIds: [item.id] })}
                    onRestore={(item) => runPatch({ reviveIds: [item.id] })}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
