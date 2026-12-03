import assert from 'node:assert/strict';
import { test } from 'node:test';
import { studyCalendarItems, computedCalendarItems } from './calendar-days.ts';
import { place } from './placement.ts';

void test('computed work folds blocks per day and subject, keeps done on their date and leaves days off empty', () => {
  const subjects: Record<string, string> = { 'p:chem': 'Chimica', 'p:phys': 'Fisica' };
  const subjectCopy = { open: 'Studio', done: 'Studio, fatto', subject: (key: string) => subjects[key] };
  const placement = {
    settings: { daysOff: ['2026-11-20', '2026-11-21'] },
    days: [
      {
        date: '2026-11-18',
        blocks: [
          { key: 'p/b3', title: 'Mattino', subject: 'p:chem', openSteps: 2, minutes: 60, allocatedMinutes: 60 },
          { key: 'p/b4', title: 'Pomeriggio', subject: 'p:chem', openSteps: 1, minutes: 90, allocatedMinutes: 90 },
          { key: 'p/b5', title: 'Sera', subject: 'p:chem', openSteps: 1, minutes: 0, allocatedMinutes: 30 },
        ],
      },
      {
        date: '2026-11-19',
        blocks: [
          { key: 'p/b6', title: 'Teoria', subject: 'p:chem', openSteps: 1, minutes: 60, allocatedMinutes: 60 },
          { key: 'p/b7', title: 'Esercizi', subject: 'p:phys', openSteps: 1, minutes: 45, allocatedMinutes: 45 },
          { key: 'p/b8', title: 'Ripasso', subject: 'p:phys', openSteps: 1, minutes: 45, allocatedMinutes: 45 },
        ],
      },
      {
        date: '2026-11-20',
        blocks: [{ key: 'p/b9', title: 'Saltato', subject: 'p:chem', openSteps: 1, minutes: 60, allocatedMinutes: 60 }],
      },
      {
        date: '2026-12-02',
        blocks: [
          { key: 'p/b10', title: 'Fuori mese', subject: 'p:chem', openSteps: 1, minutes: 60, allocatedMinutes: 60 },
        ],
      },
    ],
    blocks: [
      {
        key: 'p/b1',
        title: 'Primo',
        subject: 'p:chem',
        openSteps: 0,
        minutes: 0,
        allocatedMinutes: 0,
        completedAt: new Date(2026, 10, 12, 11).toISOString(),
      },
      {
        key: 'p/b2',
        title: 'Secondo',
        subject: 'p:chem',
        openSteps: 0,
        minutes: 0,
        allocatedMinutes: 0,
        completedAt: new Date(2026, 10, 12, 18).toISOString(),
      },
      {
        key: 'p/b2b',
        title: 'Fatto oggi',
        subject: 'p:chem',
        openSteps: 0,
        minutes: 0,
        allocatedMinutes: 0,
        completedAt: new Date(2026, 10, 19, 9).toISOString(),
      },
    ],
  };
  const items = computedCalendarItems(placement, month, subjectCopy);
  assert.deepEqual(placed(items), [
    ['Studio: Chimica', '2026-11-12', 'Studio, fatto'],
    ['Studio: Chimica, 1 h', '2026-11-19', 'Studio'],
    ['Studio: Chimica, 3 h', '2026-11-18', 'Studio'],
    ['Studio: Fisica, 1 h 30', '2026-11-19', 'Studio'],
  ]);
  assert.equal(
    items.some((item) => item.day === '2026-11-20' || item.day === '2026-11-21'),
    false,
  );
  assert.ok(items.every((item) => item.href === '/desk/studio' && item.kind === 'study'));
  assert.equal(new Set(items.map((item) => item.id)).size, items.length);
});

void test('a day with only completed blocks keeps its planned duration from place in the calendar fold', () => {
  const doneMorning = new Date(2026, 10, 12, 10).toISOString();
  const doneAfternoon = new Date(2026, 10, 12, 16).toISOString();
  const placement = place(
    [
      {
        planId: 'p',
        id: 'D1',
        subject: 'chem',
        title: 'Chimica giorno 1',
        blocks: [
          { id: 'b1', title: 'Mattino', steps: [{ id: 's1', text: 'Uno', minutes: 60 }] },
          { id: 'b2', title: 'Pomeriggio', steps: [{ id: 's2', text: 'Due' }] },
        ],
      },
    ],
    [
      { planId: 'p', kind: 'step', id: 's1', value: 'done' },
      { planId: 'p', kind: 'stepAt', id: 's1', value: doneMorning },
      { planId: 'p', kind: 'step', id: 's2', value: 'done' },
      { planId: 'p', kind: 'stepAt', id: 's2', value: doneAfternoon },
    ],
    { hours: 10, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:chem': 100 } },
    { focusMinutes: 30, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 },
    '2026-11-15',
  );
  const items = computedCalendarItems(placement, month, copy);
  assert.deepEqual(placed(items), [['Studio: Chimica, 1 h 30', '2026-11-12', 'Studio, fatto']]);
});

const day = (key: string, done = false, doneAt: string | null = null) => ({
  key,
  title: key,
  subject: 'p:chem',
  done,
  doneAt,
});
const copy = { open: 'Studio', done: 'Studio, fatto', subject: () => 'Chimica' };
const month = { from: '2026-11-01', to: '2026-11-30' };
const placed = (items: ReturnType<typeof studyCalendarItems>) =>
  items.map((item) => [item.title, item.day, item.label]);

void test('a done day stays where it was done; open days slide one a day from today, the current first', () => {
  const index = {
    current: 'p/C05',
    days: [day('p/C03', true, new Date(2026, 10, 12, 18).toISOString()), day('p/C04'), day('p/C05'), day('p/C06')],
    hiddenDays: [day('p/X01', true, new Date(2026, 10, 3, 9).toISOString())],
  };
  assert.deepEqual(placed(studyCalendarItems(index, '2026-11-15', month, copy)), [
    ['p/C03', '2026-11-12', 'Studio, fatto'],
    ['p/X01', '2026-11-03', 'Studio, fatto'],
    ['p/C05', '2026-11-15', 'Studio'],
    ['p/C04', '2026-11-16', 'Studio'],
    ['p/C06', '2026-11-17', 'Studio'],
  ]);
  // Tomorrow the same open days have slid by one.
  assert.deepEqual(placed(studyCalendarItems(index, '2026-11-16', month, copy)).slice(2), [
    ['p/C05', '2026-11-16', 'Studio'],
    ['p/C04', '2026-11-17', 'Studio'],
    ['p/C06', '2026-11-18', 'Studio'],
  ]);
});

void test('a day done today keeps today, so the open ones start tomorrow; outside the range nothing shows', () => {
  const index = {
    current: null,
    days: [day('p/C01', true, new Date(2026, 10, 15, 11).toISOString()), day('p/C02'), day('p/C03', true)],
    hiddenDays: [],
  };
  // A done day with no recorded time (done before doneAt existed) has no place.
  assert.deepEqual(placed(studyCalendarItems(index, '2026-11-15', month, copy)), [
    ['p/C01', '2026-11-15', 'Studio, fatto'],
    ['p/C02', '2026-11-16', 'Studio'],
  ]);
  assert.deepEqual(studyCalendarItems(index, '2026-11-15', { from: '2026-10-01', to: '2026-10-31' }, copy), []);
});
