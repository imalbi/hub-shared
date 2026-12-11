import { createHash } from 'node:crypto';
import type { ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { copy } from './copy.ts';
import { possibilityOf } from './opinion-prompt.ts';
import type { JobRow, RuleRow } from './server.ts';
import { sortJobs } from './sort.ts';
import { tabOf } from './tabs.ts';

const DAY_MS = 86_400_000;
const SCOUT_SUMMARY_MAX = 600;

export const SCOUT_MAX_ITEMS = 5;
export const SCOUT_LINK = '/desk/ricerca?tab=annunci&segment=review';

function truncateSummary(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= SCOUT_SUMMARY_MAX) return trimmed;
  return `${trimmed.slice(0, SCOUT_SUMMARY_MAX - 1).trimEnd()}…`;
}

/** Selects up to 5 recent high-possibility review postings ordered by Interesse for the automatic Pareri inbox row. */
export function buildScoutInboxEntry(
  jobs: readonly JobRow[],
  rules: readonly RuleRow[],
  now: number,
): ModuleInboxWriteInput | null {
  const eligible = jobs.filter(
    (row) =>
      tabOf(row, undefined, rules) === 'review' &&
      row.firstSeen >= now - DAY_MS &&
      row.firstSeen <= now &&
      row.opinion !== null &&
      possibilityOf(row.opinion) === 'alta',
  );
  if (eligible.length === 0) return null;

  // Key order seeds ties deterministically before sorting by Interesse (`total`) descending.
  const selected = sortJobs(
    eligible.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)),
    'score',
  ).slice(0, SCOUT_MAX_ITEMS);

  const summary = truncateSummary(selected.map((job) => copy.scout.item(job.company, job.title)).join('\n'));
  const digest = createHash('sha256')
    .update(
      selected
        .map((job) => job.key)
        .toSorted()
        .join('\n'),
    )
    .digest('hex')
    .slice(0, 24);

  return {
    title: copy.scout.title(selected.length),
    summary,
    link: SCOUT_LINK,
    dedupeKey: `scout:${digest}`,
  };
}
