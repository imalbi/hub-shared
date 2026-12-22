import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush, setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { configSchema } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createCapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { createFakeSource } from './fake-source.ts';
import { silentLog, testProfile } from './harness.ts';
import { collections } from './schema.ts';
import { createLavoroModule } from './server.ts';
import type { SearchInput, SourceContext } from './source.ts';

type RecordedJob = {
  action: string;
  logs: Array<{ message: string; stream?: string }>;
  status?: string;
};

function setup(
  t: TestContext,
  {
    mockTimers = true,
    failedRetryDelayMs = 50,
    onSearch,
  }: {
    mockTimers?: boolean;
    failedRetryDelayMs?: number;
    onSearch?: (input: SearchInput, context: SourceContext) => Promise<{ cards: never[]; error?: Error } | undefined>;
  } = {},
) {
  if (mockTimers) t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const capabilities = createCapabilityRegistry();
  const jobs: RecordedJob[] = [];
  const searched: string[] = [];
  let cancel = () => {};

  const fake = createFakeSource();
  const source = {
    ...fake,
    search: async (input: SearchInput, context: SourceContext) => {
      searched.push(input.query.name);
      const custom = await onSearch?.(input, context);
      if (custom) return custom;
      return fake.search(input, context);
    },
  };

  const profile = testProfile((p) => {
    p.search.queries = ['A', 'B', 'C'].map((name) => ({ name, keywords: name, indeedTerms: [] }));
  });
  profile.parere.auto = false;

  const instance = createLavoroModule({
    sources: [source],
    failedRetryDelayMs,
  }).create({
    trackJob: (action, options) => {
      const entry: RecordedJob = { action, logs: [] };
      jobs.push(entry);
      cancel = options?.onCancel ?? (() => {});
      return {
        id: `job-${jobs.length}`,
        log: (message, stream) => entry.logs.push({ message, stream }),
        finish: (status) => {
          entry.status = status;
        },
      };
    },
    seedSchedule: () => {},
    config: profile,
    db,
    capabilities,
    run: createFakeDesktop(),
    fetch: () => {
      throw new Error('No network expected');
    },
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
  });

  t.after(async () => {
    await instance.close?.();
    db.$client.close();
    coreDb.$client.close();
  });

  const caller = instance.router.createCaller({
    db: coreDb,
    files: createFiles(),
    jobs: createJobRunner(coreDb, streamSpawn, 1),
    config: configSchema.parse({}),
    run: createFakeDesktop(),
    client: { kind: 'loopback' } as const,
    sockets: createDeviceSockets(),
    remoteAddress: '',
    restart: () => false,
  });

  async function settle() {
    for (let i = 0; i < 6; i++) await flush();
  }

  async function tick(ms: number) {
    t.mock.timers.tick(ms);
    await settle();
  }

  return {
    db,
    jobs,
    searched,
    caller,
    cancel: () => cancel(),
    close: instance.close,
    settle,
    tick,
    collectionRows: () => db.select().from(collections).all(),
  };
}

void test('A2: partial raccolta retries only failed searches after delay with aggregate first log line', async (t) => {
  let failB = true;
  const s = setup(t, {
    onSearch: async (input) =>
      input.query.name === 'B' && failB ? { cards: [], error: new Error('HTTP 429') } : undefined,
  });

  await s.caller.raccogli();
  await s.settle();
  assert.deepEqual(s.searched, ['A', 'B', 'C']);
  assert.equal(s.collectionRows().length, 1);
  assert.deepEqual(s.collectionRows()[0]?.failedKeys, ['indeed:B']);

  failB = false;
  s.searched.length = 0;
  await s.tick(49);
  assert.equal(s.collectionRows().length, 1);

  await s.tick(1);
  assert.deepEqual(s.searched, ['B']);
  const rows = s.collectionRows();
  assert.equal(rows.length, 2);
  assert.equal(rows[1]?.kind, 'raccolta');
  assert.equal(rows[1]?.searches, 1);
  assert.deepEqual(rows[1]?.failedKeys, []);
  assert.equal(s.jobs.length, 2);
  assert.equal(s.jobs[1]?.action, 'lavoro.raccogli');
  assert.equal(s.jobs[1]?.logs[0]?.message, 'Ripresa delle ricerche non riuscite');
});

void test('A3: retry run failing again schedules no third run', async (t) => {
  const s = setup(t, {
    onSearch: async (input) => (input.query.name === 'B' ? { cards: [], error: new Error('HTTP 429') } : undefined),
  });

  await s.caller.raccogli();
  await s.settle();
  await s.tick(50);
  assert.equal(s.collectionRows().length, 2);
  assert.deepEqual(s.collectionRows()[1]?.failedKeys, ['indeed:B']);

  await s.tick(500);
  assert.equal(s.collectionRows().length, 2);
  assert.equal(s.jobs.length, 2);
});

void test('A4a: no retry after a done run', async (t) => {
  const s = setup(t);
  await s.caller.raccogli();
  await s.settle();
  await s.tick(500);
  assert.equal(s.collectionRows().length, 1);
  assert.equal(s.collectionRows()[0]?.status, 'done');
  assert.equal(s.jobs.length, 1);
});

void test('A4b: no retry after a cancelled run', async (t) => {
  let release = () => {};
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  const s = setup(t, {
    onSearch: async (input) => {
      if (input.query.name === 'A') await hold;
      return input.query.name === 'B' ? { cards: [], error: new Error('HTTP 429') } : undefined;
    },
  });
  await s.caller.raccogli();
  await s.settle();
  await s.caller.annulla();
  release();
  await s.settle();
  await s.tick(500);
  assert.equal(s.collectionRows().length, 1);
  assert.equal(s.collectionRows()[0]?.status, 'cancelled');
  assert.equal(s.jobs.length, 1);
});

void test('A4c: no retry after a prova with a failing search', async (t) => {
  const s = setup(t, {
    onSearch: async (input) => (input.query.name === 'B' ? { cards: [], error: new Error('HTTP 429') } : undefined),
  });
  await s.caller.prova();
  await s.settle();
  await s.tick(500);
  assert.equal(s.collectionRows().length, 1);
  assert.equal(s.collectionRows()[0]?.kind, 'prova');
  assert.equal(s.jobs.length, 1);
});

void test('A5: manual raccogli before delay clears the pending retry timer', async (t) => {
  let failB = true;
  const s = setup(t, {
    onSearch: async (input) =>
      input.query.name === 'B' && failB ? { cards: [], error: new Error('HTTP 429') } : undefined,
  });

  await s.caller.raccogli();
  await s.settle();
  assert.equal(s.collectionRows().length, 1);

  failB = false;
  await s.tick(20);
  await s.caller.raccogli();
  await s.settle();
  assert.equal(s.collectionRows().length, 2);

  await s.tick(500);
  assert.equal(s.collectionRows().length, 2);
  assert.equal(s.jobs.length, 2);
});

void test('A6: close() before delay cancels pending retry with no open handle', async (t) => {
  const s = setup(t, {
    mockTimers: false,
    failedRetryDelayMs: 40,
    onSearch: async (input) => (input.query.name === 'B' ? { cards: [], error: new Error('HTTP 429') } : undefined),
  });

  await s.caller.raccogli();
  await s.settle();
  assert.equal(s.collectionRows().length, 1);

  await s.close?.();
  await wait(80);
  assert.equal(s.collectionRows().length, 1);
  assert.equal(s.jobs.length, 1);
});

void test('A7: timer firing while a collection is active does nothing and throws no CONFLICT', async (t) => {
  let releaseProva = () => {};
  const holdProva = new Promise<void>((resolve) => {
    releaseProva = resolve;
  });
  let holdA = false;

  const s = setup(t, {
    onSearch: async (input) => {
      if (input.query.name === 'A' && holdA) await holdProva;
      if (!holdA && input.query.name === 'B') return { cards: [], error: new Error('HTTP 429') };
      return undefined;
    },
  });

  await s.caller.raccogli();
  await s.settle();
  assert.equal(s.collectionRows().length, 1);

  holdA = true;
  await s.caller.prova();
  await s.settle();

  await s.tick(60);
  releaseProva();
  await s.settle();
  await s.tick(500);

  assert.equal(s.collectionRows().length, 2);
  assert.equal(s.jobs.length, 2);
});
