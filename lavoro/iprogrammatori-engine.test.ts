import assert from 'node:assert/strict';
import { test } from 'node:test';
import { iprogrammatoriDetail, iprogrammatoriFeed } from './fake-iprogrammatori.ts';
import { createIprogrammatoriSource, IPROGRAMMATORI_PAGE_SIZE } from './iprogrammatori.ts';
import { context, input } from './list-source-test.ts';
import { requestUrl } from './test-http.ts';

void test('DEV6 iprogrammatori honors maxPages cap, category/region filters, isKnown skip, and 500 fallback', async () => {
  const many = Array.from({ length: IPROGRAMMATORI_PAGE_SIZE + 3 }, (_, index) => ({
    title: `Role ${index + 1}`,
    url: `https://www.iprogrammatori.it/lavoro/ricerca_role_${index + 1}.aspx`,
    company: 'Alpha Srl',
    category: 'Sviluppo Web',
    description: '<p>Exampleville TypeScript</p>',
  }));
  const capped = await createIprogrammatoriSource().search(
    input,
    context(async () => new Response(iprogrammatoriFeed(many)), {
      iprogrammatori: { categories: ['sviluppo'], regions: ['exampleville'], maxPages: 1 },
    }),
  );
  assert.equal(capped.cards.length, IPROGRAMMATORI_PAGE_SIZE);
  assert.equal(capped.complete, false);

  const fetched: string[] = [];
  const ctx = context(
    async (req) => {
      const url = requestUrl(req);
      fetched.push(url);
      if (url.endsWith('.xml')) {
        return new Response(
          iprogrammatoriFeed([
            {
              title: 'Known Role',
              url: 'https://www.iprogrammatori.it/lavoro/ricerca_known_1.aspx',
              description: '',
            },
            {
              title: 'Broken Detail Role',
              url: 'https://www.iprogrammatori.it/lavoro/ricerca_broken_2.aspx',
              description: '',
            },
            {
              title: 'Healthy Detail Role',
              url: 'https://www.iprogrammatori.it/lavoro/ricerca_healthy_3.aspx',
              description: '',
            },
          ]),
        );
      }
      if (url.includes('broken_2')) return new Response('error', { status: 500 });
      return new Response(iprogrammatoriDetail());
    },
    { iprogrammatori: { maxPages: 2 } },
  );
  ctx.isKnown = (url) => url.includes('known_1');
  const result = await createIprogrammatoriSource().search(input, ctx);
  assert.equal(result.complete, true);
  assert.equal(
    fetched.some((url) => url.includes('known_1')),
    false,
  );
  assert.equal(result.cards.length, 3);
  assert.equal(result.cards[0]?.detailsMissing, true);
  assert.equal(result.cards[1]?.detailsMissing, true);
  assert.equal(result.cards[2]?.detailsMissing, undefined);
  assert.ok(result.cards[2]?.description?.includes('TypeScript'));
});

void test('RSS introduction does not suppress unseen detail metadata and requirements', async () => {
  const result = await createIprogrammatoriSource().search(
    input,
    context(
      async (req) =>
        new Response(
          requestUrl(req).endsWith('.xml')
            ? iprogrammatoriFeed([
                {
                  title: 'Developer',
                  url: 'https://www.iprogrammatori.it/lavoro/ricerca_role_1.aspx',
                  description: '<p>Opening paragraph</p>',
                },
              ])
            : `<main><dl><dt>Luogo lavoro</dt><dd>Exampleville</dd><dt>Modalità di lavoro</dt><dd>Remoto</dd><dt>Impegno</dt><dd>Full time</dd><dt>Retribuzione (lorda)</dt><dd>40000 EUR</dd><dt>Tipo di contratto</dt><dd>Indeterminato</dd></dl><section aria-labelledby="requirements-skills-title"><h2 id="requirements-skills-title">Requisiti</h2><ul><li>TypeScript</li></ul></section></main>`,
        ),
      { iprogrammatori: { maxPages: 1 } },
    ),
  );
  const card = result.cards[0];
  assert.equal(card?.location, 'Exampleville');
  assert.equal(card?.declaredMode, 'remote');
  for (const value of [
    'Impegno: Full time',
    'Retribuzione (lorda): 40000 EUR',
    'Tipo di contratto: Indeterminato',
    'TypeScript',
  ])
    assert.ok(card?.description?.includes(value), value);
});
