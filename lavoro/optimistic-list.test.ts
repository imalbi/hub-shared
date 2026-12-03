import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lavoroListKey,
  lavoroListMutationKey,
  lavoroListScope,
  optimisticListMutation,
  type LavoroListData,
  type OptimisticListCache,
} from './optimistic-list.ts';
import type { JobRow, RuleRow } from './server.ts';

function makeJob(key: string, overrides: Partial<JobRow> = {}): JobRow {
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
    descriptionHtml: null,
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

function createFakeCache(initial: LavoroListData | undefined) {
  let data = initial;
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
    getQueryData(queryKey) {
      assert.deepEqual(queryKey, lavoroListKey);
      return data;
    },
    setQueryData(queryKey, updater) {
      assert.deepEqual(queryKey, lavoroListKey);
      data = typeof updater === 'function' ? updater(data) : updater;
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

  async function startRead(readPromise: Promise<LavoroListData>) {
    const gen = fetchGeneration;
    const result = await readPromise;
    if (gen === fetchGeneration) {
      data = result;
    }
  }

  return {
    cache,
    startRead,
    getData: () => data,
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

void test('optimisticListMutation patches immediately and invalidates on settle', async () => {
  const initial: LavoroListData = {
    jobs: [makeJob('a'), makeJob('b')],
    rules: [makeRule(1, 'Spam')],
  };
  const fake = createFakeCache(initial);
  let mutatedKey: string | null = null;

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (key: string) => {
      mutatedKey = key;
      assert.equal(fake.getData()?.jobs[0]?.archivedAt, 5000);
      return { ok: true };
    },
    patch: (current, key) => ({
      ...current,
      jobs: current.jobs.map((job) => (job.key === key ? { ...job, archivedAt: 5000 } : job)),
    }),
  });

  assert.deepEqual(opts.mutationKey, lavoroListMutationKey);
  assert.deepEqual(opts.scope, lavoroListScope);

  const result = await runMutation(fake, opts, 'a');
  assert.deepEqual(result, { ok: true });
  assert.equal(mutatedKey, 'a');
  assert.equal(fake.getData()?.jobs[0]?.archivedAt, 5000);
  assert.equal(fake.getCancelCalls(), 1);
  assert.equal(fake.getInvalidateCalls(), 1);
});

void test('optimisticListMutation rolls back to snapshot on server error', async () => {
  const initial: LavoroListData = {
    jobs: [makeJob('a'), makeJob('b')],
    rules: [],
  };
  const fake = createFakeCache(initial);
  let errorSeen: unknown = null;

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => {
      assert.equal(fake.getData()?.jobs[0]?.archivedAt, 9000);
      throw new Error('server failed');
    },
    patch: (current, key) => ({
      ...current,
      jobs: current.jobs.map((job) => (job.key === key ? { ...job, archivedAt: 9000 } : job)),
    }),
    onError: (err) => {
      errorSeen = err;
    },
  });

  await assert.rejects(() => runMutation(fake, opts, 'a'), /server failed/);
  assert.ok(errorSeen instanceof Error);
  assert.equal(fake.getData()?.jobs[0]?.archivedAt, null);
  assert.equal(fake.getInvalidateCalls(), 1);
});

void test('optimisticListMutation cancels an in-flight read so a late answer cannot overwrite the patch', async () => {
  const initial: LavoroListData = {
    jobs: [makeJob('a')],
    rules: [],
  };
  const fake = createFakeCache(initial);

  let resolveRead!: (value: LavoroListData) => void;
  const inFlight = fake.startRead(
    new Promise<LavoroListData>((resolve) => {
      resolveRead = resolve;
    }),
  );

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => ({ ok: true }),
    patch: (current, key) => ({
      ...current,
      jobs: current.jobs.map((job) => (job.key === key ? { ...job, archivedAt: 7777 } : job)),
    }),
  });

  await runMutation(fake, opts, 'a');
  assert.equal(fake.getData()?.jobs[0]?.archivedAt, 7777);

  // Stale server response from before the mutation arrives late.
  resolveRead({ jobs: [makeJob('a', { archivedAt: null })], rules: [] });
  await inFlight;

  assert.equal(fake.getData()?.jobs[0]?.archivedAt, 7777);
});

void test('optimisticListMutation defers rollback and invalidation while another list mutation is pending', async () => {
  const initial: LavoroListData = {
    jobs: [makeJob('a'), makeJob('b')],
    rules: [],
  };
  const fake = createFakeCache(initial);

  const opts = optimisticListMutation(fake.cache, {
    mutationFn: async (_key: string) => ({ ok: true }),
    patch: (current, key) => ({
      ...current,
      jobs: current.jobs.map((job) => (job.key === key ? { ...job, archivedAt: 1234 } : job)),
    }),
  });

  fake.setPendingMutations(2);
  const ctxA = await opts.onMutate('a');
  await opts.onMutate('b');

  // First mutation errors while second is still pending: keep second patch intact and wait to invalidate.
  opts.onError(new Error('first failed'), 'a', ctxA);
  opts.onSettled();
  assert.equal(fake.getData()?.jobs[1]?.archivedAt, 1234);
  assert.equal(fake.getInvalidateCalls(), 0);

  // Last mutation settles: invalidate to reconcile with server.
  fake.setPendingMutations(1);
  opts.onSettled();
  assert.equal(fake.getInvalidateCalls(), 1);
});
