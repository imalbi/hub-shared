import assert from 'node:assert/strict';
import { test } from 'node:test';
import { profileSchema } from './config.ts';
import { expandSearches } from './expand.ts';
import { createFakeSource } from './fake-source.ts';
import { inventedProfile } from './invented-profile.ts';

const profile = profileSchema.parse(inventedProfile());
const registry = (...kinds: Array<['indeed' | 'reteinformaticalavoro' | 'linkedin', 'search' | 'list']>) =>
  new Map(kinds.map(([name, kind]) => [name, createFakeSource({ name, kind })]));

void test('every query is combined with every site it lists, in profile order', () => {
  const sources = registry(['indeed', 'search'], ['reteinformaticalavoro', 'search'], ['linkedin', 'search']);
  const searches = expandSearches(profile, sources);
  assert.deepEqual(
    searches.map((search) => `${search.input.query.name}:${search.site}`),
    [
      'Web:indeed',
      'Web:reteinformaticalavoro',
      'Web:linkedin',
      'Data:indeed',
      'Data:reteinformaticalavoro',
      'Data:linkedin',
    ],
  );
});

void test('a list source appears once, with the limits of the first query that lists it', () => {
  const sources = registry(['indeed', 'search'], ['reteinformaticalavoro', 'list'], ['linkedin', 'search']);
  const searches = expandSearches(profile, sources);
  const lists = searches.filter((search) => search.site === 'reteinformaticalavoro');
  assert.equal(lists.length, 1);
  assert.equal(lists[0]?.input.query.name, 'Web');
  assert.equal(lists[0]?.input.maxResults, 50);
  assert.equal(searches.length, 5);
});

void test('a list source is read with the first query that lists it, even when an earlier query skips it', () => {
  const custom = profileSchema.parse({
    ...inventedProfile(),
    search: {
      ...inventedProfile().search,
      queries: [
        { name: 'No list', keywords: 'a', sites: ['indeed'] },
        { name: 'With list', keywords: 'b', maxResults: 7, knownPagesToStop: 3 },
      ],
    },
  });
  const sources = registry(['indeed', 'search'], ['reteinformaticalavoro', 'list'], ['linkedin', 'search']);
  const list = expandSearches(custom, sources).find((search) => search.site === 'reteinformaticalavoro');
  assert.equal(list?.input.query.name, 'With list');
  assert.equal(list?.input.maxResults, 7);
  assert.equal(list?.input.knownPagesToStop, 3);
});

void test('a query overrides sites, location and limits; the rest comes from the profile', () => {
  const [web, data] = [
    ...expandSearches(
      profile,
      registry(['indeed', 'search'], ['reteinformaticalavoro', 'search'], ['linkedin', 'search']),
    ),
  ].filter((search) => search.site === 'indeed');
  assert.equal(web?.input.maxResults, 50);
  assert.equal(data?.input.maxResults, 20);
  assert.equal(web?.input.knownPagesToStop, 2);
  assert.equal(web?.input.location, 'Examplia');
  assert.equal(web?.input.hoursOld, 72);

  const only = profileSchema.parse({
    ...inventedProfile(),
    search: {
      ...inventedProfile().search,
      queries: [{ name: 'Local', keywords: 'x', sites: ['linkedin', 'linkedin'], location: 'Elsewhere' }],
    },
  });
  const searches = expandSearches(only, registry(['indeed', 'search'], ['linkedin', 'search']));
  assert.deepEqual(
    searches.map((search) => [search.site, search.input.location]),
    [['linkedin', 'Elsewhere']],
  );
});

void test('a site with no registered source still gets a search, with no source to run', () => {
  const searches = expandSearches(profile, registry(['indeed', 'search']));
  assert.equal(searches.length, 6);
  assert.equal(searches.filter((search) => search.source === undefined).length, 4);
});

void test('Indeed searches its own place when set; other portals and a query with its own place are untouched', () => {
  const base = inventedProfile();
  const custom = profileSchema.parse({
    ...base,
    sources: { ...base.sources, indeed: { ...base.sources?.indeed, location: 'Localtown' } },
    search: {
      ...base.search,
      queries: [
        { name: 'General', keywords: 'a' },
        { name: 'Own place', keywords: 'b', location: 'Elsewhere' },
      ],
    },
  });
  const searches = expandSearches(custom, registry(['indeed', 'search'], ['linkedin', 'search']));
  assert.deepEqual(
    searches.map((search) => [search.input.query.name, search.site, search.input.location]),
    [
      ['General', 'indeed', 'Localtown'],
      ['General', 'reteinformaticalavoro', 'Examplia'],
      ['General', 'linkedin', 'Examplia'],
      ['Own place', 'indeed', 'Elsewhere'],
      ['Own place', 'reteinformaticalavoro', 'Elsewhere'],
      ['Own place', 'linkedin', 'Elsewhere'],
    ],
  );
});

void test('L1: globally enabled lists omitted by every query run once with profile limits', () => {
  const custom = profileSchema.parse({
    ...inventedProfile(),
    search: {
      ...inventedProfile().search,
      sites: ['reteinformaticalavoro', 'linkedin', 'reteinformaticalavoro'],
      queries: [
        { name: 'First', keywords: 'a', sites: ['indeed'], location: 'Elsewhere', maxResults: 7, knownPagesToStop: 3 },
        { name: 'Second', keywords: 'b', sites: ['indeed'] },
      ],
    },
  });
  const searches = expandSearches(
    custom,
    registry(['indeed', 'search'], ['reteinformaticalavoro', 'list'], ['linkedin', 'list']),
  );
  for (const site of new Set(custom.search.sites)) {
    const lists = searches.filter((search) => search.site === site);
    assert.equal(lists.length, 1);
    assert.deepEqual(lists[0]?.input, {
      query: { name: site, keywords: '', indeedTerms: [] },
      location: custom.search.location,
      hoursOld: custom.search.hoursOld,
      maxResults: custom.search.maxResultsPerQuery,
      knownPagesToStop: custom.search.knownPagesToStop,
    });
  }
  assert.equal(searches.length, 4);
});

void test('L2: an explicitly selected list keeps the first query limits without fallback duplication', () => {
  const custom = profileSchema.parse({
    ...inventedProfile(),
    search: {
      ...inventedProfile().search,
      queries: [
        {
          name: 'First list',
          keywords: 'a',
          sites: ['reteinformaticalavoro'],
          location: 'Elsewhere',
          maxResults: 7,
          knownPagesToStop: 3,
        },
        { name: 'Second list', keywords: 'b', sites: ['reteinformaticalavoro'], maxResults: 9, knownPagesToStop: 4 },
      ],
    },
  });
  const lists = expandSearches(custom, registry(['reteinformaticalavoro', 'list']));
  assert.equal(lists.length, 1);
  assert.equal(lists[0]?.input.query.name, 'First list');
  assert.equal(lists[0]?.input.location, 'Elsewhere');
  assert.equal(lists[0]?.input.maxResults, 7);
  assert.equal(lists[0]?.input.knownPagesToStop, 3);
});

void test('L3: globally enabled search sources excluded by every query do not run', () => {
  const custom = profileSchema.parse({
    ...inventedProfile(),
    search: { ...inventedProfile().search, queries: [{ name: 'Only Indeed', keywords: 'a', sites: ['indeed'] }] },
  });
  const searches = expandSearches(
    custom,
    registry(['indeed', 'search'], ['reteinformaticalavoro', 'list'], ['linkedin', 'search']),
  );
  assert.equal(searches.filter((search) => search.site === 'linkedin').length, 0);
  assert.equal(searches.length, 2);
});

void test('L4: globally enabled unregistered sources excluded by every query are not added', () => {
  const custom = profileSchema.parse({
    ...inventedProfile(),
    search: { ...inventedProfile().search, queries: [{ name: 'Only Indeed', keywords: 'a', sites: ['indeed'] }] },
  });
  const searches = expandSearches(custom, registry(['indeed', 'search']));
  assert.equal(searches.filter((search) => search.source === undefined).length, 0);
  assert.equal(searches.length, 1);
});

void test('searches that failed last time run first, each group in profile order', () => {
  const sources = registry(['indeed', 'search'], ['reteinformaticalavoro', 'search'], ['linkedin', 'search']);
  const order = (retryFirst?: Set<string>) =>
    expandSearches(profile, sources, retryFirst).map((search) => `${search.input.query.name}:${search.site}`);
  assert.deepEqual(order(new Set(['linkedin:Data', 'indeed:Data'])), [
    'Data:indeed',
    'Data:linkedin',
    'Web:indeed',
    'Web:reteinformaticalavoro',
    'Web:linkedin',
    'Data:reteinformaticalavoro',
  ]);
  assert.deepEqual(order(new Set()), order());
});
