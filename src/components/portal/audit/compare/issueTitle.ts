import { getIssueDescriptor } from "../../../../shared/audit-issues.ts";

/** The Issues tab's title for an issue type; an unknown slug reads as words. */
export function compareIssueTitle(issueType: string): string {
  const title = getIssueDescriptor(issueType)?.title;
  if (title) return title;
  const words = issueType.replace(/[-_]+/g, " ").trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1)}` : issueType;
}
