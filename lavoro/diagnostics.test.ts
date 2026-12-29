import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHarness, rows, testProfile, capturingLog } from './harness.ts';
import { createFakeSource, makeCard } from './fake-source.ts';
import { createDiagnostics, readDiagnostics, diagnosticUrl } from './diagnostics.ts';
import { knownUrls, jobs, purgedJobs, jobApplied, jobDeleted, jobArchive, blacklistRules } from './schema.ts';
import { postingKey } from './key.ts';
import { profileSchema } from './config.ts';
import { technicalDescription, differentDescription } from './dedupe-fixture.ts';

void test('diagnostic URLs retain vacancy identity and remove credentials or become unavailable', () => {
  assert.equal(
    diagnosticUrl('https://user:pass@jobs.example/view?jobId=42&token=secret&jk=abc#secret'), // guard-private: allow Synthetic URL userinfo test value
    'https://jobs.example/view?jobId=42&jk=abc',
  );
  for (const url of [
    'https://jobs.example/view?id=' + '漢'.repeat(600),
    'javascript:alert(1)',
    'http://localhost/a',
    'https://jobs.example/token/secret',
    'https://jobs.example/' + 'x'.repeat(3000),
  ])
    assert.equal(diagnosticUrl(url), null);
});

void test('observations upsert hits independently of evaluation and keyset reads never write', () => {
  const h = createHarness({ sources: [] });
  const d = createDiagnostics(h.db, 'raccolta', h.clock.now, () => {});
  const card = makeCard('indeed', 1);
  d.observe({ source: 's1', phase: 'ingest', reason: 'score', card, evaluated: true });
  const first = readDiagnostics(h.db, { runId: d.runId }, h.clock.now());
  d.observe({ source: 's1', phase: 'ingest', reason: 'score', card, evaluated: false });
  const second = readDiagnostics(h.db, { runId: d.runId }, h.clock.now());
  assert.equal(second.rows[0]?.hits, 2);
  assert.equal(second.rows[0]?.lastEvaluation, first.rows[0]?.lastEvaluation);
  assert.equal(second.rows[0]?.firstHit, first.rows[0]?.firstHit);
  assert.deepEqual(readDiagnostics(h.db, { runId: d.runId }, h.clock.now()), second);
  assert.deepEqual(rows(h.db), []);
});

void test('prova persists explicit observations without jobs or operational cache', async () => {
  const h = createHarness({ sources: [createFakeSource()] });
  const result = await h.collect('prova');
  assert.equal(result.diagnosticsComplete, true);
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.some((r) => r.reason === 'selected'));
  assert.ok(page.rows.every((r) => r.kind === 'prova'));
  assert.deepEqual(rows(h.db), []);
  assert.deepEqual(h.db.select().from(knownUrls).all(), []);
});

void test('source checks, cache hits and known page stop never evaluate unvisited cards', async () => {
  const cards = [1, 2, 3].map((i) => makeCard('indeed', i));
  const h = createHarness({
    sources: [createFakeSource({ catalog: () => cards, pageSize: 1 })],
    profile: testProfile((p) => {
      p.search.knownPagesToStop = 1;
    }),
  });
  h.db
    .insert(knownUrls)
    .values({ url: cards[0].url, seenAt: new Date(h.clock.now()) })
    .run();
  const result = await h.collect();
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.some((r) => r.phase === 'source' && r.reason === 'cache'));
  assert.ok(
    page.rows.some(
      (r) => r.phase === 'ingest' && r.reason === 'cache' && r.evidence.originalOutcome === 'unknown_or_evicted',
    ),
  );
  assert.ok(page.rows.some((r) => r.reason === 'page_stop_known' && !r.evidence.evaluated));
  assert.ok(
    page.rows.every((r) => r.evidence.incoming?.url !== cards[1].url && r.evidence.incoming?.url !== cards[2].url),
  );
  assert.ok(page.rows.every((r) => r.lastEvaluation === null));
});

void test('appended global lists receive distinct search diagnostics', async () => {
  const h = createHarness({
    sources: [createFakeSource(), createFakeSource({ name: 'rss', kind: 'list', catalog: () => [makeCard('rss', 8)] })],
    profile: profileSchema.parse({
      ...testProfile(),
      search: {
        ...testProfile().search,
        sites: ['indeed', 'rss'],
        queries: [{ ...testProfile().search.queries[0], sites: ['indeed'] }],
      },
    }),
  });
  const result = await h.collect();
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.some((r) => r.source === '1:rss' && r.reason === 'selected'));
});

void test('diagnostic storage failure preserves collection and reports incomplete evidence safely', async () => {
  const capture = capturingLog();
  const h = createHarness({ sources: [createFakeSource()], log: capture.log });
  h.db.$client.exec('DROP TABLE collection_diagnostics');
  const result = await h.collect();
  assert.equal(result.status, 'done');
  assert.equal(result.diagnosticsComplete, false);
  assert.equal(rows(h.db).length, 3);
  const warnings = capture.records.filter((r) => r.level === 'warn');
  assert.ok(warnings.some((r) => r.fields === 'Lavoro diagnostic evidence incomplete'));
  assert.ok(!JSON.stringify(warnings).includes('DROP TABLE'));
});

void test('retention, deterministic row cap, bounded UTF-8 fields and pagination', () => {
  const h = createHarness({ sources: [] });
  let now = h.clock.now();
  const d = createDiagnostics(
    h.db,
    'raccolta',
    () => now,
    () => {},
  );
  for (let i = 0; i < 10005; i++)
    d.observe({
      source: 's',
      phase: 'ingest',
      reason: 'selected',
      card: makeCard('indeed', i, {
        title: '😀'.repeat(1000),
        description: 'PRIVATE FULL TEXT'.repeat(1000),
        descriptionHtml: '<b>PRIVATE</b>',
      }),
      evaluated: true,
    });
  assert.equal(h.db.$client.prepare('SELECT count(*) AS n FROM collection_diagnostics').get()?.n, 10000);
  const page = readDiagnostics(h.db, { runId: d.runId, limit: 100 }, now);
  assert.equal(page.rows.length, 100);
  assert.ok(page.nextCursor);
  const next = readDiagnostics(h.db, { runId: d.runId, limit: 100, cursor: page.nextCursor }, now);
  assert.ok(next.rows.every((r) => r.id > page.rows.at(-1)!.id));
  assert.ok(page.rows.every((r) => Buffer.byteLength(JSON.stringify(r.evidence)) < 12000));
  assert.ok(!JSON.stringify(page).includes('PRIVATE'));
  now += 14 * 86400000;
  assert.equal(readDiagnostics(h.db, { runId: d.runId }, now).rows.length, 0);
  d.observe({ source: 's', phase: 'ingest', reason: 'selected', card: makeCard('indeed', 20000), evaluated: true });
  assert.equal(h.db.$client.prepare('SELECT count(*) AS n FROM collection_diagnostics').get()?.n, 1);
});

void test('retention runs on the first write, then hourly, not after every observation', () => {
  const h = createHarness({ sources: [] });
  const base = h.clock.now();
  let now = base;
  const d = createDiagnostics(
    h.db,
    'raccolta',
    () => now,
    () => {},
  );
  const count = () => h.db.$client.prepare('SELECT count(*) AS n FROM collection_diagnostics').get()?.n;
  const observe = (id: number) =>
    d.observe({ source: 's', phase: 'ingest', reason: 'selected', card: makeCard('indeed', id), evaluated: true });
  observe(1);
  now = base - 15 * 86400000;
  observe(2);
  now = base + 1000;
  observe(3);
  assert.equal(count(), 3, 'the expired row stays until the next hourly prune');
  now = base + 3_600_001;
  observe(4);
  assert.equal(count(), 3, 'the expired row is gone after the hour');
});

for (const state of ['active', 'applied', 'deleted', 'archived'] as const) {
  void test(`exact historical comparison records both identities and ${state} state without invented similarity`, async () => {
    let second = false;
    const original = makeCard('direct', 40, { title: 'Frontend developer', description: technicalDescription });
    const incoming = { ...original, url: 'https://direct.example/jobs/41?jobId=41&token=removed' };
    const h = createHarness({
      profile: testProfile((p) => {
        p.search.knownDays = 0;
      }),
      sources: [createFakeSource({ catalog: () => [second ? incoming : original] })],
    });
    await h.collect();
    const row = rows(h.db)[0];
    if (state === 'applied')
      h.db
        .insert(jobApplied)
        .values({ key: row.key, appliedAt: new Date(h.clock.now()) })
        .run();
    if (state === 'deleted')
      h.db
        .insert(jobDeleted)
        .values({ key: row.key, at: new Date(h.clock.now()) })
        .run();
    if (state === 'archived')
      h.db
        .insert(jobArchive)
        .values({ key: row.key, at: new Date(h.clock.now()) })
        .run();
    const before = rows(h.db);
    second = true;
    const result = await h.collect();
    const decision = readDiagnostics(
      h.db,
      { runId: result.diagnosticRunId, reason: 'duplicate_comparison' },
      h.clock.now(),
    ).rows[0];
    assert.ok(decision);
    assert.equal(decision.evidence.incoming?.url, 'https://direct.example/jobs/41?jobId=41');
    assert.equal(decision.evidence.matched?.url, original.url);
    assert.equal(decision.evidence.matched?.key, row.key);
    assert.equal(decision.evidence.matched?.state, state);
    assert.equal(decision.evidence.method, 'comparison');
    assert.equal(decision.evidence.similarity, undefined);
    assert.equal(decision.evidence.threshold, undefined);
    assert.equal(decision.evidence.incomingExcerpt, undefined);
    assert.deepEqual(rows(h.db), before);
  });
}

for (const state of ['active', 'applied', 'deleted'] as const) {
  void test(`similarity diagnostic preserves ${state} matching policy and bounded two-sided evidence`, async () => {
    let second = false;
    const original = makeCard('manpower', 50, {
      company: 'Agency',
      title: 'Frontend developer',
      description: technicalDescription.repeat(2),
    });
    const incoming = makeCard('direct', 51, {
      company: 'Acme',
      title: 'Frontend developer prodotto',
      description: technicalDescription.repeat(2),
    });
    const h = createHarness({ sources: [createFakeSource({ catalog: () => [second ? incoming : original] })] });
    await h.collect();
    const key = rows(h.db)[0].key;
    if (state === 'applied')
      h.db
        .insert(jobApplied)
        .values({ key, appliedAt: new Date(h.clock.now()) })
        .run();
    if (state === 'deleted')
      h.db
        .insert(jobDeleted)
        .values({ key, at: new Date(h.clock.now()) })
        .run();
    second = true;
    const result = await h.collect();
    const duplicate = readDiagnostics(h.db, { runId: result.diagnosticRunId, reason: 'duplicate' }, h.clock.now())
      .rows[0];
    if (state === 'deleted') {
      assert.equal(duplicate, undefined);
      assert.equal(rows(h.db).length, 2);
      return;
    }
    assert.ok(duplicate);
    assert.equal(rows(h.db).length, 1);
    assert.equal(duplicate.evidence.incoming?.title, incoming.title);
    assert.equal(duplicate.evidence.matched?.key, key);
    assert.equal(duplicate.evidence.matched?.state, state);
    assert.equal(duplicate.evidence.method, 'similarity');
    assert.equal(duplicate.evidence.similarity, 1);
    assert.equal(duplicate.evidence.threshold, h.deps.profile.dedupe.descriptionSimilarity);
    assert.equal(duplicate.evidence.incomingExcerpt?.length, 512);
    assert.equal(duplicate.evidence.matchedExcerpt?.length, 512);
  });
}

void test('similar titles and boilerplate do not invent duplicate evidence for distinct vacancies', async () => {
  const catalog = [
    makeCard('direct', 60, { company: 'Acme', title: 'Frontend developer', description: technicalDescription }),
    makeCard('direct', 61, {
      company: 'Beta',
      title: 'Frontend developer prodotto',
      description: technicalDescription,
    }),
    makeCard('manpower', 62, { title: 'Frontend developer altro', description: differentDescription }),
  ];
  const h = createHarness({ sources: [createFakeSource({ catalog: () => catalog })] });
  const result = await h.collect();
  assert.equal(rows(h.db).length, 3);
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.equal(page.rows.filter((r) => r.reason === 'selected').length, 3);
  assert.ok(page.rows.every((r) => r.evidence.similarity === undefined));
});

void test('same-run URL, claim, purged and blocked branches are distinct before description fetch', async () => {
  const first = makeCard('direct', 70, { title: 'Frontend developer' });
  const second = { ...first, url: 'https://direct.example/jobs/71' };
  const purged = makeCard('direct', 72);
  const blocked = makeCard('direct', 73, { company: 'Blocked' });
  const source = createFakeSource({
    catalog: () => [first, first, second, purged, blocked],
    describe: () => technicalDescription,
  });
  const h = createHarness({
    sources: [source],
    profile: testProfile((p) => {
      p.filter.blockedCompanies = ['Blocked'];
    }),
  });
  h.db
    .insert(purgedJobs)
    .values({ key: postingKey(purged.company, purged.title), purgedAt: new Date(h.clock.now()) })
    .run();
  const result = await h.collect();
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  for (const reason of ['same_run_url', 'purged', 'blocked_company'])
    assert.ok(
      page.rows.some((r) => r.reason === reason),
      reason,
    );
  assert.ok(page.rows.some((r) => r.reason === 'same_run_duplicate' && r.evidence.matched?.url === first.url));
  assert.ok(!source.record.described.includes(purged.url));
  assert.ok(!source.record.described.includes(blocked.url));
  assert.equal(rows(h.db).length, 1);
});

void test('saved URL, seen comparison claims across searches and incomplete repair have exact evidence', async () => {
  const card = makeCard('direct', 80);
  const h = createHarness({
    profile: testProfile((p) => {
      p.search.knownDays = 0;
      p.search.queries.push({ ...p.search.queries[0], name: 'Second' });
    }),
    sources: [
      createFakeSource({
        catalog: (input) => [{ ...card, url: card.url + (input.query.name === 'Second' ? '?id=2' : '') }],
        describe: () => technicalDescription,
      }),
    ],
  });
  const first = await h.collect();
  assert.ok(
    readDiagnostics(h.db, { runId: first.diagnosticRunId }, h.clock.now()).rows.some(
      (r) => r.reason === 'duplicate_comparison',
    ),
  );
  const second = await h.collect();
  assert.ok(
    readDiagnostics(h.db, { runId: second.diagnosticRunId }, h.clock.now()).rows.some(
      (r) => r.reason === 'duplicate_url',
    ),
  );
  h.db.update(jobs).set({ detailsMissing: true, description: null }).run();
  const repair = await h.collect();
  const page = readDiagnostics(h.db, { runId: repair.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.some((r) => r.reason === 'incomplete_retry'));
  assert.ok(page.rows.some((r) => r.reason === 'incomplete_repaired'));
  assert.equal(rows(h.db)[0]?.detailsMissing, false);
});

void test('incomplete failures retry despite a fresh operational cache without changing saved scoring', async () => {
  const card = makeCard('direct', 85, { detailsMissing: true });
  const h = createHarness({
    sources: [createFakeSource({ catalog: () => [card], describe: () => new Error('SECRET RAW ERROR') })],
  });
  await h.collect();
  h.db
    .insert(knownUrls)
    .values({ url: card.url, seenAt: new Date(h.clock.now()) })
    .run();
  const before = rows(h.db);
  const result = await h.collect();
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.some((r) => r.reason === 'incomplete_retry'));
  assert.ok(page.rows.some((r) => r.reason === 'incomplete_unresolved'));
  assert.ok(!page.rows.some((r) => r.phase === 'ingest' && r.reason === 'cache'));
  assert.deepEqual(rows(h.db), before);
  assert.ok(!JSON.stringify(page).includes('SECRET RAW ERROR'));
});

void test('expired or disabled cache re-evaluates; retained original outcome is identified without refreshing it', async () => {
  for (const mode of ['retained', 'expired', 'disabled', 'evicted'] as const) {
    const card = makeCard('direct', 90, { postedAt: new Date(0) });
    const h = createHarness({
      sources: [createFakeSource({ catalog: () => [card] })],
      profile: testProfile((p) => {
        if (mode === 'disabled') p.search.knownDays = 0;
      }),
    });
    await h.collect();
    if (mode === 'expired')
      h.db
        .update(knownUrls)
        .set({ seenAt: new Date(0) })
        .run();
    if (mode === 'evicted') h.db.$client.exec('DELETE FROM collection_diagnostics');
    const result = await h.collect();
    const page = readDiagnostics(
      h.db,
      { runId: result.diagnosticRunId, reason: mode === 'retained' || mode === 'evicted' ? 'cache' : 'age' },
      h.clock.now(),
    );
    const row = page.rows.find((r) => r.phase === 'ingest');
    assert.ok(row, mode);
    if (mode === 'retained' || mode === 'evicted') {
      assert.equal(row.lastEvaluation, null);
      assert.equal(row.evidence.originalOutcome, mode === 'retained' ? 'age' : 'unknown_or_evicted');
    } else assert.equal(row.evidence.evaluated, true);
  }
});

void test('cancelled searches never evaluate abandoned cards and partial searches retain only visited observations', async () => {
  const card = makeCard('direct', 100);
  const cancelled = createHarness({ sources: [createFakeSource({ delayMs: 1000, catalog: () => [card] })] });
  const result = await cancelled.collect('raccolta', 1);
  const page = readDiagnostics(cancelled.db, { runId: result.diagnosticRunId }, cancelled.clock.now());
  assert.equal(result.status, 'cancelled');
  assert.ok(page.rows.some((r) => r.reason === 'search_cancelled'));
  assert.ok(page.rows.every((r) => !r.evidence.evaluated));
  const partial = createHarness({
    sources: [createFakeSource({ failAfter: 1, catalog: () => [card, makeCard('direct', 101)] })],
  });
  const run = await partial.collect();
  const observations = readDiagnostics(partial.db, { runId: run.diagnosticRunId }, partial.clock.now()).rows;
  assert.equal(run.status, 'failed');
  assert.ok(observations.some((r) => r.reason === 'selected'));
  assert.ok(observations.some((r) => r.reason === 'search_failed'));
  assert.ok(observations.every((r) => r.evidence.incoming?.url !== makeCard('direct', 101).url));
});

void test('age, location, title, score, requirements and blacklist skips retain their exact branch', async () => {
  const cards = [
    makeCard('indeed', 110, { postedAt: new Date(0) }),
    makeCard('indeed', 111, { location: 'Foreign Town' }),
    makeCard('indeed', 112, { title: 'Addetto' }),
    makeCard('indeed', 113, { description: 'typescripty internship' }),
    makeCard('indeed', 114, {
      company: 'Banca Esempio',
      title: 'Impiegato amministrativo',
      description: 'Laurea obbligatoria in economia.',
    }),
    makeCard('indeed', 115, { company: 'Rule Company' }),
  ];
  const source = createFakeSource({ catalog: () => cards, describe: () => 'Plain text' });
  const h = createHarness({
    sources: [source],
    profile: testProfile((p) => {
      p.filter.minScore = 100;
      Object.assign(p, { stable: { companies: ['Banca Esempio'], titleWeights: { impiegato: 2 } } });
    }),
  });
  h.db
    .insert(blacklistRules)
    .values({ field: 'company', matchType: 'equals', value: 'Rule Company', createdAt: new Date(h.clock.now()) })
    .run();
  const run = await h.collect();
  const page = readDiagnostics(h.db, { runId: run.diagnosticRunId }, h.clock.now());
  for (const reason of ['age', 'location', 'title_score', 'score', 'requirements', 'blacklist_early', 'blacklist'])
    assert.ok(
      page.rows.some((r) => r.reason === reason),
      reason,
    );
  assert.equal(page.rows.find((r) => r.reason === 'blacklist')?.evidence.ruleId, 1);
  assert.ok(!source.record.described.includes(cards[5].url));
  assert.ok(page.rows.every((r) => r.evidence.similarity === undefined));
});

void test('blacklisted same-run claims retain the first identity without inventing a similarity', async () => {
  const first = makeCard('indeed', 800, { company: 'Rule Company' });
  const second = { ...first, url: 'https://jobs.example/view?jobId=801' };
  const h = createHarness({ sources: [createFakeSource({ catalog: () => [first, second] })] });
  h.db
    .insert(blacklistRules)
    .values({ field: 'company', matchType: 'equals', value: 'Rule Company', createdAt: new Date(h.clock.now()) })
    .run();
  const result = await h.collect();
  const claim = readDiagnostics(h.db, { runId: result.diagnosticRunId, reason: 'same_run_claim' }, h.clock.now())
    .rows[0];
  assert.ok(claim);
  assert.equal(claim.evidence.matched?.url, first.url);
  assert.equal(claim.evidence.matched?.key, postingKey(first.company, first.title));
  assert.equal(claim.evidence.matched?.state, 'same_run');
  assert.equal(claim.evidence.similarity, undefined);
  assert.equal(rows(h.db).length, 1);
});

void test('prova preserves seeded operational and scoring state including expired cache', async () => {
  const h = createHarness({ sources: [createFakeSource()] });
  await h.collect();
  h.db
    .insert(knownUrls)
    .values({ url: 'https://jobs.example/expired', seenAt: new Date(0) })
    .run();
  const tables = h.db.$client
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('collection_diagnostics', 'collections', 'sqlite_sequence') ORDER BY name",
    )
    .all();
  // Names come from SQLite's schema, never from external input.
  const snapshot = () =>
    tables.map(({ name }) => {
      assert.equal(typeof name, 'string');
      return h.db.$client.prepare(`SELECT * FROM "${String(name).replaceAll('"', '""')}"`).all();
    });
  const before = snapshot();
  const notifications = h.notifications.length;
  const result = await h.collect('prova');
  assert.equal(result.status, 'done');
  assert.deepEqual(snapshot(), before);
  assert.equal(h.notifications.length, notifications);
  const page = readDiagnostics(h.db, { runId: result.diagnosticRunId }, h.clock.now());
  assert.ok(page.rows.length > 0);
  assert.ok(page.rows.every((row) => row.kind === 'prova'));
});
