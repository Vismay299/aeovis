// Display clean-up for captured AI answers.
//
// Provider captures (DataForSEO's AI Overview and LLM scraper markdown in
// particular) carry artefacts that are meaningful to the provider's own UI
// but read as noise to a customer: "[Highlight start]" / "[Highlight end]"
// markers around the phrase Google bolds, zero-width joiners between a
// sentence and its source chip, a brand name printed once as text and again
// as the link text right after it, and empty "()" citation markers.
//
// These helpers only change what is DISPLAYED. Stored answers, brand matching
// and mention spans (which index into the raw text) are left alone.

const HIGHLIGHT_START = String.raw`\\?\[\s*highlight\s+start\s*\\?\]`;
const HIGHLIGHT_END = String.raw`\\?\[\s*highlight\s+end\s*\\?\]`;
const HIGHLIGHT_SPAN = new RegExp(`${HIGHLIGHT_START}([^\\n]*?)${HIGHLIGHT_END}([ \\t]*)`, "gi");
const HIGHLIGHT_ANY = new RegExp(`[ \\t]*(?:${HIGHLIGHT_START}|${HIGHLIGHT_END})[ \\t]*`, "gi");
// Some engines wrap the highlighted span in inline-code backticks
// ("` [Highlight start] … [Highlight end] `"); drop the backticks so the span
// renders as bold text, not as a code badge with literal asterisks (rq05-1).
const HIGHLIGHT_IN_CODE = new RegExp(
  `\`[ \\t]*(${HIGHLIGHT_START}[^\\n\`]*?${HIGHLIGHT_END})[ \\t]*\``,
  "gi",
);

// U+E000 is a private-use placeholder that keeps emoji ZWJ sequences intact.
const EMOJI_ZWJ = /(\p{Extended_Pictographic}\uFE0F?)\u200D(?=\p{Extended_Pictographic})/gu;
const INVISIBLE_RUN = /[\u200B-\u200D\u2060-\u2064\uFEFF]+/g;
const SENTENCE_END = /[.!?:;,)\]]/;
const WORD_START = /[\p{L}\p{N}[(]/u;

/** Remove zero-width characters, keeping a space where one separated a sentence from the next word. */
function stripInvisible(text: string): string {
  return text
    .replace(EMOJI_ZWJ, "$1\uE000")
    .replace(INVISIBLE_RUN, (run: string, offset: number, all: string) => {
      const prev = all[offset - 1] ?? "";
      const next = all[offset + run.length] ?? "";
      return SENTENCE_END.test(prev) && WORD_START.test(next) ? " " : "";
    })
    .replace(/\uE000/g, "\u200D");
}

/** "ratings. ()" -> "ratings." — empty citation markers left behind by a capture. */
function stripEmptyCitations(text: string): string {
  return text.replace(/([ \t]*)\([ \t]*\)/g, (marker: string, lead: string, offset: number, all: string) => {
    const prev = all[offset - 1] ?? "";
    // "fn()" and "list[0]()" are code, not a citation marker.
    if (!lead && /[\p{L}\p{N}_)\]`]/u.test(prev)) return marker;
    const next = all[offset + marker.length] ?? "";
    if (!prev || prev === "\n" || !next || /\s/.test(next)) return "";
    return lead ? " " : "";
  });
}

function tidyAfterMarker(text: string): string {
  // A removed marker can leave "word ." or doubled spaces mid-line.
  return text.replace(/(\S)[ \t]+([.,;:!?])(?=\s|$)/g, "$1$2").replace(/(\S)[ \t]{2,}(?=\S)/g, "$1 ");
}

/** "Brand[Brand](url)" -> "[Brand](url)": the name printed twice, once as text and once as the link. */
function dedupeLinkLabels(markdown: string): string {
  const link = /\[([^[\]\n]{2,200})\]\(([^()\s]+)\)/g;
  let out = "";
  let last = 0;
  for (let match = link.exec(markdown); match; match = link.exec(markdown)) {
    let before = markdown.slice(last, match.index);
    const label = match[1].trim();
    if (label && before.endsWith(label)) {
      const cut = before.length - label.length;
      const prevChar = before[cut - 1];
      if (cut === 0 || !/[\p{L}\p{N}]/u.test(prevChar)) before = before.slice(0, cut);
    }
    out += before + match[0];
    last = match.index + match[0].length;
  }
  return out + markdown.slice(last);
}

/** "Hunter Douglas IndiaHunter Douglas India" -> "Hunter Douglas India" in plain text. */
function dedupeAdjacentNames(text: string): string {
  return text.replace(/(?<![\p{L}\p{N}])(\p{Lu}[^\n]{3,79}?)\1(?!\p{Ll})/gu, "$1");
}

/**
 * Clean Markdown answer text for display. Highlight markers on one line become
 * bold (Google bolds that phrase); anything else is dropped.
 */
export function cleanAnswerMarkdown(markdown: string | null | undefined): string {
  if (typeof markdown !== "string" || !markdown) return "";
  let text = stripInvisible(markdown);
  const hadMarker = new RegExp(HIGHLIGHT_ANY.source, "i").test(text);
  text = text.replace(HIGHLIGHT_IN_CODE, "$1");
  text = text.replace(HIGHLIGHT_SPAN, (_match: string, inner: string, space: string, offset: number, all: string) => {
    const trimmed = inner.trim();
    const next = all[offset + _match.length] ?? "";
    const gap = /[.,;:!?]/.test(next) ? "" : space;
    if (!trimmed) return gap;
    if (/\*|_/.test(trimmed.charAt(0) + trimmed.charAt(trimmed.length - 1)) || trimmed.includes("**")) return trimmed + gap;
    return `**${trimmed}**${gap}`;
  });
  text = text.replace(HIGHLIGHT_ANY, " ");
  text = dedupeLinkLabels(text);
  text = stripEmptyCitations(text);
  return hadMarker ? tidyAfterMarker(text) : text;
}

/** Clean plain answer text for display: markers stripped, no Markdown added. */
export function cleanAnswerText(value: string | null | undefined): string {
  if (typeof value !== "string" || !value) return "";
  let text = stripInvisible(value);
  const hadMarker = new RegExp(HIGHLIGHT_ANY.source, "i").test(text);
  text = text.replace(HIGHLIGHT_ANY, " ");
  text = dedupeAdjacentNames(text);
  text = stripEmptyCitations(text);
  return hadMarker ? tidyAfterMarker(text) : text;
}

export type AnswerSource = { url: string; domain: string; title: string | null };

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function safeSourceUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * The cited sources of one stored answer, de-duplicated and limited to http(s)
 * URLs. Reads `references` (`{ href | url, title, source | domain }`), then
 * `citations` (plain URLs or objects), then the legacy `aio_references`.
 */
export function answerSources(raw: unknown, limit = Number.POSITIVE_INFINITY): AnswerSource[] {
  if (!raw || typeof raw !== "object") return [];
  const record = raw as Record<string, unknown>;
  const lists = [record.references, record.citations, record.aio_references].filter(Array.isArray) as unknown[][];
  const seen = new Set<string>();
  const sources: AnswerSource[] = [];
  for (const list of lists) {
    for (const entry of list) {
      const item = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
      const url = safeSourceUrl(typeof entry === "string" ? entry : item?.href ?? item?.url);
      if (!url) continue;
      const key = url.replace(/[#?].*$/, "").replace(/\/$/, "").toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const title = typeof item?.title === "string" && item.title.trim() ? cleanAnswerText(item.title.trim()) : null;
      sources.push({ url, domain: hostOf(url), title });
      if (sources.length >= limit) return sources;
    }
  }
  return sources;
}
