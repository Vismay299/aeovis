"use client";

import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { pluralBrands } from "./format";
import type { BillingWorkspace } from "./types";

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((key) => set.has(key));
}

/** F30 §6.6 — workspaces in the account with active/over-limit slots. */
export function BrandSlotsCard({
  workspaces,
  planBrands,
  canManage,
  saving = false,
  onSave,
}: {
  workspaces: BillingWorkspace[];
  planBrands: number;
  canManage: boolean;
  saving?: boolean;
  onSave(activeBrandKeys: string[]): void;
}) {
  const limit = Math.max(1, planBrands);
  const activeKeys = workspaces
    .filter((workspace) => workspace.slotState === "active")
    .map((workspace) => workspace.brandKey);
  const [selected, setSelected] = useState<string[]>(activeKeys);

  const changed = !sameKeys(selected, activeKeys);
  const tooMany = selected.length > limit;
  const empty = selected.length === 0;

  function toggle(brandKey: string, checked: boolean) {
    setSelected((previous) => {
      if (checked) {
        if (previous.includes(brandKey)) return previous;
        if (previous.length >= limit) return previous;
        return [...previous, brandKey];
      }
      return previous.filter((key) => key !== brandKey);
    });
  }

  return (
    <Card data-slot="billing-brands-card">
      <CardHeader>
        <CardTitle>Brands</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {workspaces.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No workspaces are attached to this billing account yet.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {workspaces.map((workspace) => {
              const checked = selected.includes(workspace.brandKey);
              const checkboxId = `billing-brand-${workspace.brandKey}`;
              return (
                <li
                  key={workspace.brandKey}
                  className="flex flex-wrap items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {canManage ? (
                      <>
                        <Checkbox
                          id={checkboxId}
                          checked={checked}
                          disabled={saving || (!checked && selected.length >= limit)}
                          onCheckedChange={(next) =>
                            toggle(workspace.brandKey, Boolean(next))
                          }
                        />
                        <label
                          htmlFor={checkboxId}
                          className="min-w-0 truncate text-sm font-medium"
                        >
                          {workspace.displayName}
                        </label>
                      </>
                    ) : (
                      <span className="min-w-0 truncate text-sm font-medium">
                        {workspace.displayName}
                      </span>
                    )}
                  </div>
                  <Badge
                    variant={
                      workspace.slotState === "active" ? "success" : "warning"
                    }
                  >
                    {workspace.slotState === "active" ? "Active" : "Over limit"}
                  </Badge>
                </li>
              );
            })}
          </ul>
        )}

        {canManage ? (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {`Your plan covers ${pluralBrands(limit)}. Choose which ones stay active.`}
            </p>
            {tooMany ? (
              <p className="text-xs text-destructive">
                {`Select at most ${pluralBrands(limit)}.`}
              </p>
            ) : null}
            {empty ? (
              <p className="text-xs text-destructive">
                Select at least one active brand.
              </p>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!changed || saving || tooMany || empty}
              pending={saving}
              onClick={() => onSave(selected)}
            >
              Save active brands
            </Button>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
