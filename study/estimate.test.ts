import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { estimate } from './estimate.ts';

void test('sums open step estimates without adding day minutes', () => {
  const day = {
    minutes: 180,
    steps: [
      { minutes: 30, done: false },
      { minutes: 60, done: false },
    ],
  };
  assert.deepEqual(estimate([day]), { minutes: 90, missing: 0 });
  day.steps[0].done = true;
  assert.deepEqual(estimate([day]), { minutes: 60, missing: 0 });
});

void test('prorates day-only estimates by open steps', () => {
  assert.deepEqual(estimate([{ minutes: 120, steps: [{ done: true }, { done: false }] }]), {
    minutes: 60,
    missing: 0,
  });
});

void test('reports missing open steps with the known partial total', () => {
  assert.deepEqual(estimate([{ steps: [{ minutes: 30, done: false }, { done: false }, { done: true }] }]), {
    minutes: 30,
    missing: 1,
  });
  assert.deepEqual(estimate([{ steps: [{ done: false }] }]), { minutes: 0, missing: 1 });
});
