import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createStudyBriefSource } from './brief-source.ts';

const input = {
  days: [
    {
      date: '2026-12-17',
      blocks: [
        { subject: 'fisica', title: 'Lezione di fisica', minutes: 50, allocatedMinutes: 40 },
        { subject: 'chimica', title: 'Ripasso di chimica', minutes: 30 },
        { subject: 'analisi', title: 'Esercizi di analisi' },
      ],
    },
    { date: '2026-12-18', blocks: [{ subject: 'fisica', title: 'Problemi di fisica', minutes: 60 }] },
  ],
  deadlines: [
    { planTitle: 'Chimica', deadline: '2026-12-19' },
    { planTitle: 'Fisica', deadline: '2026-12-17' },
    { planTitle: 'Analisi', deadline: '2026-12-21' },
    { planTitle: 'Storia', deadline: '2026-12-10' },
    { planTitle: 'Inglese', deadline: null },
  ],
};

void test('the day lists its deadlines first, then its study blocks with minutes', () => {
  const source = createStudyBriefSource(() => input);
  assert.deepEqual(source.items('2026-12-17'), [
    { text: 'Scadenza Fisica il 17/12', time: null },
    { text: 'Scadenza Chimica il 19/12', time: null },
    { text: 'Studio fisica: 1 blocco, 40 min (Lezione di fisica)', time: null },
    { text: 'Studio chimica: 1 blocco, 30 min (Ripasso di chimica)', time: null },
    { text: 'Studio analisi: 1 blocco (Esercizi di analisi)', time: null },
  ]);
});

void test('deadlines reach three days after the day, never earlier, and a plan without one is skipped', () => {
  const source = createStudyBriefSource(() => input);
  const texts = source.items('2026-12-18').map((item) => item.text);
  assert.deepEqual(texts, [
    'Scadenza Chimica il 19/12',
    'Scadenza Analisi il 21/12',
    'Studio fisica: 1 blocco, 1 h (Problemi di fisica)',
  ]);
  assert.ok(!texts.some((text) => text.includes('Storia') || text.includes('Inglese')));
});

void test('a day with nothing planned and no deadline in reach gives no items', () => {
  const source = createStudyBriefSource(() => input);
  assert.deepEqual(source.items('2026-12-30'), []);
});

void test('a block with no minutes at all has no minutes label', () => {
  const source = createStudyBriefSource(() => ({
    days: [{ date: '2026-12-17', blocks: [{ subject: 'x', title: 'Solo titolo', minutes: 0 }] }],
    deadlines: [],
  }));
  assert.deepEqual(source.items('2026-12-17'), [{ text: 'Studio x: 1 blocco (Solo titolo)', time: null }]);
});

void test('a full day is one line per subject with the time of every block', () => {
  const blocks = Array.from({ length: 7 }, (_, i) => ({ subject: 'Chimica', title: `F${i + 1}`, minutes: 30 }));
  const source = createStudyBriefSource(() => ({ days: [{ date: '2026-12-17', blocks }], deadlines: [] }));
  assert.deepEqual(source.items('2026-12-17'), [
    { text: 'Studio Chimica: 7 blocchi, 3 h 30 (F1, F2, F3 e altri 4)', time: null },
  ]);
});
