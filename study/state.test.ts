import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { planSchema } from './plan.ts';
import { savePlan } from './store.ts';
import { createStateWriter } from './state.ts';

async function fixture(t: TestContext, io = {}, minutes: Record<string, number> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'study-export-'));
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const plan = planSchema.parse(
    JSON.parse(await readFile(new URL('./fixtures/example.json', import.meta.url), 'utf8')),
  );
  savePlan(db, plan);
  savePlan(db, { ...plan, id: 'other' });
  const errors: unknown[] = [];
  const writer = createStateWriter(
    db,
    root,
    (error) => errors.push(error),
    {
      minutesByTag: () => minutes,
      subscribe: () => () => false,
      changed: () => {},
    },
    { writeFile, rename, ...io },
  );
  t.after(async () => {
    await writer.close();
    db.$client.close();
    await rm(root, { recursive: true, force: true });
  });
  function note(text: string) {
    db.$client
      .prepare(
        "INSERT INTO progress VALUES ('example', 'note', 'A01', ?) ON CONFLICT DO UPDATE SET value=excluded.value",
      )
      .run(text);
  }
  return { root, db, writer, errors, note };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 100 && !check(); i++) await pause(10);
  assert.ok(check(), 'asynchronous export settled');
}

void test('failed export retains DB truth and recovers automatically without an edit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const { root, db, writer, note } = await fixture(t);
  await writeFile(join(root, 'stato'), 'blocker');
  note('latest');
  writer.schedule('example');
  const failed = await writer.flush();
  assert.deepEqual(failed, { pending: ['example'], error: 'write', lastSuccess: null });
  assert.equal(db.$client.prepare("SELECT value FROM progress WHERE kind='note'").get()?.value, 'latest');
  await rm(join(root, 'stato'));
  t.mock.timers.tick(1000);
  await until(() => writer.status().pending.length === 0);
  assert.equal(writer.status().error, null);
  assert.ok(Number.isFinite(Date.parse(writer.status().lastSuccess ?? '')));
  const exported = JSON.parse(await readFile(join(root, 'stato', 'example.json'), 'utf8'));
  assert.equal(exported.days[0].note, 'latest');
});

void test('temp-write and rename failures preserve valid files, isolate ids and clean temp files', async (t) => {
  let failure = '';
  const { root, writer, note } = await fixture(t, {
    writeFile: async (...args: Parameters<typeof writeFile>) => {
      if (failure === 'write') {
        await writeFile(args[0], 'partial');
        throw new Error('private write details');
      }
      await writeFile(...args);
    },
    rename: async (...args: Parameters<typeof rename>) => {
      if (failure === 'rename' && String(args[1]).endsWith('example.json')) throw new Error('private rename details');
      await rename(...args);
    },
  });
  writer.schedule('example');
  await writer.flush();
  const original = await readFile(join(root, 'stato', 'example.json'), 'utf8');
  const success = writer.status().lastSuccess;
  for (const kind of ['write', 'rename']) {
    failure = kind;
    note(kind);
    writer.schedule('example');
    const failed = await writer.flush();
    assert.deepEqual(failed.pending, ['example']);
    assert.equal(failed.error, 'write');
    assert.equal(failed.lastSuccess, success);
    assert.equal(await readFile(join(root, 'stato', 'example.json'), 'utf8'), original);
    assert.deepEqual(await readdir(join(root, 'stato')), ['example.json']);
  }
  writer.schedule('other');
  await writer.flush();
  assert.deepEqual(writer.status().pending, ['example']);
  failure = '';
  await writer.retry();
  assert.deepEqual(writer.status().pending, []);
  assert.equal(writer.status().error, null);
  assert.equal(JSON.parse(await readFile(join(root, 'stato', 'example.json'), 'utf8')).days[0].note, 'rename');
});

void test('automatic retry stops at three attempts and explicit retry resets exhausted work', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const { root, writer, errors } = await fixture(t);
  await writeFile(join(root, 'stato'), 'blocker');
  writer.schedule('example');
  await writer.flush();
  for (const [delay, count] of [
    [1000, 2],
    [2000, 3],
  ]) {
    t.mock.timers.tick(delay);
    await until(() => errors.length === count);
  }
  t.mock.timers.tick(1000000);
  await pause(20);
  assert.equal(errors.length, 3);
  assert.deepEqual(writer.status().pending, ['example']);
  await rm(join(root, 'stato'));
  const recovered = await writer.retry();
  assert.equal(recovered.error, null);
  assert.deepEqual(recovered.pending, []);
  assert.equal(errors.length, 3);
});

void test('close makes one final attempt, returns failure and clears timers permanently', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const set = t.mock.method(globalThis, 'setTimeout');
  const clear = t.mock.method(globalThis, 'clearTimeout');
  const { root, writer, errors } = await fixture(t);
  await writeFile(join(root, 'stato'), 'blocker');
  writer.schedule('example');
  await writer.flush();
  const closed = await writer.close();
  assert.equal(errors.length, 2);
  assert.deepEqual(closed, { pending: ['example'], error: 'write', lastSuccess: null });
  assert.equal(set.mock.callCount(), 2);
  assert.equal(clear.mock.callCount(), set.mock.callCount());
  writer.schedule('other');
  assert.deepEqual(await writer.retry(), closed);
  assert.deepEqual(await writer.flush(), closed);
  assert.deepEqual(await writer.close(), closed);
  t.mock.timers.tick(1000000);
  await pause(20);
  assert.equal(errors.length, 2);
});

void test('flush serializes writes and close drains edits queued during an in-flight rename', async (t) => {
  let release = () => {};
  let entered = false;
  let writes = 0;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  t.after(() => release());
  const { root, writer, note } = await fixture(t, {
    rename: async (...args: Parameters<typeof rename>) => {
      writes++;
      if (writes === 1) {
        entered = true;
        await gate;
      }
      await rename(...args);
    },
  });
  writer.schedule('example');
  const first = writer.flush();
  await until(() => entered);
  note('during write');
  writer.schedule('example');
  const second = writer.flush();
  const closing = writer.close();
  assert.equal(writes, 1);
  release();
  await Promise.all([first, second, closing]);
  assert.equal(writes, 2);
  assert.deepEqual(writer.status().pending, []);
  assert.equal(JSON.parse(await readFile(join(root, 'stato', 'example.json'), 'utf8')).days[0].note, 'during write');
});

void test('disabled export never queues work or creates files', async (t) => {
  const { db } = await fixture(t);
  const writer = createStateWriter(db, '', () => assert.fail('disabled error'), {
    minutesByTag: () => ({}),
    subscribe: () => () => false,
    changed: () => {},
  });
  writer.schedule('example');
  assert.deepEqual(await writer.flush(), { pending: [], error: null, lastSuccess: null });
  assert.deepEqual(await writer.close(), writer.status());
});

void test('schedule alone retries a failed export after fixture repair without another edit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 10000 });
  const { root, writer, errors, note } = await fixture(t);
  await writeFile(join(root, 'stato'), 'blocker');
  note('retained');
  writer.schedule('example');
  t.mock.timers.tick(1000);
  await until(() => errors.length === 1);
  await rm(join(root, 'stato'));
  t.mock.timers.tick(2000);
  await until(() => existsSync(join(root, 'stato', 'example.json')));
  assert.equal(JSON.parse(await readFile(join(root, 'stato', 'example.json'), 'utf8')).days[0].note, 'retained');
});

void test('an export that already holds the state is not rewritten', async (t) => {
  let writes = 0;
  const { writer, note } = await fixture(t, {
    writeFile: async (...args: Parameters<typeof writeFile>) => {
      writes++;
      return writeFile(...args);
    },
  });
  writer.schedule('example');
  await writer.flush();
  writer.schedule('example');
  await writer.flush();
  assert.equal(writes, 1);
  note('changed');
  writer.schedule('example');
  await writer.flush();
  assert.equal(writes, 2);
});

void test('day minutes add the block and step tags under the day, not only the legacy day tag', async (t) => {
  const { root, writer } = await fixture(
    t,
    {},
    {
      'study/example/A01/m': 25,
      'study/example/A01/m/1': 10,
    },
  );
  writer.schedule('example');
  await writer.flush();
  const exported = JSON.parse(await readFile(join(root, 'stato', 'example.json'), 'utf8'));
  assert.equal(exported.days[0].minutes, 35);
});

void test(
  'the export is flushed to disk before it is renamed into place (plan 257 A)',
  { timeout: 10_000 },
  async (t) => {
    const options: unknown[] = [];
    const { writer } = await fixture(t, {
      writeFile: async (...args: Parameters<typeof writeFile>) => {
        options.push(args[2]);
        await writeFile(...args);
      },
    });
    writer.schedule('example');
    assert.equal((await writer.flush()).error, null);
    assert.deepEqual(options, [{ flush: true }]);
  },
);
