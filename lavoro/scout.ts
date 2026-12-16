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

function cleanLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function sentence(value: string): string {
  if (!value) return '';
  return /[.!?…]$/.test(value) ? value : `${value}.`;
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  if (max <= 1) return value.slice(0, max);
  return `${value.slice(0, max - 1).trimEnd()}…`;
}

function formatScoutDetail(fit: string | undefined, contro: string | undefined, maxLen?: number): string | null {
  const fitRaw = cleanLine(fit ?? '');
  const controRaw = cleanLine(contro ?? '');
  if (!fitRaw && !controRaw) return null;
  const fitFull = fitRaw ? copy.scout.fit(sentence(fitRaw)) : '';
  const controFull = controRaw ? copy.scout.contro(sentence(controRaw)) : '';
  const full = [fitFull, controFull].filter(Boolean).join(' ');
  if (maxLen === undefined || full.length <= maxLen) return full;
  if (!fitFull || !controFull) return clip(full, maxLen);

  const budget = maxLen - 1;
  const half = Math.floor(budget / 2);
  let fitPart: string;
  let controPart: string;
  if (fitFull.length <= half) {
    fitPart = fitFull;
    controPart = clip(controFull, budget - fitPart.length);
  } else if (controFull.length <= budget - half) {
    controPart = controFull;
    fitPart = clip(fitFull, budget - controPart.length);
  } else {
    fitPart = clip(fitFull, half);
    controPart = clip(controFull, budget - fitPart.length);
  }
  return `${fitPart} ${controPart}`;
}

function formatScoutItem(job: JobRow, maxLen?: number): string {
  const header = copy.scout.item(cleanLine(job.company), cleanLine(job.title));
  const fit = job.opinion?.fit?.[0];
  const contro = job.opinion?.contro?.[0];
  const detail = formatScoutDetail(fit, contro);
  const full = detail ? `${header}\n${detail}` : header;
  if (maxLen === undefined || full.length <= maxLen) return full;
  if (!detail) return clip(header, maxLen);

  const headerBudget = Math.min(header.length, Math.max(12, Math.floor(maxLen * 0.45)));
  const trimmedHeader = clip(header, headerBudget);
  const detailBudget = maxLen - trimmedHeader.length - 1;
  if (detailBudget < 8) return clip(header, maxLen);
  const trimmedDetail = formatScoutDetail(fit, contro, detailBudget);
  return trimmedDetail ? `${trimmedHeader}\n${trimmedDetail}` : trimmedHeader;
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

  const untrimmed = selected.map((job) => formatScoutItem(job)).join('\n');
  const summary =
    untrimmed.length <= SCOUT_SUMMARY_MAX
      ? untrimmed
      : truncateSummary(
          selected
            .map((job) =>
              formatScoutItem(job, Math.floor((SCOUT_SUMMARY_MAX - (selected.length - 1)) / selected.length)),
            )
            .join('\n'),
        );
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
