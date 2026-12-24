// Is what the CV states written in the owner's own material? Dates, numbers, employers and schools block the draft.
// Other terms that come only from the posting are listed for the owner: good CVs reword, so they cannot block.

export type AnchorInput = {
  draftTex: string;
  materialTexts: readonly string[];
  postingText?: string;
  targetCompany?: string;
  targetRole?: string;
};
export type AnchorKind = 'date' | 'number' | 'entity' | 'posting';
export type AnchorIssue = { kind: AnchorKind; value: string; line: number; text: string };
/** `issues` block the draft; `review` is for the owner's eyes. */
export type AnchorResult = { ok: boolean; issues: AnchorIssue[]; review: AnchorIssue[] };
export type PlainLine = { line: number; text: string };

const MONTHS = 'gen|jan feb mar apr mag|may giu|jun lug|jul ago|aug set|sep ott|oct nov dic|dec'
  .split(' ')
  .map((names) => names.split('|'));
const MONTH_YEAR = new RegExp(`\\b(${MONTHS.flat().join('|')})[a-z]*\\.?\\s+((?:19|20)\\d{2})\\b`, 'g');
const NUMERIC_MONTH_YEAR = /\b(0?[1-9]|1[0-2])\/((?:19|20)\d{2})\b/g;
const NUMBER = /\d+(?:[.,:/]\d+)*/g;
const NUMBER_WORDS = 'zero uno due tre quattro cinque sei sette otto nove dieci'.split(' ');
const YEAR = /\b(?:19|20)\d{2}\b/;
/** "Politecnico di Torino", "Istituto Tecnico X" and "Nome Azienda Srl", wherever they stand. */
const ORGANISATIONS = [
  /\b(?:Universit(?:à|a|y)|Politecnico|Istituto|Liceo)(?:\s+(?:di|del|della|of)\b|\s+\p{Lu}[\p{L}']*)+/gu,
  /(?:\p{Lu}[\p{L}&']*\s+)+(?:srl|spa|GmbH|Ltd|Inc)\b/gu,
];

const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[\u2018\u2019]/gu, "'")
    .toLowerCase();

function plain(tex: string) {
  return tex
    .replace(/(?<!\\)%.*$/u, '')
    .replace(/\\href\{[^{}]*\}/gu, '')
    .replace(/\\(?:vspace|hspace|begin|end|includegraphics)\*?(?:\[[^\]]*\])?\{[^{}]*\}/gu, ' ')
    .replace(/\\[`'^"~]\{?([a-z])\}?/giu, '$1')
    .replace(/\\([%&$#_{}])/gu, '$1')
    .replace(/\\(?:[a-z]+\*?|\\)(?:\[[^\]]*\])?/giu, ' ')
    .replace(/[{}$]/gu, '')
    .replace(/\bs\.?\s?r\.?\s?l\b\.?/giu, 'srl')
    .replace(/\bs\.?\s?p\.?\s?a\b\.?/giu, 'spa')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The document's text by line, with the line numbers of the file. */
export function stripLatexLines(tex: string): PlainLine[] {
  const lines = tex.split(/\r?\n/u);
  const begin = lines.findIndex((line) => line.includes('\\begin{document}'));
  return lines.flatMap((raw, index) => {
    const text = index > begin ? plain(raw) : '';
    return text ? [{ line: index + 1, text }] : [];
  });
}

/** Month and year pairs as `2025-8`, and the text without them. */
function dates(folded: string) {
  const found: { key: string; value: string }[] = [];
  const rest = folded
    .replace(MONTH_YEAR, (value, month: string, year: string) => {
      found.push({ key: `${year}-${MONTHS.findIndex((names) => names.includes(month)) + 1}`, value });
      return ' ';
    })
    .replace(NUMERIC_MONTH_YEAR, (value, month: string, year: string) => {
      found.push({ key: `${year}-${Number(month)}`, value });
      return ' ';
    });
  return { found, rest };
}

const number = (raw: string) =>
  raw
    .replace(/[.,](?=\d{3}(?!\d))/gu, '')
    .replace(',', '.')
    .replace(/(\.\d*?)0+$/u, '$1')
    .replace(/\.$/u, '');

/** Capitalised words and names with digits or capitals inside ("Docker", "TypeScript", "S3"). */
const names = (text: string) =>
  (text.match(/[\p{L}\d](?:[\p{L}\d.+#]*[\p{L}\d+#])?/gu) ?? []).filter((word) => /\p{Lu}/u.test(word));
const words = (text: string) => fold(text).match(/[\p{L}\d+#]+/gu) ?? [];

export function checkAnchoring({
  draftTex,
  materialTexts,
  postingText = '',
  targetCompany = '',
  targetRole = '',
}: AnchorInput): AnchorResult {
  const material = materialTexts.flatMap((text) => text.split(/\r?\n/u).map(plain));
  const known = { dates: new Set<string>(), numbers: new Set<string>(), words: new Set(material.flatMap(words)) };
  const lineWords = material.map((line) => new Set(words(line)));
  const phrases = material.map((line) => ` ${words(line).join(' ')} `);
  for (const line of material) {
    const folded = fold(line);
    const { found } = dates(folded);
    for (const { key } of found) known.dates.add(key);
    for (const raw of folded.match(NUMBER) ?? []) known.numbers.add(number(raw));
  }
  for (const [value, word] of NUMBER_WORDS.entries()) if (known.words.has(word)) known.numbers.add(String(value));
  const target = new Set(words(`${targetCompany} ${targetRole}`));
  const posting = new Set(words(postingText));

  const issues: AnchorIssue[] = [];
  const review: AnchorIssue[] = [];
  let afterDate = false;
  for (const { line, text } of stripLatexLines(draftTex)) {
    const add = (list: AnchorIssue[], kind: AnchorKind, value: string) => list.push({ kind, value, line, text });
    const { found, rest } = dates(fold(text));
    for (const { key, value } of found) if (!known.dates.has(key)) add(issues, 'date', value);
    for (const raw of rest.match(NUMBER) ?? [])
      if (!known.numbers.has(number(raw))) add(issues, YEAR.test(raw) ? 'date' : 'number', raw);

    // The line under a dated title names the employer or the school: all its names must stand on one line of the material.
    const dated = YEAR.test(text);
    const employer = afterDate && !dated ? names(text).flatMap(words) : [];
    if (!lineWords.some((set) => employer.every((word) => set.has(word)))) add(issues, 'entity', text);
    for (const value of ORGANISATIONS.flatMap((pattern) => text.match(pattern) ?? []))
      if (!phrases.some((line) => line.includes(` ${words(value).join(' ')} `))) add(issues, 'entity', value);
    afterDate = dated;

    for (const name of new Set(names(text))) {
      const parts = words(name);
      if (parts.some((part) => posting.has(part) && !known.words.has(part) && !target.has(part)))
        add(review, 'posting', name);
    }
  }
  return { ok: issues.length === 0, issues, review };
}
