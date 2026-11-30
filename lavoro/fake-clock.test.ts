import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeClock } from './fake-clock.ts';

void test('aborting an elapsed site pause leaves another site timer intact', async () => {
  const fake = createFakeClock();
  const controller = new AbortController();
  await Promise.all([fake.clock.sleep(0, controller.signal), fake.advance(0)]);
  let completed = false;
  const waiting = fake.clock.sleep(10).then(() => {
    completed = true;
  });
  controller.abort();
  assert.equal(fake.pending(), 1);
  await fake.advance(10);
  await waiting;
  assert.equal(completed, true);
});
