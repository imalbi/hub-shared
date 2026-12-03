import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advanceBlock } from './today-advance.ts';

const block = (key: string, subject: string, openSteps: number) => ({ key, subject, openSteps });

void test('offers the next block of the subject once its blocks of today are done, whatever the other subjects', () => {
  const today = [block('f1', 'finder', 0), block('c1', 'chimica', 2)];
  const later = [block('c2', 'chimica', 1), block('f2', 'finder', 3)];
  assert.equal(advanceBlock(today, later, 'finder')?.key, 'f2');
  assert.equal(advanceBlock(today, later, 'chimica'), null);
});

void test('offers nothing when the subject has nothing later or no block today', () => {
  assert.equal(advanceBlock([block('f1', 'finder', 0)], [block('c2', 'chimica', 1)], 'finder'), null);
  assert.equal(advanceBlock([block('c1', 'chimica', 0)], [block('f2', 'finder', 1)], 'finder'), null);
});

void test('without a subject it keeps the old rule: all of today done, first open block later', () => {
  assert.equal(advanceBlock([block('a', 'x', 0)], [block('b', 'y', 1)], undefined)?.key, 'b');
  assert.equal(advanceBlock([block('a', 'x', 1)], [block('b', 'y', 1)], undefined), null);
});
