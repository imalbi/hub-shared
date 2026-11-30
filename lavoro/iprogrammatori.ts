import { DOMParser, parseHTML } from 'linkedom';
import { cleanHtml } from './clean-html.ts';
import { publicSourceUrl, sourceRequest } from './source-request.ts';
import type { WorkMode } from './work-mode.ts';
import type { Card, SearchResult, Source } from './source.ts';

export const IPROGRAMMATORI_FEED_URL = 'https://www.iprogrammatori.it/rss/offerte-di-lavoro.xml';
export const IPROGRAMMATORI_PAGE_SIZE = 20;

export type IprogrammatoriFeedEntry = {
  card: Card;
  categories: string[];
};

function childTextByLocalName(parent: Element, name: string): string {
  for (const child of parent.children) {
    if ((child.localName.split(':').at(-1) ?? child.localName) === name) return child.textContent?.trim() ?? '';
  }
  return '';
}

function parseDate(value: string): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

export function readIprogrammatoriDetail(html: string): {
  text: string;
  html: string;
  location?: string;
  declaredMode?: WorkMode;
} {
  const document = parseHTML(html).document;
  const container = document.querySelector('main, article, [role="main"], .job-description, #content') ?? document.body;
  let location: string | undefined;
  let declaredMode: WorkMode | undefined;
  for (const term of document.querySelectorAll('dt')) {
    const value = term.nextElementSibling;
    if (value?.localName !== 'dd') continue;
    const label = term.textContent?.trim() ?? '';
    const text = value.textContent?.trim() ?? '';
    if (label.toLowerCase() === 'luogo lavoro') location = text;
    if (label.toLowerCase() === 'modalità di lavoro') {
      if (/remoto/i.test(text)) declaredMode = 'remote';
      else if (/ibrido|smart working/i.test(text)) declaredMode = 'hybrid';
      else if (/in sede/i.test(text)) declaredMode = 'onsite';
    }
    const paragraph = document.createElement('p');
    paragraph.textContent = `${label}: ${text}`;
    term.replaceWith(paragraph);
    value.remove();
  }
  const requirements = document.querySelector('section[aria-labelledby="requirements-skills-title"]');
  const extra = requirements && !container?.contains(requirements) ? requirements.outerHTML : '';
  return {
    ...cleanHtml(
      parseHTML('<!doctype html><html><body></body></html>').document,
      (container?.innerHTML ?? html) + extra,
    ),
    ...(location ? { location } : {}),
    ...(declaredMode ? { declaredMode } : {}),
  };
}

export function readIprogrammatoriFeed(xml: string, feedUrl = IPROGRAMMATORI_FEED_URL): IprogrammatoriFeedEntry[] {
  const document = new DOMParser().parseFromString(xml, 'text/xml');
  const root = document.documentElement;
  if (!root || root.localName !== 'rss' || !root.querySelector('channel') || !/<\/rss\s*>\s*$/u.test(xml.trim())) {
    throw new Error('iprogrammatori: the feed layout changed');
  }
  const cleaner = parseHTML('<!doctype html><html><body></body></html>').document;
  return [...root.querySelectorAll('item')].map((item) => {
    const title = item.querySelector('title')?.textContent?.trim();
    const link = item.querySelector('link')?.textContent?.trim();
    if (!title || !link) throw new Error('iprogrammatori: invalid feed entry');
    const company = childTextByLocalName(item, 'creator') || 'iProgrammatori';
    const categories = [...item.querySelectorAll('category')]
      .map((node) => node.textContent?.trim() ?? '')
      .filter(Boolean);
    const location = item.querySelector('location')?.textContent?.trim() ?? '';
    const rawDescription = item.querySelector('description')?.textContent ?? '';
    const cleaned = cleanHtml(cleaner, rawDescription);
    const postedAt = parseDate(item.querySelector('pubDate')?.textContent?.trim() ?? '');
    return {
      categories,
      card: {
        url: publicSourceUrl(link, feedUrl),
        title,
        company,
        location,
        site: 'iprogrammatori',
        ...(cleaned.text ? { description: cleaned.text, descriptionHtml: cleaned.html } : { detailsMissing: true }),
        ...(postedAt ? { postedAt } : {}),
      },
    };
  });
}

function matchesFilter(
  entry: IprogrammatoriFeedEntry,
  categories?: readonly string[],
  regions?: readonly string[],
): boolean {
  if (categories?.length) {
    const entryCats = entry.categories.map((c) => c.toLowerCase());
    if (!categories.some((wanted) => entryCats.some((actual) => actual.includes(wanted.toLowerCase())))) {
      return false;
    }
  }
  if (regions?.length) {
    const haystack = `${entry.card.location} ${entry.card.title} ${entry.card.description ?? ''}`.toLowerCase();
    if (!regions.some((region) => haystack.includes(region.toLowerCase()))) return false;
  }
  return true;
}

export function createIprogrammatoriSource(): Source {
  return {
    name: 'iprogrammatori',
    kind: 'list',
    async search(_input, context): Promise<SearchResult> {
      const settings = context.limits.iprogrammatori;
      if (!settings) throw new Error('search.iprogrammatori is required');
      const request = sourceRequest('iprogrammatori', context);
      try {
        const xml = await request(IPROGRAMMATORI_FEED_URL);
        const filtered = readIprogrammatoriFeed(xml).filter((entry) =>
          matchesFilter(entry, settings.categories, settings.regions),
        );
        const cap = settings.maxPages * IPROGRAMMATORI_PAGE_SIZE;
        const capped = filtered.length > cap;
        const cards: Card[] = [];
        const seen = new Set<string>();
        for (const entry of filtered.slice(0, cap)) {
          const card = { ...entry.card };
          if (seen.has(card.url)) continue;
          seen.add(card.url);
          if (!context.isKnown(card.url)) {
            try {
              const detail = readIprogrammatoriDetail(await request(card.url));
              if (detail.text) {
                card.location = detail.location ?? card.location;
                if (detail.declaredMode) card.declaredMode = detail.declaredMode;
                card.description = detail.text;
                card.descriptionHtml = detail.html;
                delete card.detailsMissing;
              } else {
                card.detailsMissing = true;
              }
            } catch (caught) {
              if (context.signal.aborted) return { cards };
              context.log.warn(caught instanceof Error ? caught.message : 'iprogrammatori: detail failed');
              card.detailsMissing = true;
            }
          }
          cards.push(card);
        }
        return { cards, complete: !capped };
      } catch (caught) {
        if (context.signal.aborted) return { cards: [] };
        const error =
          caught instanceof Error && caught.message.startsWith('iprogrammatori: ')
            ? caught
            : new Error('iprogrammatori: invalid feed');
        context.log.warn(error.message);
        return { cards: [], complete: false, error };
      }
    },
  };
}
