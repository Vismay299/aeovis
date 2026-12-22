"use client";

import * as React from "react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import HoldButton from "@/components/kokonutui/hold-button";

/**
 * Two-step archive: the destructive trigger swaps to a held Confirm and a
 * Cancel, so one stray click cannot archive anything. Used by the bulk toolbar
 * and by every row, so both behave the same way.
 */
export function ArchiveConfirm({
  label = "Archive",
  ariaLabel,
  disabled = false,
  onConfirm,
}: {
  label?: string;
  /** Accessible name of the trigger, naming what is archived. Starts with the visible label. */
  ariaLabel?: string;
  disabled?: boolean;
  onConfirm: () => void | Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        variant="destructive"
        size="sm"
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => setOpen(true)}
      >
        {label}
      </Button>
    );
  }
  return (
    <span className="inline-flex items-center gap-1">
      {/* Held, not clicked: archived questions only come back via Archived → Restore. */}
      <HoldButton
        autoFocus
        variant="destructive"
        holdDuration={1200}
        holdingLabel="Keep holding"
        completeLabel="Archived"
        className="h-7 min-w-0 px-2.5 text-xs"
        aria-label={ariaLabel ? `Confirm: ${ariaLabel}` : undefined}
        onHoldComplete={async () => {
          await onConfirm();
          setOpen(false);
        }}
      >
        Confirm
      </HoldButton>
      <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>
        Cancel
      </Button>
    </span>
  );
}
