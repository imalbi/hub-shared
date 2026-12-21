import type { InfiniteData } from '@tanstack/react-query';
import type { FilterCounts } from './filters.ts';
import type { Segment } from './select.ts';
import type { PostingRow, RuleRow } from './server.ts';
import { tabOf } from './tabs.ts';

/** One page of the Ricerca list, as the `page` query returns it. */
export type PageData = {
  rows: PostingRow[];
  total: number;
  matching: number;
  nextOffset: number | null;
  filterCounts: FilterCounts;
  groupTotals: Record<string, number> | null;
};

/** The `counts` query: every segment's size and the rules, whatever the page shows. */
export type CountsData = {
  segments: Record<Segment, number>;
  pareriMissing: number;
  total: number;
  rules: RuleRow[];
};

/** What a mutation patch sees: the rows loaded so far (every page of one query) and the rules. */
export type LavoroListData = {
  jobs: PostingRow[];
  rules: RuleRow[];
};

// Every Ricerca query lives under this prefix, so one invalidation refreshes pages, counts and open details.
export const lavoroListKey = ['lavoro', 'list'] as const;
export const lavoroListMutationKey = ['lavoro', 'list'] as const;
export const lavoroListScope = { id: 'lavoro-list' } as const;
export const lavoroCountsKey = [...lavoroListKey, 'counts'] as const;
export const lavoroPageRootKey = [...lavoroListKey, 'page'] as const;
export const lavoroPageKey = (state: object) => [...lavoroPageRootKey, state] as const;
export const lavoroDetailKey = (key: string) => [...lavoroListKey, 'detail', key] as const;
export const lavoroDetailRootKey = [...lavoroListKey, 'detail'] as const;
export const lavoroApplicationsKey = [...lavoroListKey, 'applications'] as const;
export const lavoroStatsRowsKey = [...lavoroListKey, 'stats-rows'] as const;
export const lavoroRulesInfoKey = [...lavoroListKey, 'rules-info'] as const;

export type OptimisticListCache = {
  cancelQueries(filters: { queryKey: readonly unknown[] }): Promise<void>;
  getQueriesData(filters: { queryKey: readonly unknown[] }): Array<[readonly unknown[], unknown]>;
  setQueryData(queryKey: readonly unknown[], data: unknown): unknown;
  invalidateQueries(filters: { queryKey: readonly unknown[] }): Promise<void>;
  isMutating(filters: { mutationKey: readonly unknown[] }): number;
};

type Snapshot = Array<[readonly unknown[], unknown]>;

export type OptimisticListContext = {
  previous: Snapshot;
};

const segments: readonly string[] = ['review', 'archive', 'blacklisted', 'trash'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSegment(value: unknown): value is Segment {
  return typeof value === 'string' && segments.includes(value);
}

// The cache holds other shapes under the same prefix (details): these guards pick out the two this file patches.
export function isPages(data: unknown): data is InfiniteData<PageData> {
  return isRecord(data) && Array.isArray(data.pages) && Array.isArray(data.pageParams);
}

export function isCounts(data: unknown): data is CountsData {
  return isRecord(data) && isRecord(data.segments) && Array.isArray(data.rules);
}

function isDetail(data: unknown): data is { job: PostingRow } {
  return isRecord(data) && isRecord(data.job);
}

function isApplications(data: unknown): data is { jobs: PostingRow[] } {
  return isRecord(data) && Array.isArray(data.jobs);
}

function viewOf(queryKey: readonly unknown[]): { segment: Segment; globe: boolean } | null {
  const state = queryKey[3];
  if (!isRecord(state) || !isSegment(state.segment)) return null;
  return { segment: state.segment, globe: state.globe === true };
}

const groupOf = (row: PostingRow) => row.opinion?.possibility ?? 'senza';
const lacksOpinion = (row: PostingRow) => !row.opinion || row.opinion.outdated;

/**
 * Applies one list patch to every loaded page query and to the counts. A row the patch moves out of a query's segment
 * leaves its pages, and the totals follow. Rows that are not loaded are untouched: the invalidation on settle
 * reconciles the rest. Returns what it replaced, so an error can put it back.
 */
export function patchLoadedLists<TVariables>(
  cache: OptimisticListCache,
  patch: (current: LavoroListData, variables: TVariables) => LavoroListData,
  variables: TVariables,
): Snapshot {
  const snapshot: Snapshot = [];
  let counts: [readonly unknown[], CountsData] | undefined;
  for (const [key, data] of cache.getQueriesData({ queryKey: lavoroCountsKey })) {
    if (isCounts(data)) counts = [key, data];
  }
  const pageQueries: Array<{
    key: readonly unknown[];
    data: InfiniteData<PageData>;
    view: { segment: Segment; globe: boolean };
  }> = [];
  for (const [key, data] of cache.getQueriesData({ queryKey: lavoroPageRootKey })) {
    const view = viewOf(key);
    if (isPages(data) && view) pageQueries.push({ key, data, view });
  }
  // Open details and the Candidature list keep their own copy of a row: patch it the same way.
  for (const [key, data] of cache.getQueriesData({ queryKey: lavoroDetailRootKey })) {
    if (!isDetail(data)) continue;
    const [job] = patch({ jobs: [data.job], rules: counts?.[1].rules ?? [] }, variables).jobs;
    snapshot.push([key, data]);
    cache.setQueryData(key, { ...data, job: job ?? data.job });
  }
  for (const [key, data] of cache.getQueriesData({ queryKey: lavoroApplicationsKey })) {
    if (!isApplications(data)) continue;
    const jobs = patch({ jobs: data.jobs, rules: counts?.[1].rules ?? [] }, variables).jobs.filter(
      (job) => job.application !== null,
    );
    snapshot.push([key, data]);
    cache.setQueryData(key, { ...data, jobs });
  }
  if (!counts && pageQueries.length === 0) return snapshot;

  const rulesBefore = counts?.[1].rules ?? [];
  const rulesAfter = patch({ jobs: [], rules: rulesBefore }, variables).rules;
  const before = new Map<string, PostingRow>();
  const after = new Map<string, PostingRow>();

  for (const { key, data, view } of pageQueries) {
    const loaded = data.pages.flatMap((page) => page.rows);
    const patched = new Map(patch({ jobs: loaded, rules: rulesBefore }, variables).jobs.map((job) => [job.key, job]));
    for (const row of loaded) {
      if (before.has(row.key)) continue;
      before.set(row.key, row);
      const next = patched.get(row.key);
      if (next) after.set(row.key, next);
    }
    const staysHere = (row: PostingRow) => view.globe || tabOf(row, undefined, rulesAfter) === view.segment;
    let dropped = 0;
    const droppedGroups = new Map<string, number>();
    const rowsPerPage = data.pages.map((page) =>
      page.rows.flatMap((row) => {
        const next = patched.get(row.key);
        if (next && staysHere(next)) return [next];
        dropped += 1;
        droppedGroups.set(groupOf(row), (droppedGroups.get(groupOf(row)) ?? 0) + 1);
        return [];
      }),
    );
    const pages = data.pages.map((page, index) => ({
      ...page,
      rows: rowsPerPage[index] ?? [],
      total: Math.max(0, page.total - dropped),
      matching: Math.max(0, page.matching - dropped),
      groupTotals: page.groupTotals
        ? Object.fromEntries(
            Object.entries(page.groupTotals).map(([id, count]) => [
              id,
              Math.max(0, count - (droppedGroups.get(id) ?? 0)),
            ]),
          )
        : null,
    }));
    snapshot.push([key, data]);
    cache.setQueryData(key, { ...data, pages });
  }

  if (counts) {
    const [key, data] = counts;
    const next: CountsData = { ...data, segments: { ...data.segments }, rules: rulesAfter };
    for (const [rowKey, row] of before) {
      const moved = after.get(rowKey);
      const from = tabOf(row, undefined, rulesBefore);
      const to = moved ? tabOf(moved, undefined, rulesAfter) : null;
      if (isSegment(from)) next.segments[from] -= 1;
      if (isSegment(to)) next.segments[to] += 1;
      if (from === 'review' && lacksOpinion(row)) next.pareriMissing -= 1;
      if (moved && to === 'review' && lacksOpinion(moved)) next.pareriMissing += 1;
      if (!moved) next.total -= 1;
    }
    snapshot.push([key, data]);
    cache.setQueryData(key, next);
  }
  return snapshot;
}

/**
 * Shared mutation options for optimistic patches against the `['lavoro', 'list']` queries:
 * cancels in-flight reads, snapshots and patches every loaded page and the counts, rolls back on error,
 * and invalidates the list once the last queued list mutation settles.
 */
export function optimisticListMutation<TVariables, TData>(
  queryClient: OptimisticListCache,
  options: {
    mutationFn: (variables: TVariables) => Promise<TData>;
    patch: (current: LavoroListData, variables: TVariables) => LavoroListData;
    onSuccess?: (data: TData, variables: TVariables) => void;
    onError?: (error: unknown, variables: TVariables) => void;
  },
) {
  return {
    mutationKey: lavoroListMutationKey,
    scope: lavoroListScope,
    mutationFn: options.mutationFn,
    async onMutate(variables: TVariables): Promise<OptimisticListContext> {
      await queryClient.cancelQueries({ queryKey: lavoroListKey });
      return { previous: patchLoadedLists(queryClient, options.patch, variables) };
    },
    onSuccess(data: TData, variables: TVariables) {
      options.onSuccess?.(data, variables);
    },
    onError(error: unknown, variables: TVariables, context: OptimisticListContext | undefined) {
      if (context && queryClient.isMutating({ mutationKey: lavoroListMutationKey }) <= 1) {
        for (const [key, data] of context.previous) queryClient.setQueryData(key, data);
      }
      options.onError?.(error, variables);
    },
    onSettled() {
      if (queryClient.isMutating({ mutationKey: lavoroListMutationKey }) <= 1) {
        void queryClient.invalidateQueries({ queryKey: lavoroListKey });
      }
    },
  };
}
