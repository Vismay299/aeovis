// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   openseo:src/client/features/rank-tracking/RankTrackingDomainDetail.tsx (AI Overview strip)
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

import { Sparkles, Info } from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";

export function AiOverviewStrip({
  overviewCount,
  checkedCount,
  device = "mobile",
  onShowThem,
}: {
  overviewCount: number;
  checkedCount: number;
  device?: "desktop" | "mobile";
  onShowThem?: () => void;
}) {
  if (checkedCount < 1) return null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b border-border bg-muted/30 px-4 py-2.5 text-xs text-foreground">
      {/* Icon and sentence stay on one row; the sentence wraps beside the
          icon and the info button rides at the end of its last line. */}
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-1.5">
        <Sparkles aria-hidden className="mt-px size-3.5 shrink-0 text-primary" />
        <p className="min-w-0">
          AI Overview seen for <strong>{overviewCount}</strong> of{" "}
          <strong>{checkedCount}</strong> checked keywords on {device} (latest check).{" "}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  className="inline-flex size-6 -my-1.5 cursor-help items-center justify-center rounded-md align-middle text-muted-foreground hover:text-foreground"
                  aria-label="AI Overview detection note"
                >
                  <Info className="size-3.5" />
                </button>
              }
            >
              <Info className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent className="max-w-xs text-xs">
              Counts results pages where Google showed an AI Overview when we checked.
              Overviews that load after the page are not detected here; track a keyword as
              an AI question to measure it fully.
            </TooltipContent>
          </Tooltip>
        </p>
      </div>

      {onShowThem && (
        <button
          type="button"
          onClick={onShowThem}
          className="ml-5 shrink-0 cursor-pointer py-1 font-medium text-primary underline-offset-2 hover:underline sm:ml-0"
        >
          Show them
        </button>
      )}
    </div>
  );
}
