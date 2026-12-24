import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { configSchema } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createCapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { createFakeClock } from './fake-clock.ts';
import { silentLog, testProfile } from './harness.ts';
import { jobs, mailChecked, mailProposals } from './schema.ts';
import { createLavoroModule } from './server.ts';
import { buildLavoroSpecialistContext } from './specialist.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));
const NOW = new Date(2026, 10, 15, 12, 0).getTime(); // 2026-11-15 12:00 local

function answer(overrides: Record<string, unknown> = {}) {
  return {
    application: 'nessuna',
    confidence: 'alta',
    kind: 'altro',
    why: 'Nota di test',
    interviewDate: '',
    interviewTime: '',
    interviewPlace: '',
    ask: '',
    deadline: '',
    job: true,
    ...overrides,
  };
}

function isBriefSource(value: unknown): value is { items: (day: string) => Promise<unknown[]> | unknown[] } {
  return typeof value === 'object' && value !== null && 'items' in value && typeof value.items === 'function';
}

function spyPrepare(db: ReturnType<typeof openDatabase>) {
  const queries: string[] = [];
  const original = db.$client.prepare.bind(db.$client);
  Object.defineProperty(db.$client, 'prepare', {
    configurable: true,
    value: (sql: string) => {
      queries.push(sql);
      return original(sql);
    },
  });
  return {
    clear() {
      queries.length = 0;
    },
    forTable(table: string) {
      return queries.filter((sql) => sql.toLowerCase().includes(`"${table}"`) || sql.toLowerCase().includes(table));
    },
  };
}

function setup(t: { after: (fn: () => void | Promise<void>) => void }) {
  const db = openDatabase(':memory:', migrations);
  const coreDb = openDb(':memory:');
  const clock = createFakeClock(NOW).clock;
  const capabilities = createCapabilityRegistry();
  const profile = testProfile();
  const mod = createLavoroModule({ clock, profile });
  const created = mod.create({
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.reject(new Error('no network')),
    log: silentLog,
    config: profile,
    capabilities,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
  });
  t.after(async () => {
    await created.close?.();
    db.$client.close();
    coreDb.$client.close();
  });
  const caller = created.router.createCaller({
    db: coreDb,
    files: createFiles(),
    jobs: createJobRunner(coreDb, streamSpawn, 1),
    config: configSchema.parse({}),
    run: createFakeDesktop(),
    client: { kind: 'loopback' } as const,
    sockets: createDeviceSockets(),
    remoteAddress: '127.0.0.1',
    restart: () => false,
  });
  return { db, caller, capabilities, spy: spyPrepare(db) };
}

void test('mail_checked reads filter in SQL and keep identical results on 600 markers', async (t) => {
  const { db, caller, capabilities, spy } = setup(t);
  const rows: (typeof mailChecked.$inferInsert)[] = [];
  const day = 86_400_000;

  for (let i = 0; i < 594; i++) {
    const mode = i % 5;
    rows.push({
      account: 'work',
      messageId: `noise-${i}@example.org`,
      subject: `Mail ${i}`,
      sender: 'hr@example.org',
      receivedAt: new Date(NOW - (mode === 3 ? 20 : 2) * day),
      checkedAt: new Date(NOW - (mode === 3 ? 20 : 2) * day),
      outcome: mode === 0 ? 'invalid' : 'read',
      answer: mode === 4 ? answer({ ask: '' }) : answer({ ask: `Richiesta ${i}` }),
      dismissedAt: mode === 1 ? new Date(NOW - day) : null,
      answeredAt: mode === 2 ? new Date(NOW - day) : null,
    });
  }
  rows.push(
    {
      account: 'work',
      messageId: 'todo-soon@example.org',
      subject: 'Scadenza vicina',
      sender: 'a@example.org',
      receivedAt: new Date(NOW - day),
      checkedAt: new Date(NOW - day),
      outcome: 'read',
      answer: answer({ ask: 'Invia CV', deadline: '2026-11-20' }),
    },
    {
      account: 'work',
      messageId: 'todo-open@example.org',
      subject: 'Domanda aperta',
      sender: 'b@example.org',
      receivedAt: new Date(NOW - 2 * day),
      checkedAt: new Date(NOW - 2 * day),
      outcome: 'read',
      answer: answer({ ask: 'Conferma orario' }),
    },
    {
      account: 'work',
      messageId: 'todo-old-deadline@example.org',
      subject: 'Vecchia con scadenza',
      sender: 'c@example.org',
      receivedAt: new Date(NOW - 25 * day),
      checkedAt: new Date(NOW - 25 * day),
      outcome: 'read',
      answer: answer({ ask: 'Compila modulo', deadline: '2026-11-20' }),
    },
    {
      account: 'work',
      messageId: 'todo-null-received@example.org',
      subject: 'Senza data ricevuta',
      sender: 'd@example.org',
      receivedAt: null,
      checkedAt: new Date(NOW - day),
      outcome: 'read',
      answer: answer({ ask: 'Rispondi entro domani' }),
    },
    {
      account: 'work',
      messageId: 'todo-old-dismissed@example.org',
      subject: 'Scartata',
      sender: 'e@example.org',
      receivedAt: new Date(NOW - day),
      checkedAt: new Date(NOW - day),
      outcome: 'read',
      answer: answer({ ask: 'Ignora', deadline: '2026-11-20' }),
      dismissedAt: new Date(NOW - 1000),
    },
    {
      account: 'work',
      messageId: 'todo-old-answered@example.org',
      subject: 'Gia risposta',
      sender: 'f@example.org',
      receivedAt: new Date(NOW - day),
      checkedAt: new Date(NOW - day),
      outcome: 'read',
      answer: answer({ ask: 'Gia fatta', deadline: '2026-11-20' }),
      answeredAt: new Date(NOW - 1000),
    },
  );
  assert.equal(rows.length, 600);
  db.insert(mailChecked).values(rows).run();

  spy.clear();
  const todos = await caller.mailCheck.todos();
  assert.deepEqual(
    todos.map((item) => item.ask),
    ['Invia CV', 'Rispondi entro domani', 'Conferma orario'],
  );
  const todoSql = spy.forTable('mail_checked').join('\n').toLowerCase();
  assert.match(todoSql, /where/);
  assert.match(todoSql, /outcome/);
  assert.match(todoSql, /dismissed_at/);
  assert.match(todoSql, /answered_at/);
  assert.match(todoSql, /received_at/);

  spy.clear();
  const cal = await caller.calendar({ from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(cal.deadlines.map((item) => item.ask).toSorted(), ['Compila modulo', 'Invia CV']);
  const calSql = spy.forTable('mail_checked').join('\n').toLowerCase();
  assert.match(calSql, /where/);
  assert.match(calSql, /outcome/);
  assert.match(calSql, /dismissed_at/);
  assert.match(calSql, /answered_at/);

  spy.clear();
  const brief = capabilities.get('brief:lavoro');
  assert.ok(isBriefSource(brief));
  const items = await brief.items('2026-11-20');
  assert.equal(items.length, 2);
  const briefSql = spy.forTable('mail_checked').join('\n').toLowerCase();
  assert.match(briefSql, /where/);
  assert.match(briefSql, /outcome/);
  assert.match(briefSql, /dismissed_at/);
  assert.match(briefSql, /answered_at/);

  spy.clear();
  const context = buildLavoroSpecialistContext(db, NOW);
  assert.match(context, /Invia CV/);
  // Posta closed to the chat: nothing found in the mail reaches the specialist.
  assert.doesNotMatch(buildLavoroSpecialistContext(db, NOW, true), /Invia CV|Mail con richiesta|Proposte posta/);
  const specSql = spy.forTable('mail_checked').join('\n').toLowerCase();
  assert.match(specSql, /where/);
  assert.match(specSql, /outcome/);
  assert.match(specSql, /dismissed_at/);
  assert.match(specSql, /answered_at/);
  assert.match(specSql, /received_at/);
});

void test('mailCheck.proposals caps results at 50 rows', async (t) => {
  const { db, caller, spy } = setup(t);
  db.insert(jobs)
    .values({
      key: 'job-1',
      comparisonKey: 'job-1',
      title: 'Developer',
      company: 'Acme',
      location: 'Torino',
      site: 'indeed',
      url: 'https://example.org/job-1',
      score: 10,
      total: 10,
      reasons: [],
      categories: [],
      isRemote: false,
      detailsMissing: false,
      firstSeen: new Date(NOW),
    })
    .run();
  db.insert(mailProposals)
    .values(
      Array.from({ length: 60 }, (_, index) => ({
        kind: 'status' as const,
        key: 'job-1',
        account: 'work',
        messageId: `prop-${index}@example.org`,
        subject: `Proposta ${index}`,
        why: 'test',
        status: 'interviewing' as const,
        createdAt: new Date(NOW - index * 1000),
      })),
    )
    .run();

  spy.clear();
  const proposals = await caller.mailCheck.proposals();
  assert.equal(proposals.length, 50);
  const sql = spy.forTable('mail_proposals').join('\n').toLowerCase();
  assert.match(sql, /limit/);
});
