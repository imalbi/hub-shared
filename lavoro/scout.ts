import { INBOX_SUMMARY_MAX } from '../../apps/server/src/core/inbox.ts';
import { localDay, type BriefHours, type ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { copy } from './copy.ts';
import { possibilityOf } from './opinion-prompt.ts';
import { briefHourOf } from './recap.ts';
import type { JobRow, RuleRow } from './server.ts';
import { sortJobs } from './sort.ts';
import { tabOf } from './tabs.ts';

export const SCOUT_MAX_ITEMS = 5;
export const SCOUT_LINK = '/desk/ricerca?tab=annunci&segment=review';

const cleanLine = (value: string) => value.replace(/\s+/g, ' ').trim();

function briefTime(day: Date, briefHours?: BriefHours): number {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), briefHourOf(day, briefHours)).getTime();
}

function itemLines(job: JobRow): string[] {
  const place = cleanLine(job.location.split(',')[0] ?? '');
  const head = [cleanLine(job.title), [cleanLine(job.company), place].filter(Boolean).join(', ')].filter(Boolean);
  // The place is on the line above already.
  const reason = job.opinion?.fit?.map(cleanLine).find((text) => text && !/^sede\b/i.test(text));
  return reason ? [...head, reason] : head;
}

/**
 * The morning message with the best new postings: those first seen between yesterday's Brief hour and today's, so each
 * one belongs to exactly one day. The key is the day, so later calls of the same day write nothing.
 */
export function buildScoutInboxEntry(
  jobs: readonly JobRow[],
  rules: readonly RuleRow[],
  now: number,
  briefHours?: BriefHours,
): ModuleInboxWriteInput | null {
  const today = new Date(now);
  const to = briefTime(today, briefHours);
  const from = briefTime(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1), briefHours);
  const eligible = jobs.filter(
    (row) =>
      tabOf(row, undefined, rules) === 'review' &&
      row.firstSeen >= from &&
      row.firstSeen < to &&
      row.opinion !== null &&
      possibilityOf(row.opinion) === 'alta',
  );
  if (eligible.length === 0) return null;

  // Key order seeds ties deterministically before sorting by Interesse (`total`) descending.
  const items = sortJobs(
    eligible.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    'score',
  )
    .slice(0, SCOUT_MAX_ITEMS)
    .map(itemLines);
  const title = copy.scout.title(eligible.length);
  const write = () => {
    const rest = eligible.length - items.length;
    return [`${title}.`, ...items.map((lines) => lines.join('\n')), ...(rest > 0 ? [copy.scout.more(rest)] : [])].join(
      '\n\n',
    );
  };
  // Too long: whole reasons go first, from the last posting up, then whole postings. No sentence is cut.
  for (let i = items.length - 1; i >= 0 && write().length > INBOX_SUMMARY_MAX; i--)
    items[i] = items[i]?.slice(0, 2) ?? [];
  while (items.length > 1 && write().length > INBOX_SUMMARY_MAX) items.pop();

  return { title, summary: write(), link: SCOUT_LINK, dedupeKey: `scout:${localDay(today)}` };
}
