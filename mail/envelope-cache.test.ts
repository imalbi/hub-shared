import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { createEnvelopeCache } from './envelope-cache.ts';
import type { MailMessage, MailResult } from './himalaya.ts';

const row = (id: string): MailMessage => ({
  id,
  messageId: null,
  subject: `Message ${id}`,
  from: null,
  date: '2026-11-01T12:00:00Z',
  seen: false,
  flagged: false,
  hasAttachment: false,
});

void test('cold cache serves persisted envelopes immediately while IMAP refresh updates the next snapshot', async (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  const warm = createEnvelopeCache(db, async () => ({ ok: true, value: [row('old')] }));
  await warm.read('work');
  await warm.close();
  let release: (result: MailResult<MailMessage[]>) => void = () => undefined;
  const refresh = new Promise<MailResult<MailMessage[]>>((resolve) => {
    release = resolve;
  });
  const cold = createEnvelopeCache(db, () => refresh);
  const cached = await cold.read('work');
  assert.deepEqual(
    cached.rows?.map((item) => item.id),
    ['old'],
  );
  assert.equal(cached.refreshing, true);
  release({ ok: true, value: [row('new')] });
  await cold.close();
  assert.deepEqual(
    (await cold.read('work')).rows?.map((item) => item.id),
    ['new'],
  );
  assert.equal((await cold.read('work')).refreshing, false);
});

void test('failed IMAP refresh retains envelopes and exposes only a safe failure code', async (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  const warm = createEnvelopeCache(db, async () => ({ ok: true, value: [row('kept')] }));
  await warm.read('work');
  const cold = createEnvelopeCache(db, async () => ({ ok: false, failure: 'timeout' }));
  await cold.read('work');
  await cold.close();
  assert.deepEqual(await cold.read('work'), { rows: [row('kept')], refreshing: false, failure: 'timeout' });
  assert.equal((await cold.read('personal')).rows, null);
  await cold.close();
});

void test('cache refresh is account-isolated, bounded and atomic across pages', async (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  let fail = false;
  const cache = createEnvelopeCache(db, async (account, page) =>
    page === 2 && fail
      ? { ok: false, failure: 'failed' }
      : { ok: true, value: page === 1 ? Array.from({ length: 25 }, (_, i) => row(`${account}-${i}`)) : [] },
  );
  await cache.read('work');
  await cache.read('personal');
  fail = true;
  await cache.refresh('work');
  assert.equal((await cache.read('work')).rows?.length, 25);
  assert.equal((await cache.read('work')).failure, 'failed');
  assert.ok((await cache.read('personal')).rows?.every((item) => item.id.startsWith('personal-')));
  await cache.close();
});

void test('refreshCached never settles for a listing that started before the change it follows', async (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  let inbox = [row('archived'), row('kept')];
  let release = () => {};
  let hold: Promise<void> | undefined;
  const cache = createEnvelopeCache(db, async () => {
    const value = inbox;
    await hold;
    return { ok: true, value };
  });
  await cache.refresh('work');
  hold = new Promise((resolve) => (release = resolve));
  const early = cache.refresh('work');
  inbox = [row('kept')];
  hold = undefined;
  const after = cache.refreshCached('work');
  release();
  await Promise.all([early, after]);
  assert.deepEqual(
    (await cache.read('work')).rows?.map((item) => item.id),
    ['kept'],
  );
  await cache.close();
});
