import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iprogrammatoriDetail, iprogrammatoriFeed } from './fake-iprogrammatori.ts';
import { readIprogrammatoriDetail, readIprogrammatoriFeed } from './iprogrammatori.ts';

void test('DEV6 readIprogrammatoriFeed parses creator, category, description, and missing descriptions', () => {
  const entries = readIprogrammatoriFeed(
    iprogrammatoriFeed([
      {
        title: 'TypeScript Developer',
        url: 'https://www.iprogrammatori.it/lavoro/ricerca_ts_1.aspx',
        company: 'Alpha Srl',
        category: 'Sviluppo Web',
        description: '<p>TypeScript e Docker.</p>',
      },
      {
        title: 'Backend Engineer',
        url: 'https://www.iprogrammatori.it/lavoro/ricerca_be_2.aspx',
        company: 'Beta Srl',
        category: 'Backend',
        description: '',
      },
    ]),
  );
  assert.equal(entries.length, 2);
  assert.deepEqual(entries[0]?.categories, ['Sviluppo Web']);
  assert.equal(entries[0]?.card.company, 'Alpha Srl');
  assert.equal(entries[0]?.card.site, 'iprogrammatori');
  assert.equal(entries[0]?.card.description, 'TypeScript e Docker.');
  assert.equal(entries[0]?.card.detailsMissing, undefined);
  assert.equal(entries[1]?.card.detailsMissing, true);
  assert.equal(
    readIprogrammatoriDetail(iprogrammatoriDetail()).text,
    'Descrizione completa con TypeScript e Docker in Exampleville.',
  );
});

void test('readIprogrammatoriFeed rejects truncated XML', () => {
  assert.throws(
    () =>
      readIprogrammatoriFeed(
        '<rss><channel><item><title>X</title><link>https://www.iprogrammatori.it/1</link></item></channel>',
      ),
    /iprogrammatori: the feed layout changed/,
  );
});
