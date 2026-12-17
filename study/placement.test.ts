import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeDaysOff, place, toggleDayOff } from './placement.ts';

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
  assert.deepEqual(
    result.blocks.map((block) => [block.minutes, block.allocatedMinutes, block.missing]),
    [
      [0, 60, 0],
      [0, 60, 0],
    ],
  );
});

void test('completed blocks keep planned allocatedMinutes from step estimates or focus fallback while open work drops to zero', () => {
  const mixed = {
    planId: 'p',
    id: 'D1',
    subject: 'a',
    title: 'Mixed',
    blocks: [
      {
        id: 'est',
        title: 'Estimated',
        steps: [
          { id: 'e1', text: 'one', minutes: 45 },
          { id: 'e2', text: 'two', minutes: 15 },
        ],
      },
      {
        id: 'unest',
        title: 'Unestimated',
        steps: [{ id: 'u1', text: 'three' }],
      },
    ],
  };
  const records = [
    { planId: 'p', kind: 'step', id: 'e1', value: 'done' },
    { planId: 'p', kind: 'step', id: 'e2', value: 'done' },
    { planId: 'p', kind: 'step', id: 'u1', value: 'done' },
  ];
  const result = place([mixed], records, availability, timer, '2026-12-01');
  assert.deepEqual(
    result.blocks.map((block) => [block.id, block.minutes, block.allocatedMinutes, block.missing]),
    [
      ['est', 0, 60, 0],
      ['unest', 0, 30, 0],
    ],
  );
});

void test('daysOff helpers store upcoming dates, drop past dates and toggle back cleanly', () => {
  const today = '2026-12-03';
  assert.deepEqual(normalizeDaysOff(['2026-12-05', '2026-12-02', '2026-12-03', '2026-12-05', '2026-02-30'], today), [
    '2026-12-03',
    '2026-12-05',
  ]);
  const added = toggleDayOff(['2026-12-01', '2026-12-08'], '2026-12-04', true, today);
  assert.deepEqual(added, ['2026-12-04', '2026-12-08']);
  assert.deepEqual(toggleDayOff(added, '2026-12-02', true, today), ['2026-12-04', '2026-12-08']);
  assert.deepEqual(toggleDayOff(added, '2026-12-04', false, today), ['2026-12-08']);
});

void test('placement skips daysOff and shifts the forecast without increasing daily load', () => {
  const baseline = place([day], [], availability, timer, '2026-12-01');
  assert.deepEqual(
    baseline.days.map((item) => item.date),
    ['2026-12-07', '2026-12-14'],
  );
  const shifted = place([day], [], { ...availability, daysOff: ['2026-12-07'] }, timer, '2026-12-01');
  assert.deepEqual(
    shifted.days.map((item) => item.date),
    ['2026-12-14', '2026-12-21'],
  );
  assert.deepEqual(
    shifted.days.map((item) => item.used),
    baseline.days.map((item) => item.used),
  );
  const restored = place([day], [], { ...availability, daysOff: [] }, timer, '2026-12-01');
  assert.deepEqual(
    restored.days.map((item) => item.date),
    baseline.days.map((item) => item.date),
  );
});

void test('dayReductions reduces placed blocks on that day without marking them incompatible and skips fully reduced days', () => {
  const fourHours = { ...availability, hours: 6, weekdays: [1, 2, 3] }; // 120 min/day
  const twoBlocks = {
    ...day,
    minutes: 100,
    blocks: [
      { id: 'a', title: 'First', steps: [{ id: 's1', text: 'one', minutes: 50 }] },
      { id: 'b', title: 'Second', steps: [{ id: 's2', text: 'two', minutes: 50 }] },
      { id: 'c', title: 'Third', steps: [{ id: 's3', text: 'three', minutes: 50 }] },
    ],
  };
  const reduced = place(
    [twoBlocks],
    [],
    { ...fourHours, dayReductions: { '2026-12-01': 100, '2026-12-02': 60 } },
    timer,
    '2026-12-01',
  );
  assert.deepEqual(reduced.incompatible, []);
  assert.deepEqual(
    reduced.days.map((item) => [item.date, item.blocks.map((block) => block.id), item.used, item.free]),
    [
      ['2026-12-02', ['a'], 50, 10],
      ['2026-12-07', ['b', 'c'], 105, 15],
    ],
  );
});

void test('a stored factor multiplies the open minutes of its subject and nothing else', () => {
  const factor = { planId: 'p', kind: 'factor', id: 'a', value: '2' };
  const plain = place([day], [], availability, timer, '2026-12-01');
  const scaled = place([day], [factor], availability, timer, '2026-12-01');
  const total = (result: typeof plain) => result.blocks.reduce((sum, block) => sum + block.minutes, 0);
  assert.equal(total(plain), 120);
  assert.equal(total(scaled), 240);
  const other = place([day], [{ ...factor, id: 'z' }], availability, timer, '2026-12-01');
  assert.equal(total(other), 120);
});

void test('a factor never changes a ticked step and ignores a value that is not a positive number', () => {
  const ticked = { planId: 'p', kind: 'step', id: 's1', value: 'done' };
  const minutesOf = (value: string) =>
    place(
      [day],
      [ticked, { planId: 'p', kind: 'factor', id: 'a', value }],
      availability,
      timer,
      '2026-12-01',
    ).blocks.find((block) => block.id === 'a')?.minutes;
  assert.equal(minutesOf('2'), 60);
  for (const value of ['x', '0', '-1', '']) assert.equal(minutesOf(value), 30);
});
