import assert from 'node:assert/strict';
import { test } from 'node:test';
import { blockMinutes, stepMinutes } from './focus-tags.ts';

const block = 'study/p/d1/A1';

void test('a block with only its own tag counts that tag', () => {
  assert.equal(blockMinutes({ [block]: 25 }, block), 25);
});

void test('a block adds the tags of its steps once each', () => {
  const minutes = { [block]: 25, [`${block}/s1`]: 25, [`${block}/s2`]: 10 };
  assert.equal(blockMinutes(minutes, block), 60);
});

void test('a block never takes a sibling that only shares a prefix', () => {
  const minutes = { [block]: 25, 'study/p/d1/A10': 50, 'study/p/d1/A10/s1': 5 };
  assert.equal(blockMinutes(minutes, block), 25);
});

void test('an empty record or a block without minutes is zero', () => {
  assert.equal(blockMinutes({}, block), 0);
  assert.equal(blockMinutes({ 'study/p/d2/B1': 30 }, block), 0);
});

void test('decimal minutes are kept', () => {
  assert.equal(blockMinutes({ [`${block}/s1`]: 12.5, [`${block}/s2`]: 0.25 }, block), 12.75);
});

void test('a step takes only its own tag', () => {
  const minutes = { [`${block}/s1`]: 25, [`${block}/s10`]: 40, [block]: 99 };
  assert.equal(stepMinutes(minutes, `${block}/s1`), 25);
  assert.equal(stepMinutes(minutes, `${block}/s2`), 0);
});
