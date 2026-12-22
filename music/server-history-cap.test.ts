import assert from 'node:assert/strict';
import { test } from 'node:test';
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
import { history } from './schema.ts';
import { createMusicModule } from './server.ts';
import { wiring } from './test-wiring.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));
const noop = () => undefined;
const silentLog = {
  level: 'info',
  fatal: noop,
  error: noop,
  warn: noop,
  info: noop,
  debug: noop,
  trace: noop,
  silent: noop,
  child: () => silentLog,
};

function setup(t: { after: (fn: () => void | Promise<void>) => void }) {
  const db = openDatabase(':memory:', migrations);
  const coreDb = openDb(':memory:');
  const queries: string[] = [];
  const original = db.$client.prepare.bind(db.$client);
  Object.defineProperty(db.$client, 'prepare', {
    configurable: true,
    value: (sql: string) => {
      queries.push(sql);
      return original(sql);
    },
  });
  const mod = createMusicModule(wiring);
  const created = mod.create({
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.reject(new Error('no network')),
    log: silentLog,
    config: undefined,
    capabilities: createCapabilityRegistry(),
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
  });
  t.after(async () => {
    await Promise.resolve(created.close?.());
    db.$client.close();
    coreDb.$client.close();
  });
  const caller = created.router.createCaller({
    db: coreDb,
    files: createFiles(),
    jobs: createJobRunner(coreDb, streamSpawn, 1),
    config: configSchema.parse({}),
    run: createFakeDesktop(),
    client: { kind: 'loopback' } as const,
    sockets: createDeviceSockets(),
    remoteAddress: '127.0.0.1',
    restart: () => false,
  });
  return { db, caller, queries };
}

void test('music recordPlayed prunes history to the newest 2000 rows', async (t) => {
  const { db, caller } = setup(t);
  const rows = Array.from({ length: 2005 }, (_, i) => ({
    id: `trk${String(i).padStart(8, '0')}`,
    title: `Song ${i}`,
    artist: 'Artist',
    cover: null,
    playedAt: 1_000_000 + i,
  }));
  db.insert(history).values(rows).run();
  await caller.recordPlayed({
    id: 'trk99999999',
    title: 'Newest',
    artist: 'Artist',
    cover: null,
    playedAt: 2_000_000,
  });
  const left = db.select().from(history).all();
  assert.equal(left.length, 2000);
});

void test('music suggestions reads only the newest 500 history rows', async (t) => {
  const { db, caller, queries } = setup(t);
  db.insert(history).values({ id: 'trk00000001', title: 'Song', artist: 'Artist', cover: null, playedAt: 1_000 }).run();
  queries.length = 0;
  await caller.suggestions();
  const historySql = queries
    .filter((sql) => sql.toLowerCase().includes('history'))
    .join('\n')
    .toLowerCase();
  assert.match(historySql, /limit/);
  assert.match(historySql, /order by/);
});
