import * as React from "react";
import Link from "next/link";
import { History } from "lucide-react";
import { Button } from "@/components/ui/button";
import { QUESTION_HISTORY_AVAILABLE } from "./historyAvailability";

export function QuestionHistoryLink({
  questionId,
  fromScan,
  questionText,
}: {
  questionId: string;
  fromScan?: string | null;
  /** Names the question in the accessible label when several links share a page. */
  questionText?: string;
}) {
  if (!QUESTION_HISTORY_AVAILABLE) return null;
  const href = fromScan
    ? `/portal/questions/${encodeURIComponent(questionId)}?from_scan=${encodeURIComponent(fromScan)}`
    : `/portal/questions/${encodeURIComponent(questionId)}`;
  return (
    <Button
      variant="ghost"
      size="sm"
      nativeButton={false}
      render={<Link href={href} />}
      aria-label={questionText ? `History for “${questionText}”` : "Question history"}
    >
      <History className="size-4" aria-hidden="true" />
      History
    </Button>
  );
}
