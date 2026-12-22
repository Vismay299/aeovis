"use client";

// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/components/table/TableBulkActionBar.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import { Download, X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export function TableBulkActionBar({
  selectedCount,
  selectedLabel = "selected",
  actions,
  onClear,
}: {
  selectedCount: number;
  selectedLabel?: string;
  actions: ReactNode;
  onClear: () => void;
}) {
  if (selectedCount === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-6 z-30 flex justify-center px-4">
      <div
        role="toolbar"
        aria-label="Bulk actions"
        className="pointer-events-auto flex max-w-full flex-wrap items-stretch justify-center rounded-xl border border-border bg-popover/90 text-popover-foreground shadow-2xl backdrop-blur"
      >
        {/* The count never wraps (rq08-1): on a phone the label drops its
            noun ("1 selected"), and the actions wrap below if still short. */}
        <div className="flex shrink-0 items-center gap-1.5 border-r border-border py-2 pr-2 pl-2 text-sm whitespace-nowrap sm:gap-2 sm:pr-3">
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label="Clear selection"
            className="text-muted-foreground"
            onClick={onClear}
          >
            <X />
          </Button>
          <span className="font-medium tabular-nums">{selectedCount}</span>
          <span className="text-muted-foreground">
            <span className="sm:hidden">selected</span>
            <span className="hidden sm:inline">{selectedLabel}</span>
          </span>
        </div>
        {actions}
      </div>
    </div>
  );
}

export function TableBulkActionButton({
  icon,
  children,
  onClick,
  disabled,
  variant = "default",
}: {
  icon?: ReactNode;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  variant?: "default" | "danger";
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      onClick={onClick}
      disabled={disabled}
      className={
        variant === "danger"
          ? "text-destructive hover:bg-destructive/10 hover:text-destructive"
          : undefined
      }
    >
      {icon}
      {children}
    </Button>
  );
}

export function TableBulkExportMenu({
  actions,
  busy,
}: {
  actions: Array<{
    label: ReactNode;
    icon?: ReactNode;
    onClick: () => void;
    disabled?: boolean;
  }>;
  busy?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size="sm" pending={busy} />}
      >
        {busy ? null : <Download data-icon="inline-start" />}
        Export
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-52">
        {actions.map((action, index) => (
          <DropdownMenuItem
            key={index}
            onClick={action.onClick}
            disabled={busy || action.disabled}
          >
            {action.icon}
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
