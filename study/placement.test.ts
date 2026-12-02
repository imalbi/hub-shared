import assert from 'node:assert/strict';
import { test } from 'node:test';
import { place } from './placement.ts';

const timer = { focusMinutes: 30, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 };
const availability = { hours: 2, weekdays: [1], maxSubjects: 2, mix: { 'p:a': 100 } };
const day = {
  planId: 'p',
  id: 'legacy',
  subject: 'a',
  title: 'Source',
  minutes: 120,
  blocks: [
    {
      id: 'a',
      title: 'First',
      steps: [
        { id: 's1', text: 'one' },
        { id: 's2', text: 'two' },
      ],
    },
    {
      id: 'b',
      title: 'Second',
      steps: [
        { id: 's3', text: 'three' },
        { id: 's4', text: 'four' },
      ],
    },
  ],
};

void test('legacy day estimates are prorated across steps and dates follow selected weekdays', () => {
  const result = place([day], [], availability, timer, '2026-12-01');
  assert.deepEqual(
    result.days.map((item) => item.date),
    ['2026-12-07', '2026-12-14'],
  );
  assert.deepEqual(
    result.days.flatMap((item) => item.blocks.map((block) => [block.id, block.minutes])),
    [
      ['a', 60],
      ['b', 60],
    ],
  );
  assert.equal(result.days[0]?.free, 60);
});

void test('ticking ahead removes only its work and reopening puts it back in order', () => {
  const records = [
    { planId: 'p', kind: 'step', id: 's3', value: 'done' },
    { planId: 'p', kind: 'step', id: 's4', value: 'done' },
  ];
  assert.deepEqual(
    place([day], records, availability, timer, '2026-12-01').days.flatMap((item) =>
      item.blocks.map((block) => block.id),
    ),
    ['a'],
  );
  assert.deepEqual(
    place([day], [], availability, timer, '2026-12-01').days.flatMap((item) => item.blocks.map((block) => block.id)),
    ['a', 'b'],
  );
});

void test('a completed legacy day does not reappear and an oversized block retains its source identity', () => {
  assert.equal(
    place([day], [{ planId: 'p', kind: 'day', id: 'legacy', value: 'done' }], availability, timer, '2026-12-01').days
      .length,
    0,
  );
  const result = place([day], [], { ...availability, hours: 0.5 }, timer, '2026-12-01');
  assert.deepEqual(
    result.incompatible.map((block) => [block.planId, block.dayId, block.id]),
    [
      ['p', 'legacy', 'a'],
      ['p', 'legacy', 'b'],
    ],
  );
});

void test('missing weekdays leaves availability incomplete without assigning dates', () => {
  const result = place([day], [], { ...availability, weekdays: [] }, timer, '2026-12-01');
  assert.equal(result.incomplete, true);
  assert.deepEqual(result.days, []);
  assert.deepEqual(result.incompatible, []);
});

void test('legacy completed days keep their actual completion date on their blocks', () => {
  const completed = '2026-11-30T12:00:00.000Z';
  const result = place(
    [day],
    [
      { planId: 'p', kind: 'day', id: 'legacy', value: 'done' },
      { planId: 'p', kind: 'doneAt', id: 'legacy', value: completed },
    ],
    availability,
    timer,
    '2026-12-01',
  );
  assert.deepEqual(
    result.blocks.map((block) => block.completedAt),
    [completed, completed],
  );
});
