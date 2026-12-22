/**
 * Customer-facing names for agent formats and channels. The API stores slugs
 * (`linkedin_post`, `website`); every screen shows these labels instead.
 */
import { FORMATS } from "../../shared/content/agents/formats.js";
import { CHANNELS } from "../../shared/content/agents/model.js";

export const CHANNEL_LABELS = {
  website: "Website",
  blog: "Blog",
  linkedin: "LinkedIn",
  x: "X",
  newsletter: "Newsletter",
  other: "Other",
};

/** Channel options in the stored order, as { value, label }. */
export const CHANNEL_OPTIONS = CHANNELS.map((value) => ({ value, label: CHANNEL_LABELS[value] || humanize(value) }));

function humanize(slug) {
  const text = String(slug || "").replace(/[_-]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "";
}

export function formatLabel(format) {
  return FORMATS[format]?.label || humanize(format);
}

export function channelLabel(channel) {
  return CHANNEL_LABELS[channel] || humanize(channel);
}

/** "LinkedIn post · LinkedIn": the format and where it goes, without slugs. */
export function agentSummary(agent) {
  return [formatLabel(agent?.format), channelLabel(agent?.channel)].filter(Boolean).join(" · ");
}
