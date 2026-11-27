import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAtsSource } from './ats.ts';
import { MAX_SCRAPER_BYTES } from './bounded-fetch.ts';
import { technicalDescription } from './dedupe-fixture.ts';
import { ashbyPayload, greenhousePayload, leverPayload, teamtailorPayload } from './fake-ats.ts';
import { createFakeSource, makeCard } from './fake-source.ts';
import { capturingLog, createHarness, rows, testProfile } from './harness.ts';
import { context, input } from './list-source-test.ts';
import { requestUrl } from './test-http.ts';

void test('DEV2 ats makes exactly 1 request per JSON board and maps declaredMode remote across Europe', async () => {
  const urls: string[] = [];
  const profile = testProfile((p) => {
    p.search.sites = ['ats'];
    p.filter.allowedLocations = ['exampleville'];
    Object.assign(p.filter, { countryNames: ['italia', 'italy', 'europe', 'emea'] });
    p.filter.keepGenericItaly = false;
    p.filter.keepRemote = true;
    Object.assign(p.search, {
      ats: {
        boards: [
          { provider: 'greenhouse', slug: 'gh-board', company: 'Alpha' },
          { provider: 'lever', slug: 'lv-board', company: 'Beta' },
          { provider: 'ashby', slug: 'ab-board', company: 'Gamma', remoteOnly: true },
          { provider: 'teamtailor', slug: 'tt-board', company: 'Delta' },
        ],
      },
    });
  });
  const h = createHarness({
    profile,
    sources: [createAtsSource()],
    fetch: async (req) => {
      const url = requestUrl(req);
      urls.push(url);
      if (url.includes('boards-api.greenhouse.io')) {
        return new Response(
          greenhousePayload([
            {
              title: 'Frontend Engineer',
              url: 'https://jobs.example.org/gh/1',
              location: 'Exampleville',
              content: '&lt;p&gt;TypeScript Docker frontend.&lt;/p&gt;',
            },
          ]),
        );
      }
      if (url.includes('api.lever.co')) {
        return new Response(
          leverPayload([
            {
              text: 'Backend Developer',
              url: 'https://jobs.example.org/lever/1',
              location: 'Europe',
              workplaceType: 'remote',
              description: '<p>TypeScript Docker backend.</p>',
            },
          ]),
        );
      }
      if (url.includes('api.ashbyhq.com')) {
        return new Response(
          ashbyPayload([
            {
              title: 'AI Product Developer',
              url: 'https://jobs.example.org/ashby/1',
              location: 'Europe',
              isRemote: true,
              workplaceType: 'Remote',
              descriptionHtml: '<p>TypeScript Docker AI.</p>',
            },
            {
              title: 'Onsite Developer',
              url: 'https://jobs.example.org/ashby/2',
              location: 'London',
              isRemote: false,
              workplaceType: 'OnSite',
              descriptionHtml: '<p>TypeScript Docker onsite.</p>',
            },
          ]),
        );
      }
      return new Response(
        teamtailorPayload([
          {
            title: 'Web Developer',
            url: 'https://tt-board.teamtailor.com/jobs/1',
            city: 'Exampleville',
            country: 'Italy',
            remoteStatus: 'hybrid',
            description: '<p>TypeScript Docker web.</p>',
          },
        ]),
      );
    },
  });
  await h.collect();
  assert.equal(urls.length, 4);
  const saved = rows(h.db).toSorted((a, b) => a.title.localeCompare(b.title));
  assert.deepEqual(
    saved.map((r) => [r.title, r.workMode, r.isRemote]),
    [
      ['AI Product Developer', 'remote', true],
      ['Backend Developer', 'remote', true],
      ['Frontend Engineer', null, false],
      ['Web Developer', 'hybrid', false],
    ],
  );
});

void test('DEV4 multi-board error isolation saves healthy cards, honors Retry-After and MAX_SCRAPER_BYTES', async () => {
  let leverAttempts = 0;
  const ctx = context(
    async (req) => {
      const url = requestUrl(req);
      if (url.includes('broken-gh')) return new Response('bad gateway', { status: 500 });
      if (url.includes('oversized-ab')) return new Response('x'.repeat(MAX_SCRAPER_BYTES + 1));
      if (url.includes('throttled-lv')) {
        leverAttempts++;
        if (leverAttempts === 1) return new Response('slow down', { status: 429, headers: { 'retry-after': '2' } });
        return new Response(leverPayload());
      }
      return new Response(greenhousePayload());
    },
    {
      ats: {
        boards: [
          { provider: 'greenhouse', slug: 'broken-gh', company: 'Broken' },
          { provider: 'ashby', slug: 'oversized-ab', company: 'TooBig' },
          { provider: 'lever', slug: 'throttled-lv', company: 'Throttled' },
          { provider: 'greenhouse', slug: 'healthy-gh', company: 'Healthy' },
        ],
      },
    },
  );
  const result = await createAtsSource().search(input, ctx);
  assert.equal(leverAttempts, 2);
  assert.equal(result.cards.length, 2);
  assert.equal(result.complete, false);
  assert.equal(result.error?.message, 'ats: HTTP 500');
  assert.ok(ctx.now() >= 4000);
});

void test('Step 121 dedupe: two distinct ATS employers stay 2 rows; agency + Greenhouse merges keeping direct ATS', async () => {
  const twoDirect = createHarness({
    profile: testProfile((p) => {
      p.search.sites = ['ats'];
      p.filter.allowedLocations = ['exampleville'];
      Object.assign(p.search, {
        ats: {
          boards: [
            { provider: 'greenhouse', slug: 'alpha', company: 'Alpha' },
            { provider: 'lever', slug: 'beta', company: 'Beta' },
          ],
        },
      });
    }),
    sources: [createAtsSource()],
    fetch: async (req) => {
      const url = requestUrl(req);
      if (url.includes('alpha')) {
        return new Response(
          greenhousePayload([
            {
              title: 'Frontend developer',
              url: 'https://jobs.example.org/alpha/1',
              location: 'Exampleville',
              content: `<p>${technicalDescription}</p>`,
            },
          ]),
        );
      }
      return new Response(
        leverPayload([
          {
            text: 'Frontend developer',
            url: 'https://jobs.example.org/beta/1',
            location: 'Exampleville',
            workplaceType: 'hybrid',
            description: `<p>${technicalDescription}</p>`,
          },
        ]),
      );
    },
  });
  await twoDirect.collect();
  assert.equal(rows(twoDirect.db).length, 2);

  const captured = capturingLog();
  const agencyThenDirect = createHarness({
    log: captured.log,
    profile: testProfile((p) => {
      p.search.sites = ['manpower', 'ats'];
      p.filter.allowedLocations = ['exampleville'];
      Object.assign(p.search, {
        manpower: { city: 'exampleville', functions: ['ict'] },
        ats: { boards: [{ provider: 'greenhouse', slug: 'alpha', company: 'Alpha' }] },
      });
    }),
    sources: [
      createFakeSource({
        name: 'manpower',
        kind: 'list',
        catalog: () => [
          makeCard('manpower', 1, {
            company: 'Alpha via Manpower',
            title: 'Frontend developer',
            location: 'Exampleville',
            description: technicalDescription,
          }),
        ],
      }),
      createAtsSource(),
    ],
    fetch: async () =>
      new Response(
        greenhousePayload([
          {
            title: 'Frontend developer',
            url: 'https://jobs.example.org/alpha/1',
            location: 'Exampleville',
            content: `<p>${technicalDescription}</p>`,
          },
        ]),
      ),
  });
  await agencyThenDirect.collect();
  const saved = rows(agencyThenDirect.db);
  assert.equal(saved.length, 1);
  assert.equal(saved[0]?.site, 'ats');
  assert.equal(saved[0]?.company, 'Alpha');
  assert.equal(saved[0]?.key, 'alpha via manpower|frontend developer');
  const atsLog = captured.records.find(
    (entry) =>
      entry.message === 'Lavoro search ingested' &&
      typeof entry.fields === 'object' &&
      entry.fields !== null &&
      Reflect.get(entry.fields, 'site') === 'ats',
  );
  assert.equal(
    typeof atsLog?.fields === 'object' && atsLog.fields !== null ? Reflect.get(atsLog.fields, 'known') : -1,
    1,
  );
});
