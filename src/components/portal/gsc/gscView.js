/**
 * Pure helpers for the Search Console page, kept apart from the React files
 * so `node --test` can check them.
 */

const TOP_QUERIES = 10;

/**
 * Impression-weighted average position, the way Google Search Console
 * reports it: sum(position × impressions) / sum(impressions). Rows without
 * impressions or a position carry no weight. Null when nothing qualifies.
 */
export function weightedAveragePosition(rows) {
  let weight = 0;
  let impressions = 0;
  for (const row of rows || []) {
    const rowImpressions = Number(row?.impressions) || 0;
    const position = Number(row?.position) || 0;
    if (position > 0 && rowImpressions > 0) {
      weight += position * rowImpressions;
      impressions += rowImpressions;
    }
  }
  return impressions > 0 ? weight / impressions : null;
}

/** The top queries by clicks, each with its impression-weighted position. */
export function topQueries(rows, limit = TOP_QUERIES) {
  const byQuery = new Map();
  for (const row of rows || []) {
    const key = row.query || "";
    const entry = byQuery.get(key) || { query: key, clicks: 0, impressions: 0, rows: [] };
    entry.clicks += row.clicks || 0;
    entry.impressions += row.impressions || 0;
    entry.rows.push(row);
    byQuery.set(key, entry);
  }
  return [...byQuery.values()]
    .sort((a, b) => b.clicks - a.clicks || b.impressions - a.impressions)
    .slice(0, limit)
    .map((entry) => ({
      query: entry.query,
      clicks: entry.clicks,
      impressions: entry.impressions,
      ctr: entry.impressions ? entry.clicks / entry.impressions : null,
      position: weightedAveragePosition(entry.rows),
    }));
}

const GENERIC_CALLBACK_ERROR =
  "Google did not finish connecting Search Console. Please try connecting again.";

/**
 * The OAuth callback passes its reason in `?gsc_error=`. Anyone can put text
 * in a URL, and provider codes such as `invalid_grant` mean nothing to a
 * customer, so only known reasons get their own sentence; everything else
 * reads as the generic message. The raw text is never shown.
 */
export function friendlyCallbackError(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const lower = text.toLowerCase();
  if (lower.includes("cancelled") || lower.includes("access_denied")) {
    return "You cancelled the Google sign-in, so Search Console was not connected.";
  }
  if (lower.includes("session expired") || lower.includes("sign in again")) {
    return "Your Perceev sign-in expired during the connection. Sign in again, then connect Search Console.";
  }
  if (lower.includes("not configured")) {
    return "Search Console connections are not available right now. Please try again later.";
  }
  return GENERIC_CALLBACK_ERROR;
}

/** The page subtitle for the connection state the visitor is looking at. */
export function pageDescription({ connected, isOwner }) {
  if (connected) return "Search clicks, impressions and positions from this workspace's Google Search Console property.";
  if (!isOwner) return "A workspace owner can connect Google Search Console to bring search clicks and impressions into this workspace.";
  return "Connect your own Google account to bring search clicks and impressions into this workspace.";
}
