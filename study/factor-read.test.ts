import assert from 'node:assert/strict';
import { test } from 'node:test';
import { measuredSteps } from './factor-read.ts';

const source = [
  {
    planId: 'p',
    id: 'd1',
    subject: 'a',
    title: 'Day',
    blocks: [
      {
        id: 'b1',
        title: 'Block',
        steps: [
          { id: 's1', text: 'one', minutes: 20 },
          { id: 's2', text: 'two', minutes: 20 },
          { id: 's3', text: 'three', minutes: 20 },
          { id: 's4', text: 'four' },
        ],
      },
    ],
  },
];
const tick = (id: string) => ({ planId: 'p', kind: 'stepAt', id, value: '2026-12-10T10:00:00.000Z' });
const tag = (step: string) => `study/p/d1/b1/${step}`;

void test('a ticked step with focus minutes under its tag becomes one measure against its estimate', () => {
  const result = measuredSteps({
    source,
    records: [tick('s1'), tick('s4')],
    minutes: { [tag('s1')]: 40, [tag('s4')]: 15 },
    defaultMinutes: 30,
  });
  assert.deepEqual(result, [
    { subject: 'p:a', estimate: 20, measured: 40 },
    { subject: 'p:a', estimate: 30, measured: 15 },
  ]);
});

void test('a step that is not ticked, or has no focus minutes, is not a measure', () => {
  const result = measuredSteps({
    source,
    records: [tick('s1'), tick('s2')],
    minutes: { [tag('s2')]: 0, [tag('s3')]: 25 },
    defaultMinutes: 30,
  });
  assert.deepEqual(result, []);
});
