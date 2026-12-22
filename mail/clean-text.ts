import { parseHTML } from 'linkedom';

// Some senders' text parts carry entities, style sheets and tag attributes. This cleans what is shown, never links,
// and keeps the text whenever it could be meant. Every step is linear: a body can be megabytes of hostile input.

const ENTITY = /&(?:#\d{1,7}|#[xX][\da-fA-F]{1,6}|[a-zA-Z][a-zA-Z\d]{1,31});/g;
const ATTRIBUTES =
  /(?:(?:["'] ?\/?>?)? ?\b(?:style|class|width|height|target|align|valign|border)="[^"<>\n]{0,2000}")+["']?(?: ?\/?>)?/g;
const PLACEHOLDER = /(?<![\w\]])(?:\[(?:image|cid):[^[\]\n]{0,300}\]|\[(?:image|img|immagine)\])/gi;
const DECLARATION = /^\s*-{0,2}[a-z][a-z-]{0,40}\s*:/i;
const MAX_SELECTOR = 300;
// A selector part without `.#:[*` must be a tag mail templates style, so a sentence before a `{` is not one.
const SELECTOR_PART =
  /^(?:.*[.#:[*].*|[>+~]|html|body|table|tbody|thead|tr|td|th|div|p|a|span|img|h[1-6]|ul|ol|li|font|center|strong|b|em|i|u|sup|sub|button|blockquote|pre)$/i;

// The HTML parser already installed knows the whole entity table; one parse for all the distinct ones.
function decodeEntities(text: string): string {
  const found = [...new Set(text.match(ENTITY))];
  if (found.length === 0) return text;
  const { document } = parseHTML(
    `<!doctype html><html><body>${found.map((entity) => `<i>${entity}</i>`).join('')}</body></html>`,
  );
  const decoded = new Map<string, string>();
  [...document.querySelectorAll('i')].forEach((node, index) => {
    const entity = found[index] ?? '';
    const value = node.textContent ?? '';
    // `&notit;` decodes to its legacy prefix and keeps the tail: not an entity, so it stays. The rest are the
    // parser's answers for a code point that does not exist.
    const partial = value.endsWith(';') && entity !== '&semi;';
    if (!partial && value !== '\uFFFD' && !value.includes('\0')) decoded.set(entity, value);
  });
  return text.replace(ENTITY, (entity) => decoded.get(entity) ?? entity);
}

/** Attribute text is a leak only right after a URL, or on its own line after the closing quote of one. */
function dropLeakedAttributes(text: string): string {
  return text.replace(ATTRIBUTES, (match: string, offset: number) => {
    const before = text.slice(Math.max(0, offset - 4000), offset);
    const token = before.slice(Math.max(before.lastIndexOf(' '), before.lastIndexOf('\n')) + 1);
    const orphan = /^["']/.test(match) && (offset === 0 || text[offset - 1] === '\n');
    return orphan || /^[<([]?https?:\/\//i.test(token) ? '' : match;
  });
}

function isStyleRule(selector: string, body: string): boolean {
  return (
    selector.length <= MAX_SELECTOR && body.split(';').every((part) => part.trim() === '' || DECLARATION.test(part))
  );
}

function isCss(prelude: string, body: string): boolean {
  if (/^@(media|supports)\b/i.test(prelude)) {
    const rules = body.split('}');
    return (
      rules.pop()?.trim() === '' &&
      rules.every((rule) => {
        const [selector, declarations, ...rest] = rule.split('{');
        return declarations !== undefined && rest.length === 0 && isStyleRule(selector ?? '', declarations);
      })
    );
  }
  if (/^@font-face$/i.test(prelude)) return isStyleRule(prelude, body);
  const selector = prelude.split(/[\s,]+/).every((part) => SELECTOR_PART.test(part));
  return selector && isStyleRule(prelude, body);
}

/** Closing brace of every opening one, found in one pass. */
function bracePairs(text: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const open: number[] = [];
  for (const { 0: brace, index } of text.matchAll(/[{}]/g)) {
    if (brace === '{') open.push(index);
    else {
      const start = open.pop();
      if (start !== undefined) pairs.set(start, index);
    }
  }
  return pairs;
}

/**
 * Drops runs of CSS rules that start on their own line and look like a mail's style sheet (an `@media` or
 * `@font-face`, or two `!important`). A run introduced by a colon is someone showing code, so it stays.
 */
function dropStyleSheets(text: string): string {
  const pairs = bracePairs(text);
  if (pairs.size === 0) return text;
  const opens = [...pairs.keys()].toSorted((a, b) => a - b);
  const space = /(?:\s|<!--|-->)*/y;
  let commentsClosed = true;
  const skip = (from: number): number => {
    let next = from;
    for (;;) {
      space.lastIndex = next;
      next += space.exec(text)?.[0].length ?? 0;
      if (!commentsClosed || !text.startsWith('/*', next)) return next;
      const close = text.indexOf('*/', next + 2);
      commentsClosed = close !== -1;
      if (!commentsClosed) return next;
      next = close + 2;
    }
  };
  let cursor = 0;
  /** End of the CSS rule starting at `from`, or -1. `from` only grows, so the braces are walked once. */
  const ruleEnd = (from: number): number => {
    while ((opens[cursor] ?? Infinity) < from) cursor++;
    const open = opens[cursor];
    if (open === undefined || open - from > MAX_SELECTOR) return -1;
    const close = pairs.get(open) ?? open;
    const prelude = text.slice(from, open).trim();
    return !prelude.includes('}') && isCss(prelude, text.slice(open + 1, close)) ? close + 1 : -1;
  };

  let result = '';
  let copied = 0;
  let line = 0;
  let previous = '';
  while (line < text.length) {
    let end = line;
    let markers = 0;
    let atRule = false;
    const first = skip(line);
    for (let from = first, next = ruleEnd(from); next !== -1; from = skip(next), next = ruleEnd(from)) {
      const rule = text.slice(from, next);
      markers += rule.split('!important').length - 1;
      atRule ||= /^@(media|font-face)\b/i.test(rule);
      end = next;
    }
    if (end > line && (atRule || markers >= 2) && !previous.endsWith(':')) {
      result += text.slice(copied, line);
      copied = end;
    }
    // Blank lines and comments already skipped are not scanned again from each of their lines.
    const newline = text.indexOf('\n', Math.max(end, first));
    const stop = newline === -1 ? text.length : newline;
    previous = text.slice(line, stop).trim().split('\n').at(-1) || previous;
    line = stop + 1;
  }
  return result + text.slice(copied);
}

/** The text of a message as it is read. */
export function cleanText(text: string): string {
  const spaced = decodeEntities(text.replace(/\r/g, ''))
    .replace(/[ \t\f\v\u00a0]+/g, ' ')
    // Layout cells and preview padding leave lines of invisible characters only.
    .replace(/^(?:[ \u00ad\u200b-\u200d\u2060\ufeff]|\u034f)+$/gm, '')
    .replace(/ ?\n ?/g, '\n');
  return dropStyleSheets(dropLeakedAttributes(spaced).replace(PLACEHOLDER, ''))
    .replace(/ {2,}/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
