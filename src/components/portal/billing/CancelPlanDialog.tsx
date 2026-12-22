"use client";

import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatBillingDate } from "./format";

/**
 * "Your plan stays active until {date}. Credits expire then." — and, when the
 * period end is unknown, the same promise without a placeholder date.
 */
export function cancelSummary(endDate: string | null | undefined): string {
  const date = formatBillingDate(endDate);
  if (date === "—") {
    return "Your plan stays active until the end of the current billing period. Credits expire then.";
  }
  return `Your plan stays active until ${date}. Credits expire then.`;
}

/** F30 §6.6 — cancel confirmation: the plan stays active to period end. */
export function CancelPlanDialog({
  open,
  endDate,
  pending = false,
  error = null,
  onConfirm,
  onClose,
}: {
  open: boolean;
  endDate: string | null | undefined;
  pending?: boolean;
  error?: string | null;
  onConfirm(): void;
  onClose(): void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !pending) onClose();
      }}
    >
      <DialogContent fullScreenOnMobile showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>Cancel plan</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          {cancelSummary(endDate)}
        </p>
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            disabled={pending}
            onClick={onClose}
          >
            Keep plan
          </Button>
          <Button
            type="button"
            variant="destructive"
            pending={pending}
            onClick={onConfirm}
          >
            Cancel plan
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
