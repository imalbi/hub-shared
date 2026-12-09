import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createKeyedMemo } from './keyed-memo.ts';

void test('keyed memo computes once for identical fields and again when any field or the key changes', () => {
  const memo = createKeyedMemo<number>();
  let calls = 0;
  const compute = () => ++calls;
  const profile = { model: 'm' };

  assert.equal(memo('a', [profile, 'title', null], compute), 1);
  assert.equal(memo('a', [profile, 'title', null], compute), 1);
  assert.equal(calls, 1);

  assert.equal(memo('a', [profile, 'new title', null], compute), 2);
  assert.equal(memo('a', [{ model: 'm' }, 'new title', null], compute), 3, 'a new profile object recomputes');
  assert.equal(memo('b', [{ model: 'm' }, 'new title', null], compute), 4);
  assert.equal(memo('a', [profile, 'new title'], compute), 5, 'a different field count recomputes');
});
