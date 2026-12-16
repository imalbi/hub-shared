import assert from 'node:assert/strict';
import { test } from 'node:test';
import { computeTimedReductions } from './placement-read.ts';

const baseOptions = {
  dayBudget: 120,
  weekdays: [1, 2, 3, 4, 5],
  daysOff: new Set<string>(),
};

void test('computeTimedReductions adds 30 minutes to one timed event and defaults missing end to 30 minutes', () => {
  const result = computeTimedReductions(
    [
      { day: '2026-12-15', start: '11:00', end: '11:10', title: 'Colloquio' },
      { day: '2026-12-16', start: '10:00', end: null, title: 'Dentista' },
    ],
    baseOptions,
  );
  assert.deepEqual(result, {
    '2026-12-15': {
      minutes: 40,
      events: [{ start: '11:00', end: '11:10', title: 'Colloquio' }],
    },
    '2026-12-16': {
      minutes: 30,
      events: [{ start: '10:00', end: null, title: 'Dentista' }],
    },
  });
});

void test('computeTimedReductions counts overlapping events once and sums disjoint events', () => {
  const result = computeTimedReductions(
    [
      { day: '2026-12-15', start: '10:00', end: '11:00', title: 'Primo' },
      { day: '2026-12-15', start: '10:30', end: '11:30', title: 'Secondo' },
      { day: '2026-12-16', start: '09:00', end: '09:15', title: 'Mattina' },
      { day: '2026-12-16', start: '15:00', end: '15:15', title: 'Pomeriggio' },
    ],
    { ...baseOptions, dayBudget: 240 },
  );
  assert.equal(result['2026-12-15']?.minutes, 120);
  assert.equal(result['2026-12-15']?.events.length, 2);
  assert.equal(result['2026-12-16']?.minutes, 90);
});

void test('computeTimedReductions caps reduction at the day budget for long events', () => {
  const result = computeTimedReductions(
    [{ day: '2026-12-15', start: '09:00', end: '13:00', title: 'Corso' }],
    baseOptions,
  );
  assert.equal(result['2026-12-15']?.minutes, 120);
});

void test('computeTimedReductions ignores events on days off and non-study weekdays', () => {
  // 2026-12-19 is Saturday (weekday 6), not in weekdays [1..5].
  const result = computeTimedReductions(
    [
      { day: '2026-12-15', start: '10:00', end: '11:00', title: 'Giorno libero' },
      { day: '2026-12-19', start: '10:00', end: '11:00', title: 'Sabato' },
    ],
    { ...baseOptions, daysOff: new Set(['2026-12-15']) },
  );
  assert.deepEqual(result, {});
});
