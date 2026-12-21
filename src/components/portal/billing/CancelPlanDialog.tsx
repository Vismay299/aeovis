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
          {`Your plan stays active until ${formatBillingDate(endDate)}. Credits expire then.`}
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
