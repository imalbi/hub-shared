export type TextLink = { href: string; site: string };

const URL_TEXT = /https?:\/\/[^\s<>"]+/gi;
const PAIRS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** Where the address really ends: sentence punctuation and brackets it never opened belong to the text. */
function urlEnd(found: string): number {
  const count = (char: string) => found.split(char).length - 1;
  const extra = new Map(Object.entries(PAIRS).map(([close, open]) => [close, count(close) - count(open)]));
  let end = found.length;
  for (; end > 0; end--) {
    const char = found.charAt(end - 1);
    const unmatched = extra.get(char) ?? 0;
    if (unmatched > 0) extra.set(char, unmatched - 1);
    else if (!".,;:!?'".includes(char)) break;
  }
  return end;
}

/** The link is named after the host the browser would open, never after anything the mail says. */
function toLink(address: string): TextLink | null {
  // Not `URL.parse`: the deck's old iPhone does not have it.
  try {
    const url = new URL(address);
    return { href: url.href, site: url.hostname.replace(/^www\./, '') };
  } catch {
    return null;
  }
}

export function splitLinks(text: string): (string | TextLink)[] {
  const parts: (string | TextLink)[] = [];
  let copied = 0;
  for (const { 0: found, index } of text.matchAll(URL_TEXT)) {
    const end = urlEnd(found);
    const link = toLink(found.slice(0, end));
    if (!link) continue;
    if (index > copied) parts.push(text.slice(copied, index));
    parts.push(link);
    copied = index + end;
  }
  if (copied < text.length) parts.push(text.slice(copied));
  return parts;
}
