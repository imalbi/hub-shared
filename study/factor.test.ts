import assert from 'node:assert/strict';
import { test } from 'node:test';
import { factorOf } from './factor.ts';

const step = (subject: string, estimate: number, measured: number) => ({ subject, estimate, measured });
const many = (subject: string, ratios: number[]) => ratios.map((ratio) => step(subject, 20, 20 * ratio));

void test('fewer than five measured steps give no factor', () => {
  const result = factorOf({ steps: many('chimica', [1, 2, 2, 3]) });
  assert.deepEqual(result, [{ subject: 'chimica', count: 4, factor: null }]);
});

void test('five steps give the median ratio', () => {
  const result = factorOf({ steps: many('chimica', [1, 1.5, 2, 2.5, 3]) });
  assert.deepEqual(result, [{ subject: 'chimica', count: 5, factor: 2 }]);
});

void test('an even count averages the two middle ratios, rounded to two decimals', () => {
  const result = factorOf({ steps: many('chimica', [1, 1.5, 2, 3, 3.5, 4]) });
  assert.equal(result[0]?.factor, 2.5);
});

void test('subjects stay apart', () => {
  const result = factorOf({ steps: [...many('chimica', [2, 2, 2, 2, 2]), ...many('finder', [1, 1])] });
  assert.deepEqual(
    result.toSorted((a, b) => a.subject.localeCompare(b.subject)),
    [
      { subject: 'chimica', count: 5, factor: 2 },
      { subject: 'finder', count: 2, factor: null },
    ],
  );
});

void test('a zero estimate or a zero measure is ignored', () => {
  const steps = [step('a', 0, 30), step('a', 20, 0), ...many('a', [1, 1, 1, 1])];
  assert.deepEqual(factorOf({ steps }), [{ subject: 'a', count: 4, factor: null }]);
});

void test('one outlier does not move the median of five', () => {
  const result = factorOf({ steps: many('a', [1, 1, 1, 1, 50]) });
  assert.equal(result[0]?.factor, 1);
});

void test('no steps give an empty list and never NaN', () => {
  assert.deepEqual(factorOf({ steps: [] }), []);
});
