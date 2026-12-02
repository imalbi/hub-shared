import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distribute } from './distribute.ts';

const timer = { focusMinutes: 30, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 0 };
const block = (id: string, subject = 'p:a', minutes = 30) => ({ id, subject, minutes, missing: 0 });
const options = { budget: 120, maxSubjects: 2, mix: { 'p:a': 100 }, timer };

void test('fits breaks between blocks, preserves unused time, and never exceeds budget', () => {
  const result = distribute([block('1'), block('2'), block('3'), block('4')], options);
  assert.deepEqual(
    result.days.map((day) => [day.blocks.map((item) => item.id), day.used, day.free]),
    [
      [['1', '2', '3'], 100, 20],
      [['4'], 30, 90],
    ],
  );
  assert.ok(result.days.every((day) => day.used <= options.budget));
  assert.deepEqual(distribute([block('1'), block('2'), block('3'), block('4')], options), result);
});

void test('long breaks, oversized work and missing estimates are visible', () => {
  const result = distribute(
    [block('1'), block('2'), block('3'), block('large', 'p:a', 150), { ...block('missing'), missing: 1 }],
    { ...options, timer: { ...timer, longBreakEvery: 2 } },
  );
  assert.equal(result.days[0]?.used, 110);
  assert.deepEqual(
    result.incompatible.map((item) => item.id),
    ['large'],
  );
  assert.equal(result.partial, true);
});

void test('plans share a budget, at most two subjects per day, and small shares are retained', () => {
  const blocks = [block('a1', 'p:a'), block('a2', 'p:a'), block('a3', 'p:a'), block('b1', 'q:b'), block('c1', 'q:c')];
  const result = distribute(blocks, { ...options, budget: 70, mix: { 'p:a': 98, 'q:b': 1, 'q:c': 1 } });
  assert.deepEqual(
    new Set(result.days.flatMap((day) => day.blocks.map((item) => item.id))),
    new Set(blocks.map((item) => item.id)),
  );
  assert.ok(result.days.every((day) => new Set(day.blocks.map((item) => item.subject)).size <= 2));
  assert.ok(result.days.some((day) => new Set(day.blocks.map((item) => item.subject)).size === 2));
});

void test('missing availability does not label every block too long', () => {
  const result = distribute([block('1')], { ...options, budget: 0 });
  assert.deepEqual(result.days, []);
  assert.deepEqual(result.incompatible, []);
});

void test('an oversized block blocks later work of the same subject without blocking other subjects', () => {
  const result = distribute([block('large', 'p:a', 150), block('later', 'p:a'), block('other', 'p:b')], {
    ...options,
    mix: { 'p:a': 50, 'p:b': 50 },
  });
  assert.deepEqual(
    result.incompatible.map((item) => item.id),
    ['large'],
  );
  assert.deepEqual(
    result.days.flatMap((day) => day.blocks.map((item) => item.id)),
    ['other'],
  );
});

void test('blocks of a subject remain contiguous within each computed day', () => {
  const blocks = [
    { id: 'a1', subject: 'a', minutes: 20, missing: 0 },
    { id: 'a2', subject: 'a', minutes: 20, missing: 0 },
    { id: 'b1', subject: 'b', minutes: 20, missing: 0 },
  ];
  const result = distribute(blocks, { budget: 120, maxSubjects: 2, mix: { a: 50, b: 50 }, timer });
  assert.deepEqual(
    result.days[0]?.blocks.map((block) => block.id),
    ['a1', 'a2', 'b1'],
  );
});

void test('an unestimated block takes one focus of the budget, so it cannot pile up on one day', () => {
  const unestimated = Array.from({ length: 10 }, (_, index) => ({ ...block(`u${index}`, 'p:a', 0), missing: 1 }));
  const result = distribute(unestimated, { ...options, budget: 70 });
  assert.deepEqual(
    result.days.map((day) => day.blocks.length),
    [2, 2, 2, 2, 2],
  );
  assert.equal(result.partial, true);
});
