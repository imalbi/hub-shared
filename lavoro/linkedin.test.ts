import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLinkedinSource } from './linkedin.ts';
import { capturingLog, createHarness, silentLog, testProfile } from './harness.ts';
import { createFakeSource, makeCard } from './fake-source.ts';
import type { SearchInput, SourceContext } from './source.ts';
import { requestUrl } from './test-http.ts';

const input: SearchInput = {
  query: { name: 'Example', keywords: 'backend', indeedTerms: [] },
  location: 'Italy',
  hoursOld: 36,
  maxResults: 20,
  knownPagesToStop: 1,
};
const card = (id: number) =>
  `<li class="base-search-card" data-entity-urn="urn:li:jobPosting:${id}"><h3>Developer ${id}</h3><h4>Company</h4><span class="job-search-card__location">Italy</span><time datetime="2026-11-01"></time></li>`;

function setup(replies: Response[]) {
  let now = 0;
  const waits: number[] = [];
  const urls: string[] = [];
  const profile = testProfile();
  Object.assign(profile.search.linkedin, {
    experience: [],
    minIntervalSeconds: 4,
    backoffSeconds: 30,
    maxBackoffSeconds: 120,
    maxAttempts: 3,
    maxConsecutive429: 3,
    retryBudgetSeconds: 300,
  });
  const context: SourceContext = {
    signal: new AbortController().signal,
    fetch: async (url) => {
      urls.push(requestUrl(url));
      return replies.shift() ?? new Response('', { status: 500 });
    },
    now: () => now,
    sleep: async (ms) => {
      waits.push(ms);
      now += ms;
    },
    log: silentLog,
    isKnown: () => false,
    limits: profile.search,
    sources: profile.sources,
  };
  return { context, waits, urls };
}

void test('consecutive 429 stops queued LinkedIn searches once while another site completes', async () => {
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin', 'indeed'];
    p.search.queries = Array.from({ length: 8 }, (_, i) => ({
      ...p.search.queries[0],
      name: `Search ${i}`,
      keywords: `keyword ${i}`,
    }));
    Object.assign(p.search.linkedin, { maxConsecutive429: 2, maxAttempts: 3 });
  });
  const { log, records } = capturingLog();
  let requests = 0;
  let other = 0;
  const h = createHarness({
    profile,
    log,
    sources: [
      createLinkedinSource({ random: () => 0 }),
      {
        name: 'indeed',
        kind: 'search',
        search: async () => {
          other++;
          return { cards: [] };
        },
      },
    ],
    fetch: async () => {
      requests++;
      return new Response('', { status: 429 });
    },
  });
  const result = await h.collect();
  assert.equal(requests, 2);
  assert.equal(other, 8);
  assert.equal(result.progresses.at(-1)?.searchesDone, 16);
  assert.equal(result.progresses.at(-1)?.queuedSearches, 0);
  assert.equal(records.filter((record) => record.fields === 'linkedin: rate-limit').length, 1);
});

void test('reads cards and search parameters, then cleans the description', async () => {
  const h = setup([
    new Response(card(1)),
    new Response('<div class="show-more-less-html__markup"><p>TypeScript</p><script>bad</script></div>'),
  ]);
  const source = createLinkedinSource({ random: () => 0 });
  const result = await source.search(input, h.context);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0]?.url, 'https://www.linkedin.com/jobs/view/1');
  const params = new URL(h.urls[0] ?? '').searchParams;
  assert.equal(params.get('f_TPR'), 'r129600');
  assert.equal(params.get('keywords'), 'backend');
  assert.ok(!params.has('f_E'));
  assert.deepEqual(await source.describe?.(result.cards[0], h.context), {
    text: 'TypeScript',
    html: '<p>TypeScript</p>',
  });
  assert.equal(h.urls[1], 'https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/1');
  assert.deepEqual(h.waits, [4000]);
});

void test('retries 429 with exponential backoff and preserves partial pages on failure', async () => {
  const h = setup([
    new Response('', { status: 429 }),
    new Response('', { status: 429 }),
    new Response(Array.from({ length: 10 }, (_, i) => card(i)).join('')),
    new Response('', { status: 500 }),
  ]);
  h.context.limits.linkedin.maxConsecutive429 = 4;
  const result = await createLinkedinSource({ random: () => 0 }).search(input, h.context);
  assert.equal(result.cards.length, 10);
  assert.match(result.error?.message ?? '', /HTTP 500/);
  assert.ok(h.waits.includes(30000));
  assert.ok(h.waits.includes(60000));
  assert.equal(h.urls.length, 4);
});

void test('retry-after seconds and dates win; excessive waits block subsequent requests', async () => {
  for (const header of ['90', new Date(90000).toUTCString()]) {
    const h = setup([new Response('', { status: 429, headers: { 'Retry-After': header } }), new Response(card(1))]);
    const source = createLinkedinSource({ random: () => 0 });
    assert.equal((await source.search(input, h.context)).cards.length, 1);
    assert.ok(h.waits.includes(90000));
  }
  const h = setup([new Response('', { status: 429, headers: { 'Retry-After': '3600' } }), new Response(card(1))]);
  const source = createLinkedinSource({ random: () => 0 });
  assert.ok((await source.search(input, h.context)).error);
  assert.ok((await source.search(input, h.context)).error);
  assert.equal(h.urls.length, 1);
  assert.deepEqual(h.waits, []);
});

void test('request and retry budgets and consecutive 429s stop later requests', async () => {
  for (const kind of ['requests', 'retries', 'consecutive'] as const) {
    const h = setup([
      new Response('', { status: 429 }),
      new Response('', { status: 429 }),
      new Response('', { status: 429 }),
    ]);
    if (kind === 'requests') h.context.limits.linkedin.maxRequests = 1;
    if (kind === 'retries') h.context.limits.linkedin.retryBudgetSeconds = 1;
    if (kind === 'consecutive') h.context.limits.linkedin.maxConsecutive429 = 1;
    const source = createLinkedinSource({ random: () => 0 });
    assert.ok((await source.search(input, h.context)).error);
    await assert.rejects(
      source.describe!(
        { url: 'https://www.linkedin.com/jobs/view/1', title: 'Dev', company: 'Co', location: '', site: 'linkedin' },
        h.context,
      ),
    );
    assert.equal(h.urls.length, 1);
  }
});

void test('paging stops on repeats, known cards and the result limit', async () => {
  const full = Array.from({ length: 10 }, (_, i) => card(i)).join('');
  for (const mode of ['repeat', 'known', 'limit'] as const) {
    const h = setup([new Response(full), new Response(full), new Response(full)]);
    if (mode === 'known') h.context.isKnown = () => true;
    const result = await createLinkedinSource({ random: () => 0 }).search(
      { ...input, maxResults: mode === 'limit' ? 3 : 50 },
      h.context,
    );
    assert.equal(result.cards.length, mode === 'limit' ? 3 : 10);
    assert.equal(h.urls.length, mode === 'repeat' ? 2 : 1);
  }
});

void test('empty markup and non-429 errors are not retried and messages stay safe', async () => {
  const h = setup([new Response(''), new Response('private body', { status: 403 })]);
  const source = createLinkedinSource({ random: () => 0 });
  assert.equal((await source.search(input, h.context)).cards.length, 0);
  const result = await source.search(input, h.context);
  assert.equal(result.error?.message, 'linkedin: HTTP 403');
  assert.equal(h.urls.length, 2);
});

void test('collection reports retry waits and a single summary while another source saves', async () => {
  const { log, records } = capturingLog();
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin', 'indeed'];
    p.search.linkedin.maxConsecutive429 = 1;
  });
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 }), createFakeSource({ catalog: () => [makeCard('indeed', 1)] })],
    profile,
    log,
    fetch: async () => new Response('', { status: 429 }),
  });
  const result = await h.collect();
  assert.equal(result.status, 'partial');
  assert.equal(
    h.db
      .select()
      .from((await import('./schema.ts')).jobs)
      .all().length,
    1,
  );
  assert.equal(records.filter((r) => r.message === 'LinkedIn throttle summary').length, 1);
});

void test('retry waits appear in collection progress', async () => {
  let calls = 0;
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin'];
  });
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 })],
    profile,
    fetch: async () => (++calls === 1 ? new Response('', { status: 429 }) : new Response('')),
  });
  const result = await h.collect('prova');
  assert.ok(result.progresses.some((p) => p.waitingSeconds === 20));
});

void test('card fields, omissions, overrides and cleaning use only invented data', async () => {
  const invalid =
    '<li class="base-search-card"><h3>x</h3><h4>y</h4></li><li class="base-search-card" data-entity-urn="urn:li:1"><h3></h3><h4>x</h4></li><li class="base-search-card" data-entity-urn="urn:li:2"><h3>x</h3><h4></h4></li>';
  const h = setup([new Response(card(55) + invalid), new Response('<html></html>')]);
  const source = createLinkedinSource({ random: () => 0 });
  const result = await source.search(
    { ...input, query: { ...input.query, geoId: '123', experience: [1, 3], workTypes: [2, 3] } },
    h.context,
  );
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0]?.company, 'Company');
  assert.equal(result.cards[0]?.location, 'Italy');
  assert.equal(result.cards[0]?.postedAt?.toISOString(), '2026-11-01T00:00:00.000Z');
  const params = new URL(h.urls[0]).searchParams;
  assert.deepEqual(
    [params.get('geoId'), params.get('f_E'), params.get('f_WT'), params.get('sortBy')],
    ['123', '1,3', '2,3', 'DD'],
  );
  assert.ok(source.describe);
  assert.equal(await source.describe(result.cards[0], h.context), '');
});

void test('a remote-only search declares its cards remote, a mixed one does not', async () => {
  const declared = async (workTypes: number[]) => {
    const h = setup([new Response(card(1)), new Response('<html></html>')]);
    const result = await createLinkedinSource({ random: () => 0 }).search(
      { ...input, query: { ...input.query, workTypes } },
      h.context,
    );
    return result.cards[0]?.declaredMode;
  };
  assert.equal(await declared([2]), 'remote');
  assert.equal(await declared([2, 3]), undefined);
  assert.equal(await declared([]), undefined);
});

void test('offset stops at 1000 and start advances by actual card count', async () => {
  const pages = Array.from(
    { length: 100 },
    (_, page) => new Response(Array.from({ length: 10 }, (_, n) => card(page * 10 + n)).join('')),
  );
  const h = setup(pages);
  h.context.limits.linkedin.maxRequests = 200;
  const result = await createLinkedinSource({ random: () => 0 }).search({ ...input, maxResults: 1200 }, h.context);
  assert.equal(result.cards.length, 1000);
  assert.equal(h.urls.length, 100);
  assert.equal(new URL(h.urls[99]).searchParams.get('start'), '990');
});

void test('a pause separates two LinkedIn searches, never the first one', async () => {
  const source = createLinkedinSource({ random: () => 0 });
  const h = setup([new Response(''), new Response('')]);
  h.context.limits.linkedin.searchPauseSeconds = 60;
  await source.search(input, h.context);
  assert.deepEqual(h.waits, []);
  await source.search(input, h.context);
  assert.deepEqual(h.waits, [60000]);
});

void test('a retry budget is shared across searches and a new signal starts fresh', async () => {
  const source = createLinkedinSource({ random: () => 0 });
  const h = setup([
    new Response('', { status: 429 }),
    new Response(''),
    new Response('', { status: 429 }),
    new Response(''),
  ]);
  h.context.limits.linkedin.retryBudgetSeconds = 30;
  assert.equal((await source.search(input, h.context)).error, undefined);
  assert.ok((await source.search(input, h.context)).error);
  assert.equal(h.urls.length, 3);
  const next = setup([new Response('', { status: 429 }), new Response('')]);
  next.context.limits.linkedin.retryBudgetSeconds = 30;
  assert.equal((await source.search(input, next.context)).error, undefined);
});

void test('three consecutive 429s stop the circuit and do not expose response content', async () => {
  const h = setup(Array.from({ length: 3 }, () => new Response('sensitive response', { status: 429 })));
  const result = await createLinkedinSource({ random: () => 0 }).search(input, h.context);
  assert.equal(h.urls.length, 3);
  assert.equal(result.error?.message, 'linkedin: consecutive HTTP 429');
  assert.doesNotMatch(result.error?.message ?? '', /sensitive|backend|https:/);
});

void test('stats report one search alone as deltas of the counters shared by the run', async () => {
  const page = (from: number) => Array.from({ length: 10 }, (_, i) => card(from + i)).join('');
  const h = setup([new Response(page(1)), new Response(page(11)), new Response(card(99))]);
  h.context.isKnown = (url) => Number(url.split('/').at(-1)) > 10;
  const source = createLinkedinSource({ random: () => 0 });
  const first = await source.search({ ...input, maxResults: 50 }, h.context);
  assert.deepEqual(first.stats, { pages: 2, cards: 20, requests: 2, limited: 0, stop: 'known' });
  const second = await source.search(input, h.context);
  assert.deepEqual(second.stats, { pages: 1, cards: 1, requests: 1, limited: 0, stop: 'known' });
});

void test('stats count a retried 429 as a limited request of the search', async () => {
  const h = setup([new Response('', { status: 429 }), new Response(card(1))]);
  const result = await createLinkedinSource({ random: () => 0 }).search(input, h.context);
  assert.deepEqual(result.stats, { pages: 1, cards: 1, requests: 2, limited: 1, stop: 'short' });
});

void test('stats of a blocked search report the error stop and every request spent', async () => {
  const h = setup(Array.from({ length: 3 }, () => new Response('', { status: 429 })));
  const result = await createLinkedinSource({ random: () => 0 }).search(input, h.context);
  assert.equal(result.blocked, true);
  assert.equal(result.error?.message, 'linkedin: consecutive HTTP 429');
  assert.deepEqual(result.stats, { pages: 0, cards: 0, requests: 3, limited: 3, stop: 'error' });
});

void test('the 900 second retry limit includes time spent waiting for the request interval', async () => {
  const h = setup([new Response('', { status: 429 }), new Response('', { status: 429 }), new Response(card(1))]);
  Object.assign(h.context.limits.linkedin, { minIntervalSeconds: 500, maxConsecutive429: 4, retryBudgetSeconds: 3600 });
  const result = await createLinkedinSource({ random: () => 0 }).search(input, h.context);
  assert.ok(result.error);
  assert.equal(h.urls.length, 2);
});

void test('a LinkedIn posting becomes eligible when only its description declares remote', async () => {
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin'];
  });
  let requests = 0;
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 })],
    profile,
    fetch: async () =>
      new Response(
        ++requests === 1
          ? card(1).replace('Developer 1', 'Frontend developer').replace('>Italy<', '>Otherville, Italy<')
          : '<div class="show-more-less-html__markup"><p>Fully remote and typescript</p></div>',
      ),
  });
  await h.collect();
  assert.equal(requests, 2);
  assert.equal((await import('./harness.ts')).rows(h.db).length, 1);
});

void test('a remote-only search keeps a posting whose card names only a town of the country', async () => {
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin'];
    Object.assign(p.search.linkedin, { workTypes: [2] });
  });
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 })],
    profile,
    fetch: async (url) =>
      new Response(
        requestUrl(url).includes('/jobs/view/') || requestUrl(url).includes('jobPosting/')
          ? '<div class="show-more-less-html__markup"><p>Typescript</p></div>'
          : card(1).replace('Developer 1', 'Frontend developer').replace('>Italy<', '>Milano<'),
      ),
  });
  await h.collect();
  assert.equal((await import('./harness.ts')).rows(h.db).length, 1);
});

void test('a foreign posting is rejected before any description request', async () => {
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin'];
  });
  let requests = 0;
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 })],
    profile,
    fetch: async () => {
      requests++;
      return new Response(
        card(1).replace('Developer 1', 'Frontend developer').replace('>Italy<', '>Faraway, Germany<'),
      );
    },
  });
  await h.collect();
  assert.equal(requests, 1);
  assert.equal((await import('./harness.ts')).rows(h.db).length, 0);
});

void test('an outside hybrid posting is excluded after description and counted by location', async () => {
  const { log, records } = capturingLog();
  const profile = testProfile((p) => {
    p.search.sites = ['linkedin'];
  });
  let requests = 0;
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 })],
    profile,
    log,
    fetch: async () =>
      new Response(
        ++requests === 1
          ? card(1).replace('Developer 1', 'Frontend developer').replace('>Italy<', '>Otherville, Italy<')
          : '<div class="show-more-less-html__markup"><p>Hybrid work and typescript</p></div>',
      ),
  });
  await h.collect();
  assert.equal(requests, 2);
  assert.equal((await import('./harness.ts')).rows(h.db).length, 0);
  assert.deepEqual(records.find((r) => r.message === 'Lavoro search ingested')?.fields, {
    site: 'linkedin',
    read: 1,
    fresh: 1,
    known: 0,
    tooOld: 0,
    outsideLocation: 1,
    lowTitle: 0,
    excludedRequirement: 0,
    listed: 0,
    excluded: 0,
  });
});

void test('blocked LinkedIn skips queued searches once while other sites finish', async () => {
  let requests = 0;
  const h = createHarness({
    sources: [createLinkedinSource({ random: () => 0 }), createFakeSource({ name: 'indeed', catalog: () => [] })],
    profile: testProfile((p) => {
      p.search.sites = ['linkedin', 'indeed'];
      p.search.queries = Array.from({ length: 8 }, (_, index) => ({
        name: `Query ${index}`,
        keywords: 'web',
        indeedTerms: [],
      }));
      p.search.pauseSeconds = 6;
      p.search.linkedin.maxConsecutive429 = 2;
    }),
    fetch: async () => {
      requests++;
      return new Response('private provider payload', { status: 429 });
    },
  });
  const result = await h.collect();
  assert.equal(requests, 2);
  assert.equal(result.progresses.at(-1)?.searchesDone, 16);
  assert.equal(result.progresses.at(-1)?.queuedSearches, 0);
  assert.deepEqual(result.progresses.at(-1)?.failures, ['linkedin: rate-limit']);
  assert.equal(h.pending(), 0);
});

void test('rate limiting never lowers a configured interval above thirty seconds', async () => {
  const h = setup([new Response('', { status: 429 }), new Response(''), new Response('')]);
  h.context.limits.linkedin.minIntervalSeconds = 60;
  const source = createLinkedinSource({ random: () => 0 });
  await source.search(input, h.context);
  const before = h.waits.length;
  await source.search(input, h.context);
  assert.ok(h.waits.slice(before).reduce((a, b) => a + b, 0) >= 60_000);
});

void test('a long Retry-After within the retry budget is waited out instead of blocking the source', async () => {
  const h = setup([new Response('', { status: 429, headers: { 'Retry-After': '400' } }), new Response(card(1))]);
  h.context.limits.linkedin.retryBudgetSeconds = 1000;
  const source = createLinkedinSource({ random: () => 0 });
  assert.equal((await source.search(input, h.context)).cards.length, 1);
  assert.ok(h.waits.includes(400000));
});

void test('finish returns one line of counts that tells list requests from detail requests', async () => {
  const h = setup([new Response(card(1)), new Response('<div class="show-more-less-html__markup">text</div>')]);
  const source = createLinkedinSource({ random: () => 0 });
  await source.search(input, h.context);
  await source.describe?.(makeCard('linkedin', 1, { url: 'https://www.linkedin.com/jobs/view/1' }), h.context);
  const line = source.finish?.(h.context);
  assert.equal(line, 'linkedin: totale 2 richieste, 1 di lista, 1 di dettaglio, 0 rifiuti 429, non bloccato');
});
