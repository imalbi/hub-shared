import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildMaterialContext, STUDY_CONTEXT_CHARS } from './specialist.ts';

const pdf = (file: string, pages: string[]) => ({ subject: 'Chimica', title: `Dispensa ${file}`, file, pages });

void test('every page carries its file and page number, an empty page is skipped without shifting the others', () => {
  const context = buildMaterialContext([pdf('legami.pdf', ['Legame ionico', '', 'Legame covalente'])], 5000);
  const first = context.indexOf('[legami.pdf, pagina 1]');
  const third = context.indexOf('[legami.pdf, pagina 3]');
  assert.ok(first >= 0 && context.indexOf('Legame ionico') > first && context.indexOf('Legame ionico') < third);
  assert.ok(context.indexOf('Legame covalente') > third);
  assert.equal(context.includes('pagina 2]'), false);
  assert.ok(context.includes('Chimica'));
  assert.equal(context.includes('Non letto'), false);
});

void test('a note is cited by its title', () => {
  const context = buildMaterialContext([{ subject: 'Chimica', title: 'Appunti moli', note: 'Una mole è...' }], 5000);
  assert.ok(context.includes('[nota: Appunti moli]'));
  assert.ok(context.includes('Una mole è...'));
});

void test('a file over the cap is left out whole and named before the text; a smaller one after it still fits', () => {
  const context = buildMaterialContext(
    [pdf('a.pdf', ['a'.repeat(600)]), pdf('grande.pdf', ['b'.repeat(900)]), pdf('c.pdf', ['c'.repeat(100)])],
    1400,
  );
  assert.ok(context.length <= 1400);
  assert.ok(context.includes('a'.repeat(600)));
  assert.ok(context.includes('c'.repeat(100)));
  assert.equal(context.includes('bbb'), false);
  const missing = context.indexOf('Non letto: grande.pdf');
  assert.ok(missing >= 0 && missing < context.indexOf('[a.pdf, pagina 1]'));
});

void test('a single file larger than the cap keeps its first pages and says from which page it stops', () => {
  const pages = Array.from({ length: 5 }, (_, index) => `${index + 1}`.repeat(400));
  const context = buildMaterialContext([pdf('lungo.pdf', pages)], 1200);
  assert.ok(context.length <= 1200);
  assert.ok(context.includes('[lungo.pdf, pagina 2]'));
  assert.equal(context.includes('[lungo.pdf, pagina 3]'), false);
  assert.match(context, /Non letto: lungo\.pdf, da pagina 3/);
});

void test('a file that cannot be read is named with the reason, in words', () => {
  const problem = (file: string, reason: 'missing-tool' | 'no-text' | 'too-large' | 'unreadable' | 'missing-file') => ({
    subject: 'Chimica',
    title: file,
    file,
    problem: reason,
  });
  const context = buildMaterialContext(
    [
      problem('a.pdf', 'missing-tool'),
      problem('b.pdf', 'no-text'),
      problem('c.pdf', 'too-large'),
      problem('d.pdf', 'unreadable'),
      problem('e.pdf', 'missing-file'),
    ],
    5000,
  );
  for (const file of ['a', 'b', 'c', 'd', 'e']) assert.match(context, new RegExp(`Non letto: ${file}\\.pdf \\(.+\\)`));
  assert.equal(/missing-tool|no-text|too-large|unreadable|missing-file/.test(context), false);
});

void test('with nothing to read it says so', () => {
  assert.match(buildMaterialContext([], 5000), /Nessun materiale/);
  assert.ok(STUDY_CONTEXT_CHARS <= 40_000);
});

void test('a nearly full context names every file, read or not', () => {
  for (let length = 900; length <= 1000; length++) {
    const context = buildMaterialContext([pdf('a.pdf', ['a'.repeat(length)]), pdf('b.pdf', ['b'.repeat(500)])], 1000);
    assert.ok(context.length <= 1000);
    for (const name of ['a.pdf', 'b.pdf']) assert.ok(context.includes(name), `${name} at ${length}`);
  }
});
