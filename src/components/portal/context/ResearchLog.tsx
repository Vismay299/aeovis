"use client";

// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/projects/project-context/ProjectContextPage.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import { InlineConfirm } from "@/components/app/InlineConfirm";
import { SectionHeader } from "@/components/app/PageHeader";
import { EmptyState } from "@/components/app/EmptyState";
import { formatCredits } from "@/components/app/cost/CostReviewDialog";
import {
  estimateCredits,
  useCreditsBilling,
} from "@/components/app/cost/useCreditsBilling";
import { formatUsd } from "@/shared/money";
import type { ProjectContext } from "@/shared/project-context";
import { listClass } from "./editableList";
import {
  friendlyResearchSummary,
  researchLogAction,
  researchLogDeleteLabels,
} from "./researchLogView";
import { RowActions } from "./EditableListSection";
import { Provenance } from "./Provenance";
import { useContextUpdate } from "./hooks/useProjectContext";

type LogEntry = ProjectContext["researchLog"][number];

// Billing-managed workspaces never see dollars: the rate-card credits for the
// entry's action, or no price at all when the entry maps to no single action.
// While billing is unknown (null) no price shows.
function entryCost(entry: LogEntry, credits: boolean | null): string | null {
  if (entry.spendUsd == null || credits === null) return null;
  if (!credits) return formatUsd(entry.spendUsd);
  const action = researchLogAction(entry.kind);
  const count = action ? estimateCredits(action, entry.spendUsd) : null;
  return count == null ? null : formatCredits(count);
}

export function ResearchLog({
  brandKey,
  researchLog,
  currentUserId,
}: {
  brandKey: string;
  researchLog: LogEntry[];
  currentUserId?: string | null;
}) {
  const update = useContextUpdate(brandKey);
  const credits = useCreditsBilling();
  const deleteLabels = researchLogDeleteLabels(researchLog);

  return (
    <section className="space-y-3">
      <SectionHeader
        title="Research log"
        hint="Paid research already bought for this workspace, so nobody buys the same data twice."
      />

      {researchLog.length === 0 ? (
        <EmptyState
          size="sm"
          icon={null}
          title="Nothing logged yet"
          description="Question setup and research tools record what they bought here."
        />
      ) : (
        <ul className={listClass}>
          {researchLog.map((entry, index) => {
            const summary = friendlyResearchSummary(entry.summary);
            const cost = entryCost(entry, credits);
            // Unique per row: date, summary, and "(n of m)" for repeats.
            const deleteLabel = deleteLabels[index];
            return (
              <li
                key={entry.id}
                className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 p-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-sm text-foreground">{summary}</p>
                  <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
                    <span>{entry.entryDate}</span>
                    {cost ? (
                      <>
                        <span>·</span>
                        <span>{cost}</span>
                      </>
                    ) : null}
                    <span>·</span>
                    <Provenance
                      by={entry.createdBy}
                      currentUserId={currentUserId}
                    />
                  </div>
                </div>
                <RowActions>
                  <InlineConfirm
                    label={deleteLabel}
                    confirmLabel="Delete"
                    pending={update.isPending}
                    onConfirm={() =>
                      update.mutate([{ removeResearchLog: [entry.id] }])
                    }
                  />
                </RowActions>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
