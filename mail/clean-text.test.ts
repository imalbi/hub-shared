import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cleanText } from './clean-text.ts';

const kept = (text: string) => assert.equal(cleanText(text), text);

void test('named and numeric entities are decoded, invalid ones stay', () => {
  assert.equal(cleanText('Prezzo&nbsp;10&euro; &#x25CB; &#9675; &amp; fine&semi;'), 'Prezzo 10€ ○ ○ & fine;');
  kept('AT&T, a&b; &nonsense; &notit; &#0; &#x110000; &#xD800; &amp senza punto e virgola');
});

void test('a leaked style sheet is dropped with its at-rules', () => {
  const css = [
    '@media only screen and (max-width: 600px) {',
    '  .full { width: 100% !important; }',
    '  td[class="hide"] { display: none !important }',
    '}',
    '/* client hacks */',
    'body, table { margin: 0; }',
  ].join('\n');
  assert.equal(cleanText(`Recensisci\n${css}\nCiao Mario`), 'Recensisci\n\nCiao Mario');
  assert.equal(cleanText('.a { color: red !important; margin: 0 !important; } Ciao'), 'Ciao');
});

void test('attribute text leaked after a link is dropped, the link stays', () => {
  assert.equal(
    cleanText('Apri https://example.org/a?x=1&y=2" style="color: black; text-decoration: none;" target="_blank"> ora'),
    'Apri https://example.org/a?x=1&y=2 ora',
  );
  assert.equal(cleanText('<https://example.org/b> class="btn" width="20"'), '<https://example.org/b>');
  assert.equal(cleanText('https://example.org/c\n" style="color: black;">Leggi'), 'https://example.org/c\nLeggi');
});

void test('image placeholders are dropped', () => {
  assert.equal(cleanText('[image: Logo]\n[cid:logo001@example.org]\n[image]\nCiao'), 'Ciao');
  assert.equal(cleanText('[image: Sito] <https://example.org/>'), '<https://example.org/>');
});

void test('blank runs, layout spacing and trailing spaces collapse', () => {
  assert.equal(cleanText('  Uno  \r\n&nbsp;\r\n \u200c\u034f \n\n\n\tDue\t\t tre  \n'), 'Uno\n\nDue tre');
});

void test('text that only looks similar is untouched', () => {
  kept('Se a < b e c > d allora costa 12,50 € (-20%).');
  kept('> Ciao,\n> ti rispondo sotto.\n\nVa bene.');
  kept('Nel foglio metti .btn { color: red !important; margin: 0 !important; } e ricarica.');
  kept('.btn {\ncolor: red;\n}');
  kept('.btn { color: red !important; }');
  kept('Ecco la correzione:\n@media print { a { color: red !important; } }');
  kept('@media resta una parola { non chiusa');
  kept('const price = {\nvalue: 1,\n};');
  kept('function f() {\nreturn a ? b : c;\n}');
  kept('Scrivi <a href="https://example.org" class="btn">qui</a> e usa style="color: red".');
  kept('La classe class="x" va tolta; vedi array[image] e [1].');
});

void test('a 1 MB hostile body is cleaned in linear time', () => {
  const bodies = [
    'a {\n',
    '{',
    '@media x {',
    '.a { b: c; }\n',
    '/*\n',
    '" style="',
    'http://x" class="y"',
    'http://',
    '[image: ',
    ' \n',
    '&',
    '&#',
    'x\u200c',
  ].map((unit) => unit.repeat(Math.ceil(1_000_000 / unit.length)));
  for (const unit of ['\n', '/*x*/\n', '<!--\n', '/*\n']) bodies.push(`a {}\n${unit.repeat(1_000_000 / unit.length)}`);
  bodies.push(Array.from({ length: 100_000 }, (_, index) => `&n${index};`).join(''));
  for (const body of bodies) {
    const start = performance.now();
    cleanText(body);
    assert.ok(performance.now() - start < 2000, body.slice(0, 20));
  }
});
