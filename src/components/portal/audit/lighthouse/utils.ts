// Portions ported from every-app/open-seo@c5f8db1 (MIT, © 2026 Ben Senescu):
//   src/client/features/lighthouse/issues/utils.tsx
// Modified for Perceev. See THIRD_PARTY_NOTICES.md.

import type { CategoryTab, LighthouseIssue } from "./types.ts";

export function categoryLabel(category: CategoryTab | string): string {
  if (category === "best-practices") return "Best practices";
  if (category === "all") return "All";
  if (category === "seo") return "SEO";
  return `${category.charAt(0).toUpperCase()}${category.slice(1)}`;
}

const SEVERITY_LABELS: Record<LighthouseIssue["severity"], string> = {
  critical: "Critical",
  warning: "Warning",
  info: "Info",
};

export function severityLabel(severity: string): string {
  return SEVERITY_LABELS[severity as LighthouseIssue["severity"]] ?? severity;
}

/** Bytes as KiB/MiB, the unit Lighthouse itself reports savings in. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "—";
  if (Math.abs(bytes) < 1024) return `${Math.round(bytes)} B`;
  const kib = bytes / 1024;
  if (Math.abs(kib) < 1024) return `${kib.toFixed(1)} KiB`;
  return `${(kib / 1024).toFixed(1)} MiB`;
}

export type LighthouseItemView = {
  /** The resource, element or label the item is about. */
  primary: string;
  /** A safe http(s) link for `primary`, when it is a URL. */
  href: string | null;
  /** Readable facts about the item, for example "Savings 70.2 KiB". */
  details: string[];
  /** An HTML snippet, shown as code. */
  snippet: string | null;
};

const ITEM_KEY_LABELS: Record<string, string> = {
  totalBytes: "Size",
  wastedBytes: "Savings",
  wastedMs: "Savings",
};

function httpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function itemText(value: unknown): string | null {
  if (value == null) return null;
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    // Lighthouse source locations and nodes carry a url or a label.
    for (const key of ["url", "nodeLabel", "label", "text", "value"]) {
      const text = itemText(record[key]);
      if (text) return text;
    }
  }
  return null;
}

function humanKey(key: string): string {
  const spaced = key.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
}

/**
 * The server stores each affected item as a compact JSON string
 * (`{"url":…,"totalBytes":…,"wastedBytes":…}`). Turn it into readable parts;
 * anything that is not JSON is shown as it is.
 */
export function describeLighthouseItem(raw: string): LighthouseItemView {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { primary: raw, href: null, details: [], snippet: null };
  }
  if (parsed == null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { primary: itemText(parsed) ?? raw, href: null, details: [], snippet: null };
  }
  const record = parsed as Record<string, unknown>;
  const sourceUrl =
    record.source && typeof record.source === "object"
      ? (record.source as Record<string, unknown>).url
      : record.source;
  // Accessibility audits nest the element under `node` ({nodeLabel, snippet}):
  // it names the item itself, never a "Node:" field (rq08-2).
  const node =
    record.node && typeof record.node === "object" && !Array.isArray(record.node)
      ? (record.node as Record<string, unknown>)
      : null;
  const primaryKey = ["url", "nodeLabel", "label"].find((key) => itemText(record[key]));
  const primary =
    (primaryKey ? itemText(record[primaryKey]) : null) ??
    itemText(sourceUrl) ??
    itemText(node) ??
    null;
  const href = httpUrl(primaryKey === "url" ? record.url : primaryKey ? null : sourceUrl);
  const snippetOf = (value: unknown) =>
    typeof value === "string" && value.trim() ? value.trim() : null;
  const snippet = snippetOf(record.snippet) ?? snippetOf(node?.snippet);

  const details: string[] = [];
  const used = new Set(["snippet", "source", "node", ...(primaryKey ? [primaryKey] : [])]);
  for (const [key, value] of Object.entries(record)) {
    if (used.has(key) || value == null) continue;
    if (key === "totalBytes" || key === "wastedBytes") {
      if (typeof value === "number") details.push(`${ITEM_KEY_LABELS[key]} ${formatBytes(value)}`);
      continue;
    }
    if (key === "wastedMs") {
      if (typeof value === "number") details.push(`${ITEM_KEY_LABELS[key]} ${Math.round(value).toLocaleString("en-US")} ms`);
      continue;
    }
    const text = itemText(value);
    if (text) details.push(`${humanKey(key)}: ${text}`);
  }
  // An element that was not the primary line is still named, in plain words.
  const nodeText = itemText(node);
  if (nodeText && primary !== nodeText) details.push(`Element: ${nodeText}`);
  // A source location that was not the primary line still names its file.
  if (primary !== itemText(sourceUrl) && itemText(sourceUrl)) {
    details.push(`Source: ${itemText(sourceUrl)}`);
  }
  return {
    primary: primary ?? snippet ?? details.shift() ?? raw,
    href,
    details,
    snippet: primary ? snippet : null,
  };
}

const ISSUE_HEADERS = [
  "Category",
  "Severity",
  "Score",
  "Title",
  "Display Value",
  "Description",
  "Impact (ms)",
  "Impact (bytes)",
  "Affected Items",
];

export function issuesToTable(issues: LighthouseIssue[]) {
  return {
    headers: ISSUE_HEADERS,
    rows: issues.map((issue) => [
      issue.category,
      issue.severity,
      issue.score ?? "",
      issue.title,
      issue.displayValue ?? "",
      issue.description ?? "",
      issue.impactMs ?? "",
      issue.impactBytes ?? "",
      issue.items.length,
    ]),
  };
}
