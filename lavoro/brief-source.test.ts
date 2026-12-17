import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLavoroBriefSource } from './brief-source.ts';
import type { MailTodoRow } from './mail-todos.ts';

const answer = (patch: Record<string, string>) => ({
  application: 'nessuna',
  confidence: 'bassa',
  kind: 'altro',
  why: 'Prova',
  interviewDate: '',
  interviewTime: '',
  interviewPlace: '',
  ask: '',
  deadline: '',
  ...patch,
});
let next = 0;
const row = (given: Record<string, string>, patch: Partial<MailTodoRow> = {}): MailTodoRow => ({
  id: ++next,
  subject: `Oggetto ${next}`,
  sender: 'carla@example.org',
  receivedAt: new Date(2026, 11, 15),
  checkedAt: new Date(2026, 11, 15),
  outcome: 'read',
  answer: answer(given),
  dismissedAt: null,
  answeredAt: null,
  ...patch,
});

void test('a to-do mail due on the day becomes one item with the ask and the sender', () => {
  const source = createLavoroBriefSource(() => [row({ ask: 'Mandare il codice fiscale', deadline: '2026-12-17' })]);
  assert.deepEqual(source.items('2026-12-17'), [
    { text: 'Da fare: Mandare il codice fiscale (carla@example.org)', time: null },
  ]);
});

void test('other days, no ask, no deadline, dismissed, answered and invalid rows give nothing', () => {
  const source = createLavoroBriefSource(() => [
    row({ ask: 'Un altro giorno', deadline: '2026-12-18' }),
    row({ ask: '', deadline: '2026-12-17' }),
    row({ ask: 'Senza scadenza', deadline: '' }),
    row({ ask: 'Scartata', deadline: '2026-12-17' }, { dismissedAt: new Date(2026, 11, 16) }),
    row({ ask: 'Risposta', deadline: '2026-12-17' }, { answeredAt: new Date(2026, 11, 16) }),
    row({ ask: 'Non valida', deadline: '2026-12-17' }, { outcome: 'invalid', answer: null }),
  ]);
  assert.deepEqual(source.items('2026-12-17'), []);
});

void test('two mails due the same day keep the order of the rows', () => {
  const source = createLavoroBriefSource(() => [
    row({ ask: 'Prima', deadline: '2026-12-17' }),
    row({ ask: 'Seconda', deadline: '2026-12-17' }),
  ]);
  assert.deepEqual(
    source.items('2026-12-17').map((item) => item.text),
    ['Da fare: Prima (carla@example.org)', 'Da fare: Seconda (carla@example.org)'],
  );
});
