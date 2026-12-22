// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   openseo:src/client/features/keywords/page/KeywordResearchPagination.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

"use client";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const PAGE_SIZE_OPTIONS = [50, 100, 300, 500].map((size) => ({ value: String(size), label: String(size) }));

export function KeywordResearchPagination({ page, pageSize, total, pageEnds, onPage, onPageSize }: {
  page: number;
  pageSize: number;
  total: number;
  pageEnds: number[];
  onPage: (page: number) => void;
  onPageSize: (size: 50 | 100 | 300 | 500) => void;
}) {
  const pages = Math.max(1, pageEnds.length);
  const start = page <= 1 ? 0 : pageEnds[page - 2] ?? total;
  const end = pageEnds[page - 1] ?? total;
  return <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-3 text-sm text-muted-foreground">
    <span>{total ? `${start + 1}-${end} of ${total}` : "0 results"}</span>
    <div className="flex items-center gap-2">
      <span id="keyword-research-page-size">Rows per page</span>
      <Select value={String(pageSize)} items={PAGE_SIZE_OPTIONS} onValueChange={(next) => onPageSize(Number(next) as 50 | 100 | 300 | 500)}>
        <SelectTrigger size="sm" aria-labelledby="keyword-research-page-size"><SelectValue /></SelectTrigger>
        <SelectContent>{PAGE_SIZE_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent>
      </Select>
      <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">Previous</Button>
      <span>Page {page} of {pages}</span>
      <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">Next</Button>
    </div>
  </div>;
}
