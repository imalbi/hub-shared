import assert from 'node:assert/strict';
import { test } from 'node:test';
import { paceOf, realisticEnd } from './pace.ts';

const today = '2026-12-17';
const tick = (day: string, minutes = 30) => ({ day, minutes });
const planned = 300;

void test('steps ticked on a single day are too little data to call a pace', () => {
  const ticks = Array.from({ length: 6 }, () => tick('2026-12-17'));
  const pace = paceOf({ ticks, plannedWeeklyMinutes: planned, today });
  assert.equal(pace.status, 'few-data');
  assert.equal(pace.days, 1);
  assert.equal(pace.doneMinutes, 180);
});

void test('three distinct days make a pace: minutes summed, per week is half of the two-week total', () => {
  const ticks = [
    tick('2026-12-15'),
    tick('2026-12-15'),
    tick('2026-12-15'),
    tick('2026-12-16'),
    tick('2026-12-16'),
    tick('2026-12-17'),
  ];
  const pace = paceOf({ ticks, plannedWeeklyMinutes: planned, today });
  assert.equal(pace.status, 'ok');
  assert.equal(pace.days, 3);
  assert.equal(pace.doneMinutes, 180);
  assert.equal(pace.perWeek, 90);
  assert.equal(pace.plannedMinutes, 600);
});

void test('the window is the 14 days up to and including today: older and future ticks are ignored', () => {
  const ticks = [tick('2026-12-03'), tick('2026-12-04'), tick('2026-12-10'), tick('2026-12-17'), tick('2026-12-18')];
  const pace = paceOf({ ticks, plannedWeeklyMinutes: planned, today });
  assert.equal(pace.doneMinutes, 90);
  assert.equal(pace.days, 3);
  assert.equal(pace.status, 'ok');
});

void test('thirty steps ticked together count as thirty steps, no duration is inferred', () => {
  const ticks = Array.from({ length: 30 }, () => tick('2026-12-07', 20));
  const pace = paceOf({ ticks, plannedWeeklyMinutes: planned, today });
  assert.equal(pace.doneMinutes, 600);
  assert.equal(pace.days, 1);
  assert.equal(pace.status, 'few-data');
});

void test('few data gives no per-week figure to build an end date on', () => {
  const pace = paceOf({ ticks: [tick('2026-12-17')], plannedWeeklyMinutes: planned, today });
  assert.equal(pace.perWeek, 0);
});

void test('no ticks at all is few data with zeros', () => {
  const pace = paceOf({ ticks: [], plannedWeeklyMinutes: planned, today });
  assert.deepEqual(pace, { status: 'few-data', doneMinutes: 0, plannedMinutes: 600, perWeek: 0, days: 0 });
});

void test('the realistic end divides the open work by the pace times the plan share, in whole days', () => {
  assert.equal(realisticEnd({ openMinutes: 600, perWeek: 300, share: 1, today }), '2026-12-31');
  assert.equal(realisticEnd({ openMinutes: 600, perWeek: 300, share: 0.5, today }), '2027-01-14');
});

void test('a fraction of a day rounds up', () => {
  assert.equal(realisticEnd({ openMinutes: 100, perWeek: 300, share: 1, today }), '2026-12-20');
});

void test('nothing left to do ends today', () => {
  assert.equal(realisticEnd({ openMinutes: 0, perWeek: 300, share: 1, today }), today);
});

void test('a zero pace or a zero share gives no date, never Infinity', () => {
  assert.equal(realisticEnd({ openMinutes: 600, perWeek: 0, share: 1, today }), null);
  assert.equal(realisticEnd({ openMinutes: 600, perWeek: 300, share: 0, today }), null);
});
