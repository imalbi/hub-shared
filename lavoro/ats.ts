import { DOMParser, parseHTML } from 'linkedom';
import { z } from '../../apps/server/src/core/module.ts';
import { cleanHtml } from './clean-html.ts';
import type { Profile } from './config.ts';
import { publicSourceUrl, sourceRequest } from './source-request.ts';
import type { Card, SearchResult, Source } from './source.ts';
import type { WorkMode } from './work-mode.ts';

export type AtsBoard = NonNullable<Profile['search']['ats']>['boards'][number];

const greenhouseSchema = z.object({
  jobs: z.array(
    z.object({
      title: z.string().min(1),
      absolute_url: z.string().min(1),
      location: z.object({ name: z.string().nullable().optional() }).nullable().optional(),
      content: z.string().nullable().optional(),
      first_published: z.string().nullable().optional(),
      updated_at: z.string().nullable().optional(),
    }),
  ),
});

const leverSchema = z.array(
  z.object({
    text: z.string().min(1),
    hostedUrl: z.string().min(1),
    applyUrl: z.string().nullable().optional(),
    categories: z
      .object({
        location: z.string().nullable().optional(),
        allLocations: z.array(z.string()).nullable().optional(),
      })
      .nullable()
      .optional(),
    workplaceType: z.string().nullable().optional(),
    createdAt: z.number().nullable().optional(),
    description: z.string().nullable().optional(),
    descriptionPlain: z.string().nullable().optional(),
    lists: z
      .array(z.object({ text: z.string().optional(), content: z.string().optional() }))
      .nullable()
      .optional(),
    additional: z.string().nullable().optional(),
    additionalPlain: z.string().nullable().optional(),
  }),
);

const ashbySchema = z.object({
  jobs: z.array(
    z.object({
      title: z.string().min(1),
      jobUrl: z.string().min(1),
      applyUrl: z.string().nullable().optional(),
      location: z.string().nullable().optional(),
      secondaryLocations: z
        .array(z.object({ location: z.string().optional() }))
        .nullable()
        .optional(),
      isRemote: z.boolean().nullable().optional(),
      workplaceType: z.string().nullable().optional(),
      isListed: z.boolean().nullable().optional(),
      publishedAt: z.string().nullable().optional(),
      descriptionHtml: z.string().nullable().optional(),
      descriptionPlain: z.string().nullable().optional(),
    }),
  ),
});

export function atsBoardUrl(board: AtsBoard): string {
  switch (board.provider) {
    case 'greenhouse':
      return `https://boards-api.greenhouse.io/v1/boards/${board.slug}/jobs?content=true`;
    case 'lever':
      return `https://api.lever.co/v0/postings/${board.slug}?mode=json`;
    case 'ashby':
      return `https://api.ashbyhq.com/posting-api/job-board/${board.slug}`;
    case 'teamtailor':
      return board.host ? `https://${board.host}/jobs.rss` : `https://${board.slug}.teamtailor.com/jobs.rss`;
  }
}

export function mapWorkMode(raw: string | null | undefined, isRemote?: boolean | null): WorkMode | undefined {
  const value = raw?.trim().toLowerCase() ?? '';
  if (value === 'remote' || value === 'fully') return 'remote';
  if (value === 'hybrid') return 'hybrid';
  if (value === 'onsite' || value === 'on-site' || value === 'on_site' || value === 'none') {
    return isRemote === true ? 'remote' : 'onsite';
  }
  return isRemote === true ? 'remote' : undefined;
}

export function isRemoteCard(card: Pick<Card, 'declaredMode' | 'remote' | 'location'>): boolean {
  return card.declaredMode === 'remote' || card.remote === true || /\b(remote|remoto|anywhere)\b/iu.test(card.location);
}

function parseDate(value: string | number | null | undefined): Date | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function escapeHtml(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

function decodeEncodedHtml(document: Document, raw: string): string {
  if (!/<[a-z]/iu.test(raw) && /&lt;[a-z]/iu.test(raw)) {
    const holder = document.createElement('div');
    holder.innerHTML = raw;
    return holder.textContent ?? '';
  }
  return raw;
}

function optionalPublicUrl(raw: string | null | undefined, baseUrl: string): string | undefined {
  if (!raw?.trim()) return undefined;
  try {
    return publicSourceUrl(raw.trim(), baseUrl);
  } catch {
    return undefined;
  }
}

function descriptionFields(document: Document, rawHtml: string) {
  const cleaned = cleanHtml(document, rawHtml);
  return cleaned.text ? { description: cleaned.text, descriptionHtml: cleaned.html } : { detailsMissing: true };
}

export function readGreenhouse(body: string, board: AtsBoard, boardUrl: string): Card[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('ats: greenhouse payload is not JSON');
  }
  const result = greenhouseSchema.safeParse(parsed);
  if (!result.success) throw new Error('ats: greenhouse layout changed');
  const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
  return result.data.jobs.map((job) => {
    const raw = decodeEncodedHtml(cleaner, job.content ?? '');
    const postedAt = parseDate(job.first_published ?? job.updated_at);
    return {
      url: publicSourceUrl(job.absolute_url, boardUrl),
      title: job.title.trim(),
      company: board.company,
      location: job.location?.name?.trim() ?? '',
      site: 'ats',
      ...descriptionFields(cleaner, raw),
      ...(postedAt ? { postedAt } : {}),
    };
  });
}

export function readLever(body: string, board: AtsBoard, boardUrl: string): Card[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('ats: lever payload is not JSON');
  }
  const result = leverSchema.safeParse(parsed);
  if (!result.success) throw new Error('ats: lever layout changed');
  const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
  return result.data.map((job) => {
    const sections: string[] = [];
    if (job.description?.trim()) sections.push(job.description);
    else if (job.descriptionPlain?.trim()) sections.push(`<p>${escapeHtml(job.descriptionPlain)}</p>`);
    for (const list of job.lists ?? []) {
      const heading = list.text?.trim() ? `<h3>${escapeHtml(list.text.trim())}</h3>` : '';
      const content = list.content?.trim() ? `<ul>${list.content}</ul>` : '';
      if (heading || content) sections.push(`${heading}${content}`);
    }
    if (job.additional?.trim()) sections.push(job.additional);
    else if (job.additionalPlain?.trim()) sections.push(`<p>${escapeHtml(job.additionalPlain)}</p>`);
    const declaredMode = mapWorkMode(job.workplaceType);
    const postedAt = parseDate(job.createdAt);
    const applyUrl = optionalPublicUrl(job.applyUrl, boardUrl);
    const location = job.categories?.location?.trim() || job.categories?.allLocations?.filter(Boolean).join(', ') || '';
    return {
      url: publicSourceUrl(job.hostedUrl, boardUrl),
      ...(applyUrl ? { applyUrl } : {}),
      title: job.text.trim(),
      company: board.company,
      location,
      site: 'ats',
      ...(declaredMode ? { declaredMode } : {}),
      ...(declaredMode === 'remote' ? { remote: true } : {}),
      ...descriptionFields(cleaner, sections.join('\n')),
      ...(postedAt ? { postedAt } : {}),
    };
  });
}

export function readAshby(body: string, board: AtsBoard, boardUrl: string): Card[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    throw new Error('ats: ashby payload is not JSON');
  }
  const result = ashbySchema.safeParse(parsed);
  if (!result.success) throw new Error('ats: ashby layout changed');
  const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
  return result.data.jobs
    .filter((job) => job.isListed !== false)
    .map((job) => {
      const raw = job.descriptionHtml?.trim()
        ? job.descriptionHtml
        : job.descriptionPlain?.trim()
          ? `<p>${escapeHtml(job.descriptionPlain)}</p>`
          : '';
      const declaredMode = mapWorkMode(job.workplaceType, job.isRemote);
      const postedAt = parseDate(job.publishedAt);
      const applyUrl = optionalPublicUrl(job.applyUrl, boardUrl);
      const location =
        job.location?.trim() ||
        job.secondaryLocations
          ?.map((s) => s.location?.trim())
          .filter(Boolean)
          .join(', ') ||
        '';
      return {
        url: publicSourceUrl(job.jobUrl, boardUrl),
        ...(applyUrl ? { applyUrl } : {}),
        title: job.title.trim(),
        company: board.company,
        location,
        site: 'ats',
        ...(declaredMode ? { declaredMode } : {}),
        ...(declaredMode === 'remote' || job.isRemote === true ? { remote: true } : {}),
        ...descriptionFields(cleaner, raw),
        ...(postedAt ? { postedAt } : {}),
      };
    });
}

function xmlLocalName(element: Element): string {
  return element.localName.split(':').at(-1) ?? element.localName;
}

function childByLocalName(parent: Element, name: string): Element | undefined {
  for (const child of parent.children) {
    if (xmlLocalName(child) === name) return child;
  }
  return undefined;
}

function teamtailorLocation(item: Element): string {
  const parts: string[] = [];
  for (const node of item.querySelectorAll('*')) {
    if (xmlLocalName(node) !== 'location') continue;
    const city = childByLocalName(node, 'city')?.textContent?.trim();
    const country = childByLocalName(node, 'country')?.textContent?.trim();
    const name = childByLocalName(node, 'name')?.textContent?.trim();
    const text = [city, country].filter(Boolean).join(', ') || name || '';
    if (text && !parts.includes(text)) parts.push(text);
  }
  return parts.join(' / ');
}

export function readTeamtailor(xml: string, board: AtsBoard, boardUrl: string): Card[] {
  const document = new DOMParser().parseFromString(xml, 'text/xml');
  const root = document.documentElement;
  if (!root || root.localName !== 'rss' || !root.querySelector('channel') || !/<\/rss\s*>\s*$/u.test(xml.trim())) {
    throw new Error('ats: teamtailor layout changed');
  }
  const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
  return [...root.querySelectorAll('item')].map((item) => {
    const title = item.querySelector('title')?.textContent?.trim();
    const link = item.querySelector('link')?.textContent?.trim();
    if (!title || !link) throw new Error('ats: invalid teamtailor entry');
    const declaredMode = mapWorkMode(item.querySelector('remoteStatus')?.textContent);
    const postedAt = parseDate(item.querySelector('pubDate')?.textContent?.trim());
    return {
      url: publicSourceUrl(link, boardUrl),
      title,
      company: board.company,
      location: teamtailorLocation(item),
      site: 'ats',
      ...(declaredMode ? { declaredMode } : {}),
      ...(declaredMode === 'remote' ? { remote: true } : {}),
      ...descriptionFields(cleaner, item.querySelector('description')?.textContent ?? ''),
      ...(postedAt ? { postedAt } : {}),
    };
  });
}

export function readAtsBoard(body: string, board: AtsBoard, boardUrl: string): Card[] {
  let cards: Card[];
  switch (board.provider) {
    case 'greenhouse':
      cards = readGreenhouse(body, board, boardUrl);
      break;
    case 'lever':
      cards = readLever(body, board, boardUrl);
      break;
    case 'ashby':
      cards = readAshby(body, board, boardUrl);
      break;
    case 'teamtailor':
      cards = readTeamtailor(body, board, boardUrl);
      break;
  }
  return board.remoteOnly === true ? cards.filter(isRemoteCard) : cards;
}

export function createAtsSource(): Source {
  return {
    name: 'ats',
    kind: 'list',
    async search(_input, context): Promise<SearchResult> {
      const settings = context.limits.ats;
      if (!settings) throw new Error('search.ats is required');
      const request = sourceRequest('ats', context);
      const cards: Card[] = [];
      const seen = new Set<string>();
      let error: Error | undefined;
      for (const board of settings.boards) {
        const boardUrl = atsBoardUrl(board);
        try {
          const body = await request(boardUrl);
          for (const card of readAtsBoard(body, board, boardUrl)) {
            if (seen.has(card.url)) continue;
            seen.add(card.url);
            cards.push(card);
          }
        } catch (caught) {
          if (context.signal.aborted) return { cards };
          const current =
            caught instanceof Error && caught.message.startsWith('ats: ') ? caught : new Error('ats: invalid board');
          error ??= current;
          context.log.warn(
            { provider: board.provider, board: board.slug, message: current.message },
            'ATS board failed',
          );
        }
      }
      return { cards, complete: !error, ...(error ? { error } : {}) };
    },
  };
}
