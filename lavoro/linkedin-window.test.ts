import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkedinHours } from './linkedin-window.ts';

const now = Date.UTC(2026, 0, 20, 2);
const run = (hoursAgo: number, failedKeys: string[] = [], searches = 20) => ({
  startedAt: new Date(now - hoursAgo * 3_600_000),
  searches,
  failedKeys,
});
const hours = (...runs: Array<ReturnType<typeof run>>) => linkedinHours('linkedin:A', runs, now, 48);

void test('a nightly search looks back 28 hours, also after a second run on the same day', () => {
  assert.equal(hours(run(24), run(48)), 28);
  assert.equal(hours(run(10), run(24)), 28);
});

void test('the window widens back to the last run where this search worked, up to 7 days', () => {
  assert.equal(hours(run(72)), 76);
  assert.equal(hours(run(24, ['linkedin:A']), run(48)), 52);
  assert.equal(hours(run(24, ['linkedin:B']), run(48)), 28);
  assert.equal(hours(run(400)), 168);
  assert.equal(hours(run(24, ['linkedin:A'])), 168);
});

void test('a retry counts only for the searches it repeated', () => {
  assert.equal(hours(run(45, [], 1), run(48, ['linkedin:A'])), 49);
  assert.equal(hours(run(45, [], 1), run(48, ['linkedin:B'])), 52);
});

void test('with no history the profile decides', () => {
  assert.equal(hours(), 48);
});
