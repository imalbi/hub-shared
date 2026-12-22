import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitLinks } from './links.ts';

const link = (href: string, site: string) => ({ href, site });

void test('a URL becomes a link named after its real host, without www', () => {
  assert.deepEqual(splitLinks('Vai su https://www.example.org/a?b=1 ora'), [
    'Vai su ',
    link('https://www.example.org/a?b=1', 'example.org'),
    ' ora',
  ]);
  assert.deepEqual(splitLinks('http://example.com@evil.example/x'), [
    link('http://example.com@evil.example/x', 'evil.example'),
  ]);
  assert.deepEqual(splitLinks('https://esempiò.example'), [
    link('https://xn--esempi-8wa.example/', 'xn--esempi-8wa.example'),
  ]);
});

void test('trailing punctuation and unmatched closing brackets stay outside', () => {
  assert.deepEqual(splitLinks('(vedi https://example.org/a), poi <https://example.org/b>.'), [
    '(vedi ',
    link('https://example.org/a', 'example.org'),
    '), poi <',
    link('https://example.org/b', 'example.org'),
    '>.',
  ]);
  assert.deepEqual(splitLinks('https://example.org/wiki/A_(b)!?'), [
    link('https://example.org/wiki/A_(b)', 'example.org'),
    '!?',
  ]);
});

void test('other schemes and unparsable addresses stay text', () => {
  for (const text of ['javascript:alert(1)', 'mailto:a@example.org', 'ftp://example.org', 'https://', 'http://[x', ''])
    assert.deepEqual(splitLinks(text), text ? [text] : []);
});

void test('a 1 MB body is split in linear time', () => {
  for (const unit of ['http://', 'https://a.example/)', 'https://a.example ', ').']) {
    const start = performance.now();
    splitLinks(`https://a.example/${unit.repeat(Math.ceil(1_000_000 / unit.length))}`);
    assert.ok(performance.now() - start < 2000, unit);
  }
});
