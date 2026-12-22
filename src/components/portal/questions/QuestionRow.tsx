"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { QuestionHistoryLink } from "./history/QuestionHistoryLink";
import { ArchiveConfirm } from "./ArchiveConfirm";

export type QuestionRowQuestion = {
  id: string;
  text: string;
  topic: string;
  origin: string;
  status: "active" | "paused" | "archived";
  branded: boolean;
  createdAt: string;
};

export function QuestionRowActions({
  question,
  tab,
  onEdit,
  onPauseResume,
  onArchive,
  onRestore,
}: {
  question: any;
  tab: "active" | "paused" | "archived";
  onEdit?: (q: any) => void;
  onPauseResume?: (q: any) => void;
  onArchive?: (q: any) => void;
  onRestore?: (q: any) => void;
}) {
  // Each action names its question, so a screen-reader list of buttons is not
  // thirty identical "Edit"s. The name starts with the visible word.
  const quoted = `“${question.text}”`;
  const pauseLabel = question.status === "paused" ? "Resume" : "Pause";
  return (
    <div className="flex flex-nowrap items-center justify-end gap-1 whitespace-nowrap">
      <QuestionHistoryLink questionId={question.id} questionText={question.text} />
      {tab === "archived" ? (
        <Button variant="ghost" size="sm" aria-label={`Restore ${quoted}`} onClick={() => onRestore?.(question)}>
          Restore
        </Button>
      ) : (
        <>
          <Button variant="ghost" size="sm" aria-label={`Edit ${quoted}`} onClick={() => onEdit?.(question)}>
            Edit
          </Button>
          <Button variant="ghost" size="sm" aria-label={`${pauseLabel} ${quoted}`} onClick={() => onPauseResume?.(question)}>
            {pauseLabel}
          </Button>
          <ArchiveConfirm ariaLabel={`Archive ${quoted}`} onConfirm={() => onArchive?.(question)} />
        </>
      )}
    </div>
  );
}

export function QuestionOriginBadge({ origin }: { origin: string }) {
  const label =
    origin === "manual"
      ? "Manual"
      : origin === "ai_setup"
        ? "From your website"
        : origin === "promptgen"
          ? "Search-grounded"
          : origin === "ai_generate"
            ? "Generated"
            : origin === "prompt_research"
              ? "From question research"
              : origin === "import"
                ? "Imported"
                : origin;
  return <Badge variant="outline">{label}</Badge>;
}
