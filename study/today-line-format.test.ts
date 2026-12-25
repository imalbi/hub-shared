import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatTodayReduction, studyTodayLines } from './today-line-format.ts';

const basePlacement = {
  today: '2026-12-16',
  days: [
    {
      date: '2026-12-16',
      blocks: [{ key: 'p/b1', title: 'Mattino', openSteps: 2, totalSteps: 3 }],
    },
    {
      date: '2026-12-17',
      used: 120,
      blocks: [{ key: 'p/b2', title: 'Pomeriggio', openSteps: 4, totalSteps: 4 }],
    },
  ],
  timedReductions: {},
};

void test('formatTodayReduction formats one event, many events and empty reductions', () => {
  assert.equal(formatTodayReduction(undefined), null);
  assert.equal(formatTodayReduction({ minutes: 0, events: [{ start: '11:00', end: null, title: 'A' }] }), null);
  assert.equal(
    formatTodayReduction({
      minutes: 40,
      events: [{ start: '11:00', end: '11:10', title: 'Colloquio' }],
    }),
    'Oggi 40 minuti in meno: Colloquio alle 11:00',
  );
  assert.equal(
    formatTodayReduction({
      minutes: 90,
      events: [
        { start: '10:00', end: '10:30', title: 'Dentista' },
        { start: '15:00', end: '15:30', title: 'Colloquio' },
      ],
    }),
    'Oggi 90 minuti in meno per gli impegni',
  );
});

void test('studyTodayLines attaches today reduction without affecting tomorrow', () => {
  const withOne = {
    ...basePlacement,
    timedReductions: {
      '2026-12-16': { minutes: 40, events: [{ start: '11:00', end: '11:10', title: 'Colloquio' }] },
    },
  };
  assert.deepEqual(studyTodayLines(withOne, 'today'), [
    {
      id: 'study-p/b1',
      chip: 'Studio',
      text: 'Mattino',
      muted: '· Oggi 40 minuti in meno: Colloquio alle 11:00',
      value: '1 di 3 passi',
      href: '/desk/studio',
    },
  ]);
  assert.deepEqual(studyTodayLines(withOne, 'tomorrow'), [
    {
      id: 'study-p/b2',
      chip: 'Studio · 1 blocco, 2 ore',
      text: 'Pomeriggio',
      href: '/desk/studio?day=tomorrow',
    },
  ]);
});

void test('studyTodayLines shows a quiet reduction line when today has no remaining study blocks', () => {
  const noBlocksToday = {
    today: '2026-12-16',
    days: [{ date: '2026-12-17', blocks: [{ key: 'p/b2', title: 'Pomeriggio', openSteps: 4, totalSteps: 4 }] }],
    timedReductions: {
      '2026-12-16': { minutes: 120, events: [{ start: '09:00', end: '12:00', title: 'Corso' }] },
    },
  };
  assert.deepEqual(studyTodayLines(noBlocksToday, 'today'), [
    {
      id: 'study-timed-reduction',
      chip: 'Studio',
      text: 'Oggi 120 minuti in meno: Corso alle 09:00',
      quiet: true,
      href: '/desk/studio',
    },
  ]);
});

void test('studyTodayLines counts tomorrow blocks and their time', () => {
  const blocks = ['a', 'b', 'c'].map((key) => ({ key, title: key, openSteps: 1, totalSteps: 1 }));
  const placement = { ...basePlacement, days: [{ date: '2026-12-17', used: 90, blocks }] };
  assert.equal(studyTodayLines(placement, 'tomorrow')?.[0]?.chip, 'Studio · 3 blocchi, 1 h 30');
});

void test('studyTodayLines says so when the owner chose no study tomorrow', () => {
  const tomorrow = { date: '2026-12-17', minutes: 0, studies: true };
  assert.deepEqual(studyTodayLines({ ...basePlacement, days: [], tomorrow }, 'tomorrow'), [
    {
      id: 'study-tomorrow-none',
      chip: 'Studio',
      text: 'Niente studio, scelto da te',
      href: '/desk/studio?day=tomorrow',
    },
  ]);
  assert.equal(
    studyTodayLines({ ...basePlacement, days: [], tomorrow: { ...tomorrow, studies: false } }, 'tomorrow'),
    null,
  );
});
