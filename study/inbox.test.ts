import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createInbox, listInbox } from './inbox.ts';
import { createLiveHub } from '../../apps/server/src/core/live.ts';

void test('inbox keeps invalid entries and last read across denied reads and watcher failures', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'study-inbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'in-arrivo'));
  await writeFile(join(root, 'in-arrivo', 'broken.json'), '{');
  let denied = false;
  let watchFails = false;
  let clock = 10000;
  let attempts = 0;
  let closed = 0;
  let events = new EventEmitter();
  let notifications = 0;
  const inbox = createInbox(
    root,
    () => {
      notifications++;
    },
    {
      now: () => clock,
      list: (path) => {
        if (denied) return Promise.reject(new Error(`EACCES ${root} secret detail`));
        return listInbox(path);
      },
      watch: () => {
        attempts++;
        if (watchFails) throw new Error(`watch failed ${root}`);
        events = new EventEmitter();
        return {
          on: events.on.bind(events),
          close: () => {
            closed++;
          },
        };
      },
    },
  );
  t.after(() => inbox.close());
  const initial = await inbox.read();
  assert.equal(initial.available, true);
  assert.equal(initial.entries[0]?.valid, false);
  assert.equal(initial.entries[0]?.issues[0]?.message, 'Unable to read plan');
  denied = true;
  const failed = await inbox.read();
  assert.equal(failed.available, false);
  assert.equal(failed.error, 'directory');
  assert.equal(failed.lastSuccess, initial.lastSuccess);
  assert.deepEqual(failed.entries, initial.entries);
  assert.ok(!JSON.stringify(failed).includes(root));
  denied = false;
  watchFails = true;
  assert.equal((await inbox.read(true)).error, 'watcher');
  const before = attempts;
  await inbox.read();
  assert.equal(attempts, before);
  clock += 5000;
  watchFails = false;
  assert.equal((await inbox.read()).available, true);
  assert.equal(attempts, before + 1);
  events.emit('error', new Error(`private ${root}`));
  assert.equal(notifications, 1);
  assert.equal((await inbox.read()).error, 'watcher');
  assert.equal((await inbox.read(true)).available, true);
  assert.ok(closed >= 2);
  await inbox.close();
  const stopped = attempts;
  await inbox.read(true);
  assert.equal(attempts, stopped);
});

void test('live inbox publishes failure and explicit recovery; disabled configuration never reads', async (t) => {
  const disabled = createInbox('', () => {
    throw new Error('unexpected notification');
  });
  assert.deepEqual(await disabled.read(true), { available: false, lastSuccess: null, error: 'disabled', entries: [] });
  await disabled.close();
  const root = await mkdtemp(join(tmpdir(), 'study-inbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let fail = true;
  const inbox = createInbox(root, () => void live.notify(), {
    list: () => (fail ? Promise.reject(new Error('fixture denied')) : Promise.resolve([])),
    watch: () => ({ on: () => {}, close: () => {} }),
  });
  const live = createLiveHub(() => inbox.read(), null);
  const abort = new AbortController();
  const stream = live.subscribe(abort.signal);
  t.after(async () => {
    abort.abort();
    await inbox.close();
  });
  const unavailable = (await stream.next()).value;
  assert.equal(unavailable?.available, false);
  assert.equal(unavailable?.error, 'directory');
  assert.equal(unavailable?.lastSuccess, null);
  assert.deepEqual(unavailable?.entries, []);
  fail = false;
  await inbox.read(true);
  const next = stream.next();
  await live.notify();
  assert.equal((await next).value?.available, true);
  await stream.return();
});

void test('close during a pending read cannot install a late watcher', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'study-inbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let release: (entries: Awaited<ReturnType<typeof listInbox>>) => void = () => {};
  const promise = new Promise<Awaited<ReturnType<typeof listInbox>>>((resolve) => {
    release = resolve;
  });
  let signalStarted = () => {};
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  let attempts = 0;
  const inbox = createInbox(root, () => {}, {
    list: () => {
      signalStarted();
      return promise;
    },
    watch: () => {
      attempts++;
      return { on: () => {}, close: () => {} };
    },
  });
  const read = inbox.read();
  await started;
  const closing = inbox.close();
  release([]);
  await Promise.all([read, closing]);
  assert.equal(attempts, 0);
});

void test('watcher error during a held read cannot publish stale success', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'study-inbox-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const events = new EventEmitter();
  let hold = false;
  let release = () => {};
  let signalStarted = () => {};
  const started = new Promise<void>((resolve) => {
    signalStarted = resolve;
  });
  const inbox = createInbox(root, () => {}, {
    list: () => {
      if (!hold) return Promise.resolve([]);
      signalStarted();
      return new Promise((resolve) => {
        release = () => resolve([]);
      });
    },
    watch: () => ({ on: events.on.bind(events), close: () => {} }),
  });
  t.after(() => inbox.close());
  const initial = await inbox.read();
  hold = true;
  const reading = inbox.read();
  await started;
  events.emit('error');
  release();
  const failed = await reading;
  assert.equal(failed.available, false);
  assert.equal(failed.error, 'watcher');
  assert.equal(failed.lastSuccess, initial.lastSuccess);
});
