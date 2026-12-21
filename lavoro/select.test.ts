import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectPostings, type SelectState } from './select.ts';
import type { JobRow, RuleRow } from './server.ts';

const NOW = 10_000_000_000;

const base: JobRow = {
  key: 'base',
  comparisonKey: 'base',
  title: 'Sviluppatore web',
  company: 'Acme',
  location: 'Torino',
  site: 'indeed',
  url: 'https://example.com/base',
  applyUrl: null,
  score: 8,
  total: 8,
  reasons: [],
  categories: [],
  description: null,
  descriptionHtml: null,
  workMode: 'remote',
  isRemote: true,
  detailsMissing: false,
  hasCv: false,
  postedAt: null,
  firstSeen: NOW - 1000,
  importedAt: null,
  blacklistRule: null,
  archivedAt: null,
  deletedAt: null,
  application: null,
  companyApplications: [],
  opinion: null,
};

const job = (key: string, over: Partial<JobRow> = {}): JobRow => ({ ...base, key, comparisonKey: key, ...over });

const opinion = (possibility: 'alta' | 'media' | 'bassa' | 'fuori', outdated = false) => ({
  verdict: possibility,
  possibility,
  codes: [],
  unverified: [],
  outdated,
});

const rule = (id: number, value: string, over: Partial<RuleRow> = {}): RuleRow => ({
  id,
  enabled: true,
  field: 'company',
  matchType: 'equals',
  value,
  note: '',
  createdAt: 1,
  ...over,
});

const state = (over: Partial<SelectState> = {}): SelectState => ({
  segment: 'review',
  globe: false,
  q: '',
  filters: {},
  sort: 'score',
  openGroups: [],
  ...over,
});

const keys = (rows: readonly JobRow[]) => rows.map((r) => r.key);

const jobs = [
  job('rev-a', { total: 5, company: 'Alfa', title: 'Sviluppatore React', workMode: 'remote' }),
  job('rev-b', { total: 9, company: 'Beta', title: 'Analista dati', workMode: 'onsite' }),
  job('arch', { archivedAt: 1, company: 'Gamma' }),
  job('trash', { deletedAt: 1, company: 'Delta' }),
  job('black', { blacklistRule: 7, company: 'Spam' }),
  job('applied', {
    application: { appliedAt: 1, status: 'pending', closedAt: null, reason: null, notes: null, interviews: [] },
  }),
];

void test('segment counts follow tabOf and leave applications out', () => {
  const { segmentCounts } = selectPostings(jobs, [], state(), NOW);
  assert.deepEqual(segmentCounts, { review: 2, archive: 1, blacklisted: 1, trash: 1 });
});

void test('segment picks its rows and sorts by score', () => {
  assert.deepEqual(keys(selectPostings(jobs, [], state(), NOW).sorted), ['rev-b', 'rev-a']);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ segment: 'archive' }), NOW).sorted), ['arch']);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ segment: 'trash' }), NOW).sorted), ['trash']);
});

void test('an enabled rule moves the matching rows from review to blacklisted', () => {
  const rules = [rule(1, 'Alfa')];
  const review = selectPostings(jobs, rules, state(), NOW);
  assert.deepEqual(keys(review.sorted), ['rev-b']);
  assert.equal(review.segmentCounts.blacklisted, 2);
  const blacklisted = selectPostings(jobs, rules, state({ segment: 'blacklisted' }), NOW);
  assert.deepEqual(new Set(keys(blacklisted.sorted)), new Set(['black', 'rev-a']));
});

void test('the rule param keeps only the rows of that rule', () => {
  const rules = [rule(1, 'Alfa'), rule(7, 'Spam')];
  const only = selectPostings(jobs, rules, state({ segment: 'blacklisted', rule: 1 }), NOW);
  assert.deepEqual(keys(only.sorted), ['rev-a']);
  const saved = selectPostings(jobs, rules, state({ segment: 'blacklisted', rule: 7 }), NOW);
  assert.deepEqual(keys(saved.sorted), ['black']);
  const unknown = selectPostings(jobs, rules, state({ segment: 'blacklisted', rule: 99 }), NOW);
  assert.deepEqual(keys(unknown.sorted), []);
});

void test('globe searches every row whatever its segment', () => {
  const all = selectPostings(jobs, [], state({ globe: true }), NOW);
  assert.equal(all.sorted.length, jobs.length);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ globe: true, q: 'Delta' }), NOW).sorted), ['trash']);
});

void test('free search narrows the segment, a minus word excludes', () => {
  assert.deepEqual(keys(selectPostings(jobs, [], state({ q: 'react' }), NOW).sorted), ['rev-a']);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ q: 'sviluppatore -react' }), NOW).sorted), []);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ q: '-react' }), NOW).sorted), ['rev-b']);
});

void test('advanced search narrows by field', () => {
  const advanced = { mode: 'all_words' as const, fields: { company: 'beta' } };
  assert.deepEqual(keys(selectPostings(jobs, [], state({ advanced }), NOW).sorted), ['rev-b']);
});

void test('filter counts ignore their own filter, the rows do not', () => {
  const picked = selectPostings(jobs, [], state({ filters: { workModes: ['remote'] } }), NOW);
  assert.deepEqual(keys(picked.sorted), ['rev-a']);
  assert.deepEqual(picked.filterCounts.workModes, { remote: 1, onsite: 1 });
  assert.deepEqual(picked.filterCounts.companies, { Alfa: 1 });
});

void test('sort orders by the chosen option', () => {
  assert.deepEqual(keys(selectPostings(jobs, [], state({ sort: 'company' }), NOW).sorted), ['rev-a', 'rev-b']);
  assert.deepEqual(keys(selectPostings(jobs, [], state({ sort: 'title' }), NOW).sorted), ['rev-b', 'rev-a']);
});

const judged = [
  job('alta', { total: 1, opinion: opinion('alta') }),
  job('senza', { total: 9, opinion: null }),
  job('fuori', { total: 20, opinion: opinion('fuori') }),
  job('media', { total: 3, opinion: opinion('media') }),
];

void test('opinion sort groups the review segment and hides a closed Fuori group', () => {
  const closed = selectPostings(judged, [], state({ sort: 'opinion' }), NOW);
  assert.deepEqual(
    closed.groups?.map((g) => g.id),
    ['alta', 'media', 'senza', 'fuori'],
  );
  assert.deepEqual(keys(closed.sorted), ['alta', 'media', 'senza', 'fuori']);
  assert.deepEqual(keys(closed.visible), ['alta', 'media', 'senza']);
  const open = selectPostings(judged, [], state({ sort: 'opinion', openGroups: ['fuori'] }), NOW);
  assert.deepEqual(keys(open.visible), ['alta', 'media', 'senza', 'fuori']);
});

void test('groups exist only for the review segment sorted by opinion', () => {
  assert.equal(selectPostings(judged, [], state({ sort: 'score' }), NOW).groups, null);
  const archived = judged.map((j) => ({ ...j, archivedAt: 1 }));
  const archive = selectPostings(archived, [], state({ sort: 'opinion', segment: 'archive' }), NOW);
  assert.equal(archive.groups, null);
  assert.equal(archive.visible.length, 4);
});

void test('pareri missing counts review rows without a current opinion', () => {
  const rows = [
    job('none'),
    job('old', { opinion: opinion('alta', true) }),
    job('fresh', { opinion: opinion('alta') }),
    job('arch', { archivedAt: 1 }),
  ];
  assert.equal(selectPostings(rows, [], state(), NOW).pareriMissing, 2);
});
