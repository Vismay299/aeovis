// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   openseo:src/client/features/keywords/page/KeywordSearchOptions.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

export type SearchOptions = { resultLimit: 150 | 300 | 500; mode: "auto" | "related" | "suggestions" | "ideas"; clickstream: boolean; groupKeywords: boolean };

// Base UI's Select shows the raw value in a closed trigger unless the root is
// given `items` (value → label).
export const RESULT_LIMIT_OPTIONS = [150, 300, 500].map((n) => ({ value: String(n), label: `${n} keywords` }));
export const KEYWORD_SOURCE_OPTIONS: Array<{ value: SearchOptions["mode"]; label: string }> = [
  { value: "auto", label: "Auto" },
  { value: "related", label: "Phrase match" },
  { value: "ideas", label: "Category ideas" },
  { value: "suggestions", label: "People also search for" },
];

/** What the clickstream option adds, in the unit the workspace is charged in. */
export function clickstreamCostNote(inCredits: boolean): string {
  return inCredits ? "Uses twice the credits of a standard search." : "Costs twice as much as a standard search.";
}

export function KeywordSearchOptions({ value, onChange, adsOnly, inCredits = false }: { value: SearchOptions; onChange: (value: SearchOptions) => void; adsOnly: boolean; inCredits?: boolean }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  return <>
    <Button variant="outline" type="button" onClick={() => { setDraft(value); setOpen(true); }}>Options</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent fullScreenOnMobile>
        <DialogHeader><DialogTitle>Search options</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-2">
            <Label htmlFor="keyword-options-results">Results</Label>
            <Select value={String(draft.resultLimit)} items={RESULT_LIMIT_OPTIONS} onValueChange={(next) => setDraft({ ...draft, resultLimit: Number(next) as SearchOptions["resultLimit"] })}>
              <SelectTrigger id="keyword-options-results" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{RESULT_LIMIT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="keyword-options-source">Keyword source</Label>
            <Select value={draft.mode} items={KEYWORD_SOURCE_OPTIONS} disabled={adsOnly} onValueChange={(next) => setDraft({ ...draft, mode: next as SearchOptions["mode"] })}>
              <SelectTrigger id="keyword-options-source" className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>{KEYWORD_SOURCE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <label className="flex items-start gap-2 text-sm">
            <Checkbox className="mt-0.5" disabled={adsOnly} checked={draft.clickstream} onCheckedChange={(checked) => setDraft({ ...draft, clickstream: Boolean(checked) })} />
            <span><span className="font-medium">Clickstream-refined volumes</span><span className="mt-1 block text-muted-foreground">Google reports one combined volume for similar keywords. This estimates each keyword&apos;s own volume. {clickstreamCostNote(inCredits)}</span></span>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox disabled={adsOnly} checked={draft.groupKeywords} onCheckedChange={(checked) => setDraft({ ...draft, groupKeywords: Boolean(checked) })} />
            Group keywords
          </label>
          {adsOnly ? <p className="text-xs text-muted-foreground">Not available for countries served from Google Ads data.</p> : null}
        </div>
        <DialogFooter><Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button><Button onClick={() => { onChange(draft); setOpen(false); }}>Done</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  </>;
}
