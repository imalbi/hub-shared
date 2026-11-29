import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listing } from './fake-smat.ts';
import { context, input } from './list-source-test.ts';
import { createSmatSource } from './smat.ts';
void test('SMAT closed archive is complete with zero cards and never fetches PDFs or login', async () => {
  let calls = 0;
  const result = await createSmatSource().search(
    input,
    context(async () => {
      calls++;
      return new Response(listing(true));
    }),
  );
  assert.equal(calls, 1);
  assert.equal(result.complete, true);
  assert.deepEqual(result.cards, []);
});

void test('SMAT missing location stays unknown and multi-profile details remain incomplete without PDF requests', async () => {
  let calls = 0;
  const result = await createSmatSource().search(
    input,
    context(async () => {
      calls++;
      return new Response(listing().replace('<p>Sede di lavoro: Exampleville</p>', ''));
    }),
  );
  assert.equal(calls, 1);
  assert.equal(result.complete, true);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0]?.location, '');
  assert.equal(result.cards[0]?.detailsMissing, true);
  assert.match(result.cards[0]?.description ?? '', /Profilo elettrico su diploma/u);
  assert.match(result.cards[0]?.description ?? '', /Profilo ingegnere su laurea/u);
});

void test('SMAT HTTP 403 remains an incomplete safe failure without PDF or login fallback', async () => {
  let calls = 0;
  const result = await createSmatSource().search(
    input,
    context(async () => {
      calls++;
      return new Response('Untrusted response body', { status: 403 });
    }),
  );
  assert.equal(calls, 1);
  assert.deepEqual(result.cards, []);
  assert.equal(result.complete, false);
  assert.equal(result.error?.message, 'smat: HTTP 403');
});
