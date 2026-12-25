// The oral exam (plan 279), pure part: which pages can be asked about, in which order, whether a quote is really
// there, and where a session stands.

export const MIN_PAGE_CHARS = 200;
export const MAX_PAGE_CHARS = 6000;
/** A page shorter than this takes the next one of the same file with it. */
const SHORT_PAGE_CHARS = 1200;
/** Non-space characters under which a quote proves nothing. */
export const MIN_QUOTE_CHARS = 20;
const JUST_ASKED_MS = 3 * 24 * 60 * 60 * 1000;

/** The `planId` of an exam on a folder of PDFs instead of a plan's subject; its `subjectId` is `<folder>:<path>`. */
export const EXAM_FOLDER = 'cartella';
/** Files read for one exam on a folder: a course can hold fifty, and each one is read when it starts. */
export const MAX_FOLDER_FILES = 12;

export type ExamFile = { folder: number; path: string; file: string; pages: string[] };
export type ExamPage = { page: number; text: string };
/** One or two consecutive pages of one file: what one question is asked from. */
export type PageGroup = { folder: number; path: string; file: string; pages: ExamPage[] };

export const pageKey = (path: string, page: number) => `${path}#${page}`;

type Material = { folder: number; folderName: string; path: string };

/** The folders that hold PDFs directly, as something to be asked about. */
export function examFolders(materials: readonly Material[]) {
  const folders = new Map<string, { id: string; name: string; files: Material[] }>();
  for (const material of materials) {
    const parts = material.path.split(/[\\/]/).slice(0, -1);
    const id = `${material.folder}:${parts.join('/')}`;
    const known = folders.get(id);
    if (known) known.files.push(material);
    else folders.set(id, { id, name: parts.slice(-2).join(' / ') || material.folderName, files: [material] });
  }
  return [...folders.values()];
}

export const askable = (text: string) => text.replace(/\s+/gu, ' ').trim().length >= MIN_PAGE_CHARS;

export function pageGroups(files: readonly ExamFile[]): PageGroup[] {
  return files.flatMap(({ folder, path, file, pages }) => {
    const usable = pages.flatMap((text, index) =>
      askable(text) ? [{ page: index + 1, text: text.slice(0, MAX_PAGE_CHARS) }] : [],
    );
    const groups: PageGroup[] = [];
    for (let i = 0; i < usable.length; i++) {
      const first = usable[i];
      const next = usable[i + 1];
      const pair = first.text.length < SHORT_PAGE_CHARS && next?.page === first.page + 1;
      groups.push({ folder, path, file, pages: pair ? [first, next] : [first] });
      if (pair) i++;
    }
    return groups;
  });
}

/** 0, n/2, n/4, 3n/4...: any prefix of this order is spread over the whole list. */
function spreadOrder(count: number) {
  const bits = Math.ceil(Math.log2(Math.max(2, count)));
  const reversed = (index: number) => {
    let mirror = 0;
    for (let bit = 0; bit < bits; bit++) mirror = mirror * 2 + ((index >> bit) & 1);
    return mirror;
  };
  return Array.from({ length: count }, (_, index) => index).toSorted((a, b) => reversed(a) - reversed(b));
}

/**
 * Pages just asked go last; among the others those of recently studied steps go first; then the least recently
 * asked, spread over the files and inside each file.
 * `recent` holds `pageKey` values, or a bare path for a step that names the whole file.
 */
export function orderGroups(
  groups: readonly PageGroup[],
  {
    recent = new Set<string>(),
    lastAsked = new Map<string, number>(),
    now = Date.now(),
  }: { recent?: ReadonlySet<string>; lastAsked?: ReadonlyMap<string, number>; now?: number } = {},
): PageGroup[] {
  const byFile = Map.groupBy(groups, (group) => `${group.folder}/${group.path}`);
  const ranked = [...byFile.values()].flatMap((list, fileIndex) =>
    spreadOrder(list.length).map((position, rank) => {
      const group = list[position]!;
      const asked = Math.max(0, ...group.pages.map(({ page }) => lastAsked.get(pageKey(group.path, page)) ?? 0));
      const studied = group.pages.some(({ page }) => recent.has(pageKey(group.path, page)) || recent.has(group.path));
      return {
        group,
        key: [asked && now - asked < JUST_ASKED_MS ? 1 : 0, studied ? 0 : 1, asked, rank * byFile.size + fileIndex],
      };
    }),
  );
  return ranked
    .toSorted((a, b) => a.key.reduce((order, value, index) => order || value - b.key[index]!, 0))
    .map((item) => item.group);
}

/** Two readings of a text, since a hyphen at a line end is either a split word or part of a compound. */
function readings(text: string) {
  const base = text
    .replace(/[\ufb00-\ufb06]/gu, (ligature) => ligature.normalize('NFKC'))
    .replace(/\u00ad/gu, '')
    .replace(/[\u2018\u2019\u201a\u201b\u2032]/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/gu, '"')
    .toLowerCase();
  const compact = (value: string) => value.replace(/\s+/gu, '');
  return [
    compact(base.replace(/(\p{L})[-\u2010][ \t]*\r?\n\s*(?=\p{L})/gu, '$1')),
    compact(base.replace(/\u2010/gu, '-')),
  ];
}

/** True only when the quote is long enough to prove something and is written on this page. */
export function quoteOnPage(quote: string, page: string) {
  const pages = readings(page);
  return readings(quote).some((text) => text.length >= MIN_QUOTE_CHARS && pages.some((body) => body.includes(text)));
}

export const isDontKnow = (answer: string) =>
  /^\s*(?:boh|(?:io )?non (?:lo )?(?:so|ricordo|saprei)|non ne ho (?:idea|la minima idea)|nessuna idea)[\s.!?…]*$/iu.test(
    answer,
  );

/**
 * Where a session stands: a turn waits to be judged, a new main question is due, or every question was asked.
 * A follow-up is a turn of its own and does not count.
 */
export function sessionStep(total: number, turns: readonly { followUp: boolean; judged: boolean }[]) {
  if (turns.some((turn, index) => index === turns.length - 1 && !turn.judged)) return 'answer';
  return turns.filter((turn) => !turn.followUp).length < total ? 'question' : 'done';
}
