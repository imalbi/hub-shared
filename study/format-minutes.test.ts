import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { minutesLabel, minutesOf, relativeDays } from './format-minutes.ts';

void test('minutes round to whole numbers and switch to hours at sixty', () => {
  assert.equal(minutesLabel(5.95), '6 min');
  assert.equal(minutesLabel(85.71), '1 h 26');
  assert.equal(minutesLabel(25.71), '26 min');
  assert.equal(minutesLabel(120), '2 h');
  assert.equal(minutesLabel(65), '1 h 05');
  assert.equal(minutesLabel(0), '0 min');
  assert.equal(minutesLabel(-3), '0 min');
});

void test('used of total reads like the board', () => {
  assert.equal(minutesOf(105, 120), '1 h 45 di 2 h');
  assert.equal(minutesOf(30, 66), '30 min di 1 h 06');
});

void test('the forecast figure is relative and coarse', () => {
  assert.equal(relativeDays(0), 'oggi');
  assert.equal(relativeDays(1), 'domani');
  assert.equal(relativeDays(9), 'tra 9 giorni');
  assert.equal(relativeDays(21), 'tra 3 settimane');
});
