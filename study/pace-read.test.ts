import assert from 'node:assert/strict';
import { test } from 'node:test';
import { stepTicks } from './pace-read.ts';

const dayOf = (date: Date) => date.toISOString().slice(0, 10);
const at = (planId: string, id: string, value: string) => ({ planId, kind: 'stepAt', id, value });

void test('a ticked step is worth its own minutes on the day it was ticked', () => {
  const source = [
    {
      planId: 'p',
      blocks: [
        {
          steps: [
            { id: 's1', minutes: 20 },
            { id: 's2', minutes: 30 },
          ],
        },
      ],
    },
  ];
  const ticks = stepTicks({
    source,
    records: [at('p', 's1', '2026-12-16T10:00:00.000Z'), at('p', 's2', '2026-12-17T09:00:00.000Z')],
    defaultMinutes: 25,
    dayOf,
  });
  assert.deepEqual(ticks, [
    { day: '2026-12-16', minutes: 20 },
    { day: '2026-12-17', minutes: 30 },
  ]);
});

void test('a step without minutes shares the day minutes, else the default', () => {
  const shared = [{ planId: 'p', minutes: 90, blocks: [{ steps: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }] }];
  const records = [at('p', 'a', '2026-12-16T10:00:00.000Z')];
  assert.deepEqual(stepTicks({ source: shared, records, defaultMinutes: 25, dayOf }), [
    { day: '2026-12-16', minutes: 30 },
  ]);
  const plain = [{ planId: 'p', blocks: [{ steps: [{ id: 'a' }] }] }];
  assert.deepEqual(stepTicks({ source: plain, records, defaultMinutes: 25, dayOf }), [
    { day: '2026-12-16', minutes: 25 },
  ]);
});

void test('unticked, other plans and unreadable timestamps count for nothing', () => {
  const source = [
    {
      planId: 'p',
      blocks: [
        {
          steps: [
            { id: 's1', minutes: 20 },
            { id: 's2', minutes: 20 },
          ],
        },
      ],
    },
  ];
  const records = [at('p', 's1', ''), at('q', 's2', '2026-12-16T10:00:00.000Z'), at('p', 's2', 'not a date')];
  assert.deepEqual(stepTicks({ source, records, defaultMinutes: 25, dayOf }), []);
});

void test('a step that exists in two plans counts once per its own plan record', () => {
  const source = [
    { planId: 'p', blocks: [{ steps: [{ id: 'x', minutes: 10 }] }] },
    { planId: 'q', blocks: [{ steps: [{ id: 'x', minutes: 40 }] }] },
  ];
  const records = [at('q', 'x', '2026-12-15T08:00:00.000Z')];
  assert.deepEqual(stepTicks({ source, records, defaultMinutes: 25, dayOf }), [{ day: '2026-12-15', minutes: 40 }]);
});
