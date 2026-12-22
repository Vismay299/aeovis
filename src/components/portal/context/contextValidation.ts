// Client-side checks for the Competitors and Key pages forms, so obviously
// malformed input ("not a domain!!!", "javascript:alert(1)") is caught before
// it reaches the server. They mirror the server's normalizers
// (src/server/projectContext/normalize.ts), which stay the authority.

const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const HTTP_SCHEME = /^https?:\/\//i;
const HOST_WITH_PORT = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+:\d+(?:[/?#]|$)/i;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const TLD = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** True for a public-looking hostname such as "example.com" or "shop.example.co.uk". */
export function isHostname(host: string): boolean {
  const value = host.toLowerCase();
  if (value.length > 253 || IPV4.test(value) || value.includes(":")) return false;
  const labels = value.split(".");
  if (labels.length < 2) return false;
  const tld = labels[labels.length - 1];
  return labels.every((label) => LABEL.test(label)) && TLD.test(tld);
}

// Accept http(s) URLs and scheme-less "host/path" input; anything with another
// scheme (javascript:, data:, ftp:// …) is refused.
function parseWebAddress(raw: string): URL | null {
  const input = raw.trim();
  if (!input || /\s/.test(input)) return null;
  const isHttp = HTTP_SCHEME.test(input);
  // "example.com:8080/x" is a host with a port, not a scheme.
  if (!isHttp && SCHEME.test(input) && !HOST_WITH_PORT.test(input)) return null;
  const withScheme = isHttp ? input : `https://${input}`;
  try {
    const url = new URL(withScheme);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

/** Error message for a competitor domain, or null when it looks valid. */
export function competitorDomainError(raw: string): string | null {
  if (!raw.trim()) return null;
  const url = parseWebAddress(raw);
  const host = url?.hostname.replace(/^www\./, "") ?? "";
  if (!url || !isHostname(host)) {
    return "Enter a website domain, like competitor.com.";
  }
  return null;
}

/** Error message for a key page address, or null when it looks valid. */
export function keyPageUrlError(raw: string): string | null {
  const input = raw.trim();
  if (!input) return null;
  if (input.startsWith("/")) {
    return "Include the site's domain, like example.com/pricing.";
  }
  const url = parseWebAddress(input);
  if (!url || !isHostname(url.hostname.replace(/^www\./, ""))) {
    return "Enter a page address, like example.com/pricing or https://example.com/pricing.";
  }
  return null;
}
