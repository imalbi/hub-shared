import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { configSchema } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import {
  createCapabilityRegistry,
  type NewMailEvent,
  type SeedScheduleSpec,
} from '../../apps/server/src/core/module.ts';
import { listActions } from '../../apps/server/src/core/registry.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { silentLog, testProfile } from './harness.ts';
import { createLavoroModule } from './server.ts';

function setup(t: TestContext, auto = true) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const capabilities = createCapabilityRegistry();
  const listeners = new Set<(event: NewMailEvent) => void>();
  const checks: string[] = [];
  const tracked: string[] = [];
  const seeded: Array<{ action: string; spec: SeedScheduleSpec }> = [];
  let active = 0;
  let maxActive = 0;
  let hold: Promise<void> | undefined;
  let cancel = () => {};
  capabilities.register('mail', {
    accounts: () => [{ account: 'work', label: 'Work' }],
    onNewMail(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    async listThreadEntries(account) {
      checks.push(account);
      maxActive = Math.max(maxActive, ++active);
      await hold;
      active--;
      return { entries: [], truncated: false };
    },
    readMessageText: () => Promise.resolve(null),
    threadOf: () => null,
  });
  capabilities.register('llm', {
    lanes: () => ({ local: true, cloud: true }),
    chat: async () => {
      throw new Error('No model call expected when mail listing is empty');
    },
    chatStream: async () => {
      throw new Error('No model call expected');
    },
  });
  const profile = testProfile();
  profile.mailCheck = { ...profile.mailCheck, auto, accounts: ['work'] };
  const instance = createLavoroModule({ mailEventDebounceMs: 50 }).create({
    trackJob: (action, options) => {
      tracked.push(action);
      cancel = options?.onCancel ?? (() => {});
      return { id: 'fixture-job', log: () => {}, finish: () => {} };
    },
    seedSchedule: (action, spec) => {
      seeded.push({ action, spec });
    },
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
  const emit = (account = 'work') => {
    for (const listener of listeners) listener({ account, messageIds: ['new'] });
  };
  async function tick(ms: number) {
    t.mock.timers.tick(ms);
    await flush();
  }
  const context = {
    db: coreDb,
    files: createFiles(),
    jobs: createJobRunner(coreDb, streamSpawn, 1),
    config: configSchema.parse({}),
    run: createFakeDesktop(),
    client: { kind: 'loopback' } as const,
    sockets: createDeviceSockets(),
    remoteAddress: '',
    restart: () => false,
  };
  const caller = instance.router.createCaller(context);
  return {
    checks,
    tracked,
    seeded,
    router: instance.router,
    runManual: () => caller.mailCheck.run(),
    runScheduled: () => instance.router.createCaller({ ...context, scheduled: true }).mailCheck.run(),
    cancel: () => cancel(),
    listeners,
    emit,
    tick,
    close: instance.close,
    maxActive: () => maxActive,
    hold: (pending: Promise<void> | undefined) => {
      hold = pending;
    },
  };
}

void test('configured account bursts trigger one trailing debounced check; other accounts do nothing', async (t) => {
  const s = setup(t);
  s.emit('other');
  await s.tick(50);
  assert.deepEqual(s.checks, []);
  s.emit();
  await s.tick(30);
  s.emit();
  await s.tick(30);
  s.emit();
  await s.tick(49);
  assert.deepEqual(s.checks, []);
  await s.tick(1);
  assert.deepEqual(s.checks, ['work']);
});

void test('events during a running check schedule exactly one follow-up without concurrency', async (t) => {
  const s = setup(t);
  let release = () => {};
  s.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  s.emit();
  await s.tick(50);
  assert.equal(s.checks.length, 1);
  s.emit();
  s.emit();
  s.emit();
  await s.tick(50);
  assert.equal(s.checks.length, 1);
  s.hold(undefined);
  release();
  await flush();
  await s.tick(50);
  assert.equal(s.checks.length, 2);
  assert.equal(s.maxActive(), 1);
  await s.tick(100);
  assert.equal(s.checks.length, 2);
});

void test('close unsubscribes, clears debounce and fallback timers, and suppresses pending rechecks', async (t) => {
  const s = setup(t);
  let release = () => {};
  s.hold(
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  s.emit();
  await s.tick(50);
  s.emit();
  await s.tick(50);
  s.emit();
  const closing = s.close?.();
  release();
  await closing;
  assert.equal(s.listeners.size, 0);
  s.emit();
  await s.tick(1_800_000);
  assert.equal(s.checks.length, 1);
});

void test('A4: automatic mail checks seed an every-30 schedule once instead of polling timers', async (t) => {
  const s = setup(t);
  assert.deepEqual(s.seeded, [
    { action: 'lavoro.raccogli', spec: { kind: 'daily', time: '03:00' } },
    { action: 'lavoro.recap', spec: { kind: 'every', minutes: 60 } },
    { action: 'lavoro.interviewPack', spec: { kind: 'daily', time: '18:00' } },
    { action: 'lavoro.mailCheck.run', spec: { kind: 'every', minutes: 30 } },
  ]);
  await s.tick(30_000);
  await s.tick(1_800_000);
  assert.deepEqual(s.checks, []);

  const actions = listActions(s.router);
  assert.equal(actions.find((action) => action.path === 'raccogli')?.schedulable, true);
  assert.equal(actions.find((action) => action.path === 'mailCheck.run')?.schedulable, true);
});

void test('A4: automatic checks disabled means no event subscription or schedule seed', async (t) => {
  const s = setup(t, false);
  assert.equal(s.listeners.size, 0);
  assert.deepEqual(s.seeded, [
    { action: 'lavoro.raccogli', spec: { kind: 'daily', time: '03:00' } },
    { action: 'lavoro.recap', spec: { kind: 'every', minutes: 60 } },
    { action: 'lavoro.interviewPack', spec: { kind: 'daily', time: '18:00' } },
  ]);
  s.emit();
  await s.tick(1_800_000);
  assert.deepEqual(s.checks, []);
});

for (const elapsed of [0, 50]) {
  void test(`cancel clears both pending debounce and coalesced mail recheck (${elapsed}ms)`, async (t) => {
    const s = setup(t);
    let release = () => {};
    s.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    assert.deepEqual(await s.runManual(), { started: true });
    await flush();
    s.emit();
    await s.tick(elapsed);
    s.cancel();
    await flush();
    s.hold(undefined);
    release();
    await flush();
    await s.tick(100);
    assert.equal(s.checks.length, 1);
  });
}

void test('only owner-started mail checks become core Jobs', async (t) => {
  const s = setup(t);
  s.emit();
  await s.tick(50);
  assert.equal(s.checks.length, 1);
  assert.deepEqual(s.tracked, []);
  assert.deepEqual(await s.runManual(), { started: true });
  await flush();
  assert.equal(s.checks.length, 2);
  assert.deepEqual(s.tracked, ['lavoro.mailCheck.run']);
  assert.deepEqual(await s.runScheduled(), { started: true });
  await flush();
  assert.equal(s.checks.length, 3);
  assert.deepEqual(s.tracked, ['lavoro.mailCheck.run'], 'the every-30 schedule would fill the 100-row Job history');
});
