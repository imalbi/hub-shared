import assert from 'node:assert/strict';
import test from 'node:test';
import { dated, deadlineFacts, redoReceipt, rowTitle, stepNumbers } from './redo-labels.ts';

void test('step numbers read as one, a run or a list', () => {
  assert.deepEqual([[2], [2, 3, 4], [1, 3]].map(stepNumbers), ['passo 2', 'passi 2-4', 'passi 1, 3']);
  const block = { title: 'Tessuti', totalSteps: 2, openNumbers: [2] };
  assert.equal(rowTitle(block, 'done'), 'Tessuti, passo 1');
  assert.equal(rowTitle(block, 'open'), 'Tessuti, passo 2');
  assert.equal(rowTitle({ ...block, openNumbers: [] }, 'done'), 'Tessuti');
});

void test('dates take the Italian article', () => {
  assert.equal(dated('dal', '2027-01-29'), 'dal 29 gennaio');
  assert.equal(dated('il', '2027-03-08'), "l'8 marzo");
  assert.equal(dated('al', '2027-03-11'), "all'11 marzo");
  assert.equal(dated('al', '2027-02-01'), 'al 1° febbraio');
});

void test('a deadline that gets worse is a fact with a number, otherwise they stay as they are', () => {
  const plan = {
    planId: 'a',
    title: 'Algebra',
    deadline: '2027-01-29',
    endBefore: '2027-01-29',
    endAfter: '2027-02-01',
    lateBefore: 0,
    lateAfter: 40,
  };
  assert.deepEqual(deadlineFacts([plan]), [
    {
      key: 'a',
      title: 'Algebra: 40 min restano oltre la scadenza',
      text: 'La scadenza è il 29 gennaio. La fine stimata passa dal 29 gennaio al 1° febbraio.',
    },
  ]);
  // Late already, and not more than before: nothing changed.
  assert.equal(deadlineFacts([{ ...plan, lateBefore: 40 }])[0]?.title, 'Le scadenze restano come sono');
  assert.equal(deadlineFacts([{ ...plan, deadline: null }])[0]?.title, 'Nessuna scadenza impostata');
});

void test('the receipt says the time and where the blocks went', () => {
  const redo = { moved: ['a', 'b'], dates: ['2027-01-15'], added: 0 };
  assert.equal(redoReceipt(60, redo), 'Oggi 1 ora. 2 blocchi passati a venerdì 15.');
  assert.equal(redoReceipt(0, { ...redo, moved: ['a'] }), 'Oggi non studi altro. 1 blocco passato a venerdì 15.');
  assert.equal(
    redoReceipt(105, { ...redo, dates: ['2027-01-15', '2027-01-18'] }),
    'Oggi 1 h 45. 2 blocchi passati ai prossimi giorni.',
  );
  assert.equal(redoReceipt(120, { moved: [], dates: [], added: 1 }), 'Oggi 2 ore. 1 blocco aggiunto a oggi.');
});
