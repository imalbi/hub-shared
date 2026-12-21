import assert from 'node:assert/strict';
import test from 'node:test';
import type { InfiniteData } from '@tanstack/react-query';
import {
  isCounts,
  isPages,
  lavoroCountsKey,
  lavoroListKey,
  lavoroListMutationKey,
  lavoroListScope,
  lavoroPageKey,
  optimisticListMutation,
  type CountsData,
  type OptimisticListCache,
  type PageData,
} from './optimistic-list.ts';
import type { PostingRow, RuleRow } from './server.ts';

function makeJob(key: string, overrides: Partial<PostingRow> = {}): PostingRow {
  return {
    key,
    comparisonKey: key,
    title: `Role ${key}`,
    company: 'Acme',
    location: 'Torino',
    site: 'linkedin',
    url: `https://example.com/${key}`,
    applyUrl: null,
    score: 80,
    total: 100,
    reasons: [],
    categories: ['dev'],
    description: null,
    workMode: 'hybrid',
    isRemote: false,
    detailsMissing: false,
    hasCv: false,
    postedAt: null,
    firstSeen: 1000,
    importedAt: null,
    blacklistRule: null,
    archivedAt: null,
    deletedAt: null,
    application: null,
    companyApplications: [],
    opinion: null,
    salary: null,
    experience: null,
    ...overrides,
  };
}

function makeRule(id: number, value: string): RuleRow {
  return {
    id,
    field: 'company',
    matchType: 'equals',
    value,
    note: '',
    enabled: true,
    createdAt: 1000,
  };
}

type Loaded = { pages: InfiniteData<PageData>; counts: CountsData };

function makeLoaded(rows: PostingRow[], rules: RuleRow[] = []): Loaded {
  const page: PageData = {
    rows,
    total: rows.length,
    matching: rows.length,
    nextOffset: null,
    filterCounts: { workModes: {}, sources: {}, categories: {}, locations: {}, companies: {} },
    groupTotals: null,
  };
  return {
    pages: { pages: [page], pageParams: [0] },
    counts: {
      segments: { review: rows.length, archive: 0, blacklisted: 0, trash: 0 },
      pareriMissing: rows.length,
      total: rows.length,
      rules,
    },
  };
}

const reviewState = { segment: 'review', globe: false } as const;
const pagesKey = lavoroPageKey(reviewState);
const countsKey = [...lavoroCountsKey];

function createFakeCache(initial: Loaded) {
  let pages = initial.pages;
  let counts = initial.counts;
  const put = (key: readonly unknown[], data: unknown) => {
    if (isPages(data)) pages = data;
    else if (isCounts(data)) counts = data;
    else assert.fail(`unexpected write to ${JSON.stringify(key)}`);
  };
  let pendingMutations = 0;
  let fetchGeneration = 0;
  let cancelCalls = 0;
  let invalidateCalls = 0;

  const cache: OptimisticListCache = {
    cancelQueries(filters) {
      assert.deepEqual(filters.queryKey, lavoroListKey);
      cancelCalls += 1;
      fetchGeneration += 1;
      return Promise.resolve();
    },
    getQueriesData(filters) {
      const entries: Array<[readonly unknown[], unknown]> = [
        [pagesKey, pages],
        [countsKey, counts],
      ];
      const prefix = JSON.stringify(filters.queryKey).slice(0, -1);
      return entries.filter(([key]) => JSON.stringify(key).startsWith(prefix));
    },
    setQueryData(queryKey, data) {
      put(queryKey, data);
      return data;
    },
    invalidateQueries(filters) {
      assert.deepEqual(filters.queryKey, lavoroListKey);
      invalidateCalls += 1;
      return Promise.resolve();
    },
    isMutating(filters) {
      assert.deepEqual(filters.mutationKey, lavoroListMutationKey);
      return pendingMutations;
    },
  };

  // A read that started before the mutation answers late: the cancel bumps the generation, so its answer is dropped.
  async function startRead(readPromise: Promise<InfiniteData<PageData>>) {
    const gen = fetchGeneration;
    const result = await readPromise;
    if (gen === fetchGeneration) put(pagesKey, result);
  }

  return {
    cache,
    startRead,
    rows: () => pages.pages.flatMap((p) => p.rows),
    page: () => pages.pages[0],
    counts: () => counts,
    getCancelCalls: () => cancelCalls,
    getInvalidateCalls: () => invalidateCalls,
    setPendingMutations: (count: number) => {
      pendingMutations = count;
    },
  };
}

async function runMutation<TVariables, TData>(
  fake: ReturnType<typeof createFakeCache>,
  opts: ReturnType<typeof optimisticListMutation<TVariables, TData>>,
  variables: TVariables,
) {
  fake.setPendingMutations(1);
  const context = await opts.onMutate(variables);
  try {
    const result = await opts.mutationFn(variables);
    opts.onSuccess(result, variables);
    opts.onSettled();
    return result;
  } catch (error) {
    opts.onError(error, variables, context);
    opts.onSettled();
    throw error;
  } finally {
    fake.setPendingMutations(0);
  }
}

const archiveRow = (current: { jobs: PostingRow[]; rules: RuleRow[] }, key: string) => ({
  ...current,
  jobs: current.jobs.map((job) => (job.key === key ? { ...job, archivedAt: 5000 } : job)),
});

void test('optimisticListMutation patches immediately and invalidates on settle', async () => {
  const fake = createFakeCache(makeLoaded([makeJob('a'), makeJob('b')], [makeRule(1, 'Spam')]));
  let mutatedKey: string | null = null;

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (key: string) => {
      mutatedKey = key;
      // The archived row has already left the review page and the counts moved.
      assert.deepEqual(
        fake.rows().map((row) => row.key),
        ['b'],
      );
      return { ok: true };
    },
    patch: archiveRow,
  });

  assert.deepEqual(opts.mutationKey, lavoroListMutationKey);
  assert.deepEqual(opts.scope, lavoroListScope);

  const result = await runMutation(fake, opts, 'a');
  assert.deepEqual(result, { ok: true });
  assert.equal(mutatedKey, 'a');
  assert.deepEqual(
    fake.rows().map((row) => row.key),
    ['b'],
  );
  assert.equal(fake.page()?.total, 1);
  assert.equal(fake.page()?.matching, 1);
  assert.deepEqual(fake.counts().segments, { review: 1, archive: 1, blacklisted: 0, trash: 0 });
  assert.equal(fake.counts().pareriMissing, 1);
  assert.equal(fake.getCancelCalls(), 1);
  assert.equal(fake.getInvalidateCalls(), 1);
});

void test('optimisticListMutation rolls back to snapshot on server error', async () => {
  const fake = createFakeCache(makeLoaded([makeJob('a'), makeJob('b')]));
  let errorSeen: unknown = null;

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => {
      assert.deepEqual(
        fake.rows().map((row) => row.key),
        ['b'],
      );
      throw new Error('server failed');
    },
    patch: archiveRow,
    onError: (err) => {
      errorSeen = err;
    },
  });

  await assert.rejects(() => runMutation(fake, opts, 'a'), /server failed/);
  assert.ok(errorSeen instanceof Error);
  assert.deepEqual(
    fake.rows().map((row) => row.key),
    ['a', 'b'],
  );
  assert.deepEqual(fake.counts().segments, { review: 2, archive: 0, blacklisted: 0, trash: 0 });
  assert.equal(fake.getInvalidateCalls(), 1);
});

void test('optimisticListMutation cancels an in-flight read so a late answer cannot overwrite the patch', async () => {
  const loaded = makeLoaded([makeJob('a')]);
  const fake = createFakeCache(loaded);

  let resolveRead!: (value: InfiniteData<PageData>) => void;
  const inFlight = fake.startRead(
    new Promise<InfiniteData<PageData>>((resolve) => {
      resolveRead = resolve;
    }),
  );

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => ({ ok: true }),
    patch: archiveRow,
  });

  await runMutation(fake, opts, 'a');
  assert.deepEqual(fake.rows(), []);

  // Stale server response from before the mutation arrives late.
  resolveRead(loaded.pages);
  await inFlight;

  assert.deepEqual(fake.rows(), []);
});

void test('optimisticListMutation defers rollback and invalidation while another list mutation is pending', async () => {
  const fake = createFakeCache(makeLoaded([makeJob('a'), makeJob('b')]));

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => ({ ok: true }),
    patch: archiveRow,
  });

  fake.setPendingMutations(2);
  const ctxA = await opts.onMutate('a');
  await opts.onMutate('b');

  // First mutation errors while second is still pending: keep second patch intact and wait to invalidate.
  opts.onError(new Error('first failed'), 'a', ctxA);
  opts.onSettled();
  assert.deepEqual(fake.rows(), []);
  assert.equal(fake.getInvalidateCalls(), 0);

  // Last mutation settles: invalidate to reconcile with server.
  fake.setPendingMutations(1);
  opts.onSettled();
  assert.equal(fake.getInvalidateCalls(), 1);
});
