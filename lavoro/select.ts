import { matchRule } from './blacklist.ts';
import { computeFilterCounts, matchesFilters, type FilterCounts, type LavoroFilters } from './filters.ts';
import { matchesAdvancedSearch, matchesFreeSearch, parseFreeSearch, type AdvancedSearch } from './search.ts';
import type { Posting, RuleRow } from './server.ts';
import { groupJobs, sortJobs, type PostingGroup, type PostingGroupId, type SortOption } from './sort.ts';
import { tabOf } from './tabs.ts';

export type Segment = 'review' | 'archive' | 'blacklisted' | 'trash';

/** What the Ricerca page reads from the URL (and the open Possibilità groups), all that decides which rows show. */
export type SelectState = {
  segment: Segment;
  globe: boolean;
  rule?: number | undefined;
  q: string;
  advanced?: AdvancedSearch | undefined;
  filters: LavoroFilters;
  sort: SortOption;
  /** Groups the owner opened; only Fuori starts closed, so only its presence changes the rows. */
  openGroups: readonly PostingGroupId[];
};

export type Selection<T extends Posting = Posting> = {
  segmentCounts: Record<Segment, number>;
  pareriMissing: number;
  filterCounts: FilterCounts;
  sorted: T[];
  groups: PostingGroup<T>[] | null;
  visible: T[];
};

/** The fields a blacklist rule can read. */
export function ruleView(job: Posting) {
  return {
    company: job.company,
    title: job.title,
    description: job.description,
    location: job.location,
    site: job.site,
    work_mode: job.workMode,
    key: job.key,
  };
}

export function computeSegmentCounts(allJobs: readonly Posting[], rules: readonly RuleRow[]): Record<Segment, number> {
  const counts: Record<Segment, number> = { review: 0, archive: 0, blacklisted: 0, trash: 0 };
  for (const job of allJobs) {
    const seg = tabOf(job, undefined, rules);
    if (seg === 'review' || seg === 'archive' || seg === 'blacklisted' || seg === 'trash') counts[seg] += 1;
  }
  return counts;
}

export function countPareriMissing(allJobs: readonly Posting[], rules: readonly RuleRow[]): number {
  return allJobs.filter((job) => tabOf(job, undefined, rules) === 'review' && (!job.opinion || job.opinion.outdated))
    .length;
}

export function selectSegmentJobs<T extends Posting>(
  allJobs: readonly T[],
  rules: readonly RuleRow[],
  isGlobe: boolean,
  currentSegment: Segment,
  ruleParam: number | undefined,
): T[] {
  if (isGlobe) return [...allJobs];
  const filtered = allJobs.filter((job) => tabOf(job, undefined, rules) === currentSegment);
  if (currentSegment === 'blacklisted' && ruleParam !== undefined) {
    const activeRule = rules.find((r) => r.id === ruleParam);
    return filtered.filter((job) => {
      if (job.blacklistRule === ruleParam) return true;
      if (!activeRule) return false;
      return matchRule(activeRule, ruleView(job));
    });
  }
  return filtered;
}

/** The whole Ricerca pipeline: segment, search, filters, sort, Possibilità groups. Pure, so server and tests share it. */
export function selectPostings<T extends Posting>(
  allJobs: readonly T[],
  rules: readonly RuleRow[],
  state: SelectState,
  now: number,
): Selection<T> {
  const segmentCounts = computeSegmentCounts(allJobs, rules);
  const pareriMissing = countPareriMissing(allJobs, rules);

  const segmentJobs = selectSegmentJobs(allJobs, rules, state.globe, state.segment, state.rule);

  const parsedSearch = parseFreeSearch(state.q);
  const searched = segmentJobs.filter(
    (job) => matchesFreeSearch(job, parsedSearch) && matchesAdvancedSearch(job, state.advanced),
  );

  // Filter counts ignore their own filter, so they come from the searched rows, before the filters apply.
  const filterCounts = computeFilterCounts(searched, state.filters, now);
  const filtered = searched.filter((job) => matchesFilters(job, state.filters, now));
  const sorted = sortJobs(filtered, state.sort);

  const groups = state.sort === 'opinion' && state.segment === 'review' ? groupJobs(sorted) : null;
  const visible = groups
    ? groups.filter((g) => g.id !== 'fuori' || state.openGroups.includes(g.id)).flatMap((g) => g.jobs)
    : sorted;

  return { segmentCounts, pareriMissing, filterCounts, sorted, groups, visible };
}
