import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agencyEngineTests } from './agency-engine-test.ts';
import { createGigroupSource } from './gigroup.ts';
import { listing, detail } from './fake-gigroup.ts';
import { context, input } from './list-source-test.ts';

void test('gigroup answers a filter with no postings with a 404 results page: an empty listing, not a failure', async () => {
  const search = (body: string) =>
    createGigroupSource().search(
      input,
      context(async () => new Response(body, { status: 404 }), {
        gigroup: { cities: ['exampleville'], functions: ['ict'], maxPages: 3 },
      }),
    );
  const empty = await search(listing([]));
  assert.equal(empty.error, undefined);
  assert.deepEqual(empty.cards, []);
  // The page itself gone, or a 404 that still lists something: a failure as before.
  assert.equal((await search('<h1>Pagina non trovata</h1>')).error?.message, 'gigroup: HTTP 404');
  assert.equal((await search(listing([1]))).error?.message, 'gigroup: HTTP 404');
});

agencyEngineTests({
  site: 'gigroup',
  source: createGigroupSource,
  settings: { cities: ['exampleville'], functions: ['ict'], maxPages: 3 },
  listing,
  detail,
  isDetail: (url) => url.includes('/offerte-lavoro-dettaglio/'),
});
