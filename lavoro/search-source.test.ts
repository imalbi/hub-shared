import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { bandoTexts, jobApplied, jobDeleted, jobInterview, jobs } from './schema.ts';
import { createLavoroSearchSource } from './search-source.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

void test('B1: lavoro indexes postings, applications with notes, interviews, and excludes removed items', async (t) => {
  const db = openDatabase(':memory:', migrations);
  t.after(() => db.$client.close());

  const now = new Date('2026-09-01T09:00:00.000Z');
  db.insert(jobs)
    .values([
      {
        key: 'k-post',
        comparisonKey: 'c-post',
        title: 'Sviluppatore Backend',
        company: 'Officina Alfa',
        location: 'Torino',
        site: 'example',
        url: 'https://example.test/jobs/1',
        score: 18,
        total: 18,
        reasons: ['typescript'],
        categories: ['backend'],
        description: 'Servizi distribuiti in Node',
        isRemote: false,
        detailsMissing: false,
        firstSeen: now,
      },
      {
        key: 'k-app',
        comparisonKey: 'c-app',
        title: 'Ingegnere Dati',
        company: 'Fabbrica Beta',
        location: 'Milano',
        site: 'example',
        url: 'https://example.test/jobs/2',
        score: 20,
        total: 20,
        reasons: ['sql'],
        categories: ['data'],
        description: 'Pipeline analitiche',
        isRemote: true,
        detailsMissing: false,
        firstSeen: now,
      },
      {
        key: 'k-del',
        comparisonKey: 'c-del',
        title: 'Annuncio Scartato',
        company: 'Gamma Srl',
        location: 'Roma',
        site: 'example',
        url: 'https://example.test/jobs/3',
        score: 5,
        total: 5,
        reasons: [],
        categories: [],
        isRemote: false,
        detailsMissing: false,
        firstSeen: now,
      },
    ])
    .run();

  db.insert(bandoTexts).values({ key: 'k-post', text: 'Requisito esperienza SQLite', fetchedAt: now }).run();
  db.insert(jobApplied)
    .values({
      key: 'k-app',
      appliedAt: new Date('2026-09-02T10:00:00.000Z'),
      status: 'interviewing',
      notes: 'Portare portfolio aggiornato',
      reason: null,
    })
    .run();
  db.insert(jobDeleted).values({ key: 'k-del', at: now }).run();
  db.insert(jobInterview)
    .values([
      { key: 'k-app', scheduledAt: new Date('2026-09-10T14:00:00.000Z'), label: 'Colloquio tecnico' },
      {
        key: 'k-app',
        scheduledAt: new Date('2026-09-11T14:00:00.000Z'),
        label: 'Colloquio annullato',
        removedAt: now,
      },
    ])
    .run();

  const source = createLavoroSearchSource(db);
  const v1 = await source.version?.();
  const rows = await source.rows();

  const posting = rows.find((r) => r.id === 'posting:k-post');
  assert.ok(posting);
  assert.equal(posting.href, '/desk/ricerca?job=k-post');
  assert.match(posting.text, /Requisito esperienza SQLite/);

  const application = rows.find((r) => r.id === 'application:k-app');
  assert.ok(application);
  assert.equal(application.href, '/desk/ricerca?tab=candidature&job=k-app');
  assert.match(application.text, /Portare portfolio aggiornato/);

  const interview = rows.find((r) => r.title.includes('Colloquio tecnico'));
  assert.ok(interview);
  assert.equal(interview.href, '/desk/ricerca?tab=candidature&job=k-app');

  assert.equal(
    rows.some((r) => r.id.includes('k-del')),
    false,
    'deleted posting must not be indexed',
  );
  assert.equal(
    rows.some((r) => r.title.includes('Colloquio annullato')),
    false,
    'removed interview must not be indexed',
  );

  // Editing application notes updates version.
  db.insert(jobDeleted).values({ key: 'k-post', at: now }).run();
  const v2 = await source.version?.();
  assert.notEqual(v2, v1);
});
