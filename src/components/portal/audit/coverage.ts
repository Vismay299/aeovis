import type { AuditStatus } from "../../../shared/audit";

export type CrawlCounts = {
  pagesBlocked: number;
  pagesUnread: number;
  pagesRateLimited: number;
};

// The worker can finish normally even when every page fetch failed.
// These mutually exclusive counts come from the saved page fetch classes.
export function pagesRead(attempted: number, counts: CrawlCounts) {
  return Math.max(0, attempted - counts.pagesUnread - counts.pagesBlocked - counts.pagesRateLimited);
}

export function auditOutcome(status: AuditStatus, attempted: number, counts?: CrawlCounts) {
  if (status !== "completed" && status !== "partial") return status;
  if (!attempted) return "unread";
  if (counts?.pagesUnread == null) return status === "completed" ? "finished" : status;
  const read = pagesRead(attempted, counts);
  if (read === attempted) return status;
  if (read > 0) return "partial";
  if (counts.pagesBlocked === attempted) return "blocked";
  if (counts.pagesRateLimited === attempted) return "rate_limited";
  return "unread";
}

export function renderingLabel(pagesRendered?: number, attempts?: number) {
  if (pagesRendered) return `JavaScript rendered on ${pageCount(pagesRendered)}`;
  if (attempts === 0) return "JavaScript rendering did not run";
  if (attempts) return "JavaScript rendering returned no pages";
  return "JavaScript rendering requested";
}

export function pageCount(n: number) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? "page" : "pages"}`;
}
