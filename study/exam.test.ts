import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isDontKnow, orderGroups, pageGroups, pageKey, quoteOnPage, sessionStep, type ExamFile } from './exam.ts';

const page = `La fotosintesi trasforma l’energia luminosa in energia chi-
mica. Il processo avviene nei cloro-
plasti   delle cellule, e la reazione “luce dipendente” precede il ciclo di Calvin.
La radice assorbe acqua ﬁno al fusto e la pianta è auto-
sufficiente.`;

void test('A1: a quote counts only when it is on the page, whatever its spacing and typography', () => {
  for (const quote of [
    "trasforma l'energia luminosa in energia chimica.",
    'IL PROCESSO AVVIENE NEI CLOROPLASTI DELLE CELLULE',
    'la reazione "luce dipendente" precede il ciclo di Calvin',
    'La radice assorbe acqua fino al fusto',
    // A compound split at its own hyphen reads either way.
    'e la pianta è auto-sufficiente',
    'trasforma l’energia luminosa in energia chi-\nmica',
  ])
    assert.equal(quoteOnPage(quote, page), true, quote);
  assert.equal(quoteOnPage('trasforma l’energia termica in energia chimica', page), false);
  assert.equal(quoteOnPage('Il processo avviene nei mitocondri delle cellule', page), false);
  // Too short to prove anything, even though it is there.
  assert.equal(quoteOnPage('nei cloroplasti', page), false);
  assert.equal(quoteOnPage('', page), false);
  // A minus sign is not a spacing difference.
  assert.equal(
    quoteOnPage('il risultato finale vale x1 per ogni valore', 'il risultato finale vale x-1 per ogni valore'),
    false,
  );
});

const long = (label: string) => `${label} ${'parola '.repeat(200)}`;
const file = (path: string, count: number): ExamFile => ({
  folder: 0,
  path,
  file: path,
  pages: Array.from({ length: count }, (_, index) => long(`${path} ${index + 1}`)),
});
const label = (group: ReturnType<typeof pageGroups>[number]) =>
  `${group.path}:${group.pages.map((p) => p.page).join(',')}`;

void test('only pages with enough text are asked about, short neighbours together', () => {
  const short = 'breve ma con abbastanza testo per una domanda. '.repeat(6);
  const groups = pageGroups([{ folder: 0, path: 'a', file: 'a', pages: ['Indice', short, short, short, '   '] }]);
  assert.deepEqual(groups.map(label), ['a:2,3', 'a:4']);
});

void test('A2: pages are spread, recently studied first, just asked last, none repeated', () => {
  const groups = pageGroups([file('a', 4), file('b', 4)]);
  const spread = orderGroups(groups).map(label);
  assert.deepEqual(spread, ['a:1', 'b:1', 'a:3', 'b:3', 'a:2', 'b:2', 'a:4', 'b:4']);
  assert.equal(new Set(spread).size, groups.length);
  const now = Date.now();
  const ordered = orderGroups(groups, {
    now,
    recent: new Set([pageKey('b', 4), pageKey('a', 2)]),
    lastAsked: new Map([
      [pageKey('a', 2), now - 1000],
      [pageKey('a', 1), now - 30 * 24 * 60 * 60 * 1000],
    ]),
  }).map(label);
  assert.equal(ordered[0], 'b:4');
  assert.equal(ordered.at(-2), 'a:1');
  assert.equal(ordered.at(-1), 'a:2');
  // A step that names a whole file makes every page of it recent.
  assert.deepEqual(
    orderGroups(groups, { recent: new Set(['b']) })
      .map(label)
      .slice(0, 4),
    ['b:1', 'b:3', 'b:2', 'b:4'],
  );
});

void test('a session asks, waits for the judgment and ends after its main questions', () => {
  const main = { followUp: false, judged: true };
  assert.equal(sessionStep(2, []), 'question');
  assert.equal(sessionStep(2, [{ followUp: false, judged: false }]), 'answer');
  assert.equal(sessionStep(2, [main]), 'question');
  assert.equal(sessionStep(2, [main, main]), 'done');
  assert.equal(sessionStep(1, [main, { followUp: true, judged: false }]), 'answer');
  assert.equal(sessionStep(2, [main, { followUp: true, judged: true }]), 'question');
});

void test('"non lo so" is recognised, an answer that starts like it is not', () => {
  for (const answer of ['Non lo so', 'non so.', ' BOH ', 'non ricordo...', 'Non ne ho idea'])
    assert.equal(isDontKnow(answer), true, answer);
  for (const answer of ['Non so se vale, ma direi che il rango è due', 'non lo so bene: forse la clorofilla'])
    assert.equal(isDontKnow(answer), false, answer);
});
