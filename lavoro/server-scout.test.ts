import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createInbox, scopeInboxWriter } from '../../apps/server/src/core/inbox.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createLlmGate } from '../../apps/server/src/core/llm-gate.ts';
import { createCapabilityRegistry, TRPCError } from '../../apps/server/src/core/module.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { profileSchema } from './config.ts';
import { createFakeClock, settle } from './fake-clock.ts';
import { createFakeSource, makeCard } from './fake-source.ts';
import { silentLog, testProfile } from './harness.ts';
import { buildScoutInboxEntry, SCOUT_LINK } from './scout.ts';
import { createLavoroModule, type JobRow, type RuleRow } from './server.ts';
import type { Card } from './source.ts';

const DAY_MS = 86_400_000;
const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

function makeJobRow(patch: Partial<JobRow> & { key: string }): JobRow {
  return {
    comparisonKey: patch.key,
    title: 'Developer',
    company: 'Acme',
    location: 'Exampleville',
    site: 'indeed',
    url: `https://indeed.example/jobs/${patch.key}`,
    applyUrl: null,
    score: 10,
    total: 10,
    reasons: [],
    categories: ['review'],
    description: 'TypeScript',
    descriptionHtml: null,
    workMode: 'remote',
    isRemote: true,
    detailsMissing: false,
    hasCv: false,
    postedAt: null,
    firstSeen: Date.UTC(2026, 10, 5, 8, 0, 0),
    importedAt: null,
    blacklistRule: null,
    archivedAt: null,
    deletedAt: null,
    application: null,
    companyApplications: [],
    opinion: {
      verdict: 'alta',
      possibility: 'alta',
      codes: [],
      unverified: [],
      outdated: false,
    },
    ...patch,
  };
}

function makeRule(patch: Partial<RuleRow> = {}): RuleRow {
  return {
    id: 1,
    enabled: true,
    field: 'company',
    matchType: 'equals',
    value: 'Blocked Srl',
    note: 'excluded',
    createdAt: 0,
    ...patch,
  };
}

function setupScoutEnv(
  t: TestContext,
  options: {
    cards: Card[];
    provider: 'gemini' | 'ollama';
    auto: boolean;
    scout: boolean;
    responder: () => Response | Promise<Response>;
  },
) {
  const db = openDatabase(':memory:', migrations);
  const coreDb = openDb(':memory:');
  t.after(() => {
    db.$client.close();
    coreDb.$client.close();
  });

  const fake = createFakeClock();
  const inbox = createInbox({ db: coreDb, now: fake.clock.now });
  const rawGate = createLlmGate();
  const gate = Object.assign(
    <T>(cap: number, call: (signal: AbortSignal) => Promise<T>, gateOptions?: { counted?: boolean }) =>
      rawGate(cap, call, { counted: gateOptions?.counted }),
    { used: rawGate.used, setStore: rawGate.setStore },
  );
  const sources = [
    createFakeSource({
      catalog: (input) => (input.query.name === 'Web' ? options.cards : []),
      delayMs: 0,
      describe: () => 'TypeScript engineer',
    }),
  ];
  const profile = profileSchema.parse({
    ...testProfile((p) => {
      p.filter.minScore = -10;
      p.filter.minTitleScore = -10;
      Object.assign(p.weights.title, {
        alpha: 20,
        beta: 16,
        gamma: 12,
        delta: 8,
        epsilon: 4,
        zeta: 1,
      });
    }),
    parere: {
      provider: options.provider,
      auto: options.auto,
      scout: options.scout,
      model: options.provider === 'ollama' ? 'qwen3:8b' : 'gemini-2.5-flash',
      profile: 'Profilo inventato',
      dailyCap: 10,
      manualReserve: 1,
      perMinute: 12,
      ...(options.provider === 'gemini' ? { key: 'invented-key' } : {}),
    },
  });

  let onLocalLlm: (() => void) | undefined;
  const instance = createLavoroModule({
    sources,
    clock: fake.clock,
    gate,
    fetch: () => Promise.resolve(options.responder()),
    profile,
  }).create({
    config: profile,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.resolve(options.responder()),
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    capabilities: createCapabilityRegistry(),
    inbox: scopeInboxWriter(inbox.writer, 'lavoro'),
    trackJob: () => ({ id: 'job-1', log: () => {}, finish: () => {} }),
    seedSchedule: () => {},
    onCapability: (cap, listener) => {
      if (cap === 'local-llm') onLocalLlm = listener;
      return () => {
        if (onLocalLlm === listener) onLocalLlm = undefined;
      };
    },
  });
  t.after(() => instance.close?.());

  const caller = instance.router.createCaller({
    db: coreDb,
    files: createFiles(),
    jobs: createJobRunner(coreDb, streamSpawn, 1),
    config: { ...emptyConfig, modules: { lavoro: profile } },
    run: createFakeDesktop(),
    client: { kind: 'loopback' },
    sockets: createDeviceSockets(),
    remoteAddress: '',
    restart: () => false,
  });

  return {
    caller,
    inbox,
    fake,
    triggerLocalLlm: () => onLocalLlm?.(),
  };
}

function opinionJson(verdict: 'alta' | 'media' | 'bassa' | 'fuori') {
  return JSON.stringify({
    verdict,
    why: 'Valutazione di test',
    fit: ['TypeScript'],
    contro: [],
    next: 'Leggi offerta',
    unverified: [],
    codes: [],
  });
}

void test('D1 unit: selects up to 5 recent high-possibility review postings ordered by Interesse and builds scout entry', () => {
  const now = Date.UTC(2026, 10, 5, 18, 0, 0);
  const rules = [makeRule()];
  const rows: JobRow[] = [
    makeJobRow({ key: 'k1', title: 'Lowest selected', company: 'Beta Srl', total: 10, firstSeen: now - 1000 }),
    makeJobRow({ key: 'k2', title: 'Sixth drops out', company: 'Six SpA', total: 5, firstSeen: now - 1000 }),
    makeJobRow({ key: 'k3', title: 'Top role', company: 'Alpha SpA', total: 40, firstSeen: now - DAY_MS }),
    makeJobRow({ key: 'k4', title: 'Second role', company: 'Gamma Srl', total: 30, firstSeen: now - 5000 }),
    makeJobRow({ key: 'k5', title: 'Third role', company: 'Delta Srl', total: 20, firstSeen: now - 2000 }),
    makeJobRow({ key: 'k6', title: 'Fourth role', company: 'Epsilon Srl', total: 15, firstSeen: now - 3000 }),
    // Excluded by age, verdict, archived state, applied state, or active blacklist rule.
    makeJobRow({ key: 'old', title: 'Too old', total: 99, firstSeen: now - DAY_MS - 1 }),
    makeJobRow({
      key: 'media',
      title: 'Medium chance',
      total: 99,
      firstSeen: now - 1000,
      opinion: { verdict: 'media', possibility: 'media', codes: [], unverified: [], outdated: false },
    }),
    makeJobRow({ key: 'no-op', title: 'Pending', total: 99, firstSeen: now - 1000, opinion: null }),
    makeJobRow({ key: 'archived', title: 'Archived', total: 99, firstSeen: now - 1000, archivedAt: now - 500 }),
    makeJobRow({
      key: 'applied',
      title: 'Applied',
      total: 99,
      firstSeen: now - 1000,
      application: { appliedAt: now - 500, status: 'pending', closedAt: null, reason: null, notes: null },
    }),
    makeJobRow({ key: 'blocked', title: 'Blacklisted', company: 'Blocked Srl', total: 99, firstSeen: now - 1000 }),
  ];

  const entry = buildScoutInboxEntry(rows, rules, now);
  assert.ok(entry);
  assert.equal(entry.title, 'Usciti oggi: 5 con possibilità alta');
  assert.equal(entry.link, SCOUT_LINK);
  assert.match(entry.dedupeKey ?? '', /^scout:[0-9a-f]{24}$/);
  assert.deepEqual(entry.summary.split('\n'), [
    'Alpha SpA: Top role',
    'Gamma Srl: Second role',
    'Delta Srl: Third role',
    'Epsilon Srl: Fourth role',
    'Beta Srl: Lowest selected',
  ]);

  const reversedEntry = buildScoutInboxEntry(rows.toReversed(), rules, now);
  assert.equal(reversedEntry?.dedupeKey, entry.dedupeKey);
});

void test('D1 unit: singular title, 600-char summary cap, and null when nothing qualifies', () => {
  const now = Date.UTC(2026, 10, 5, 18, 0, 0);
  const single = buildScoutInboxEntry(
    [makeJobRow({ key: 'one', company: 'Studio Rossi', title: 'Fullstack TS', total: 25, firstSeen: now - 1000 })],
    [],
    now,
  );
  assert.ok(single);
  assert.equal(single.title, 'Uscito oggi: 1 con possibilità alta');
  assert.equal(single.summary, 'Studio Rossi: Fullstack TS');

  const longRows = [1, 2, 3, 4, 5].map((index) =>
    makeJobRow({
      key: `long-${index}`,
      company: `Azienda Molto Lunga Numero ${index}`.repeat(3),
      title: `Ruolo Ingegneristico Molto Dettagliato ${index}`.repeat(3),
      total: 100 - index,
      firstSeen: now - index * 1000,
    }),
  );
  const capped = buildScoutInboxEntry(longRows, [], now);
  assert.ok(capped);
  assert.ok(capped.summary.length <= 600);
  assert.ok(capped.summary.endsWith('…'));

  assert.equal(
    buildScoutInboxEntry(
      [
        makeJobRow({
          key: 'only-media',
          firstSeen: now - 1000,
          opinion: { verdict: 'media', possibility: 'media', codes: [], unverified: [], outdated: false },
        }),
      ],
      [],
      now,
    ),
    null,
  );
});

void test('Decision 6 unit: postings recap includes Va/Contro from Parere, omits empty Contro, and fits 5 long items in 600 chars', () => {
  const now = Date.UTC(2026, 10, 5, 18, 0, 0);

  const both = buildScoutInboxEntry(
    [
      makeJobRow({
        key: 'both',
        company: 'Acme Srl',
        title: 'Backend TS',
        firstSeen: now - 1000,
        opinion: {
          verdict: 'alta',
          possibility: 'alta',
          codes: [],
          unverified: [],
          outdated: false,
          fit: ['Full remote'],
          contro: ['Sede lontana'],
        },
      }),
    ],
    [],
    now,
  );
  assert.equal(both?.summary, 'Acme Srl: Backend TS\nVa: Full remote. Contro: Sede lontana.');

  const fitOnly = buildScoutInboxEntry(
    [
      makeJobRow({
        key: 'fit-only',
        company: 'Studio Verdi',
        title: 'Frontend TS',
        firstSeen: now - 1000,
        opinion: {
          verdict: 'alta',
          possibility: 'alta',
          codes: [],
          unverified: [],
          outdated: false,
          fit: ['TypeScript'],
          contro: [],
        },
      }),
    ],
    [],
    now,
  );
  assert.equal(fitOnly?.summary, 'Studio Verdi: Frontend TS\nVa: TypeScript.');

  const longFive = [1, 2, 3, 4, 5].map((index) =>
    makeJobRow({
      key: `long-parere-${index}`,
      company: `AziendaNumero${index} Molto Lunga SpA`,
      title: `Ingegnere Software Senior Piattaforma Distribuita ${index}`,
      total: 100 - index,
      firstSeen: now - index * 1000,
      opinion: {
        verdict: 'alta',
        possibility: 'alta',
        codes: [],
        unverified: [],
        outdated: false,
        fit: [`Stack TypeScript moderno con contratto stabile e lavoro completamente da remoto ${index}`.repeat(2)],
        contro: [`Richiesta esperienza su sistemi legacy specifici e reperibilita occasionale ${index}`.repeat(2)],
      },
    }),
  );
  const capped = buildScoutInboxEntry(longFive, [], now);
  assert.ok(capped);
  assert.ok(capped.summary.length <= 600);
  for (let index = 1; index <= 5; index++) {
    assert.ok(capped.summary.includes(`AziendaNumero${index}`), `missing company ${index}`);
  }
  assert.equal(capped.summary.match(/Va: /g)?.length, 5);
  assert.equal(capped.summary.match(/Contro: /g)?.length, 5);
});

void test('D1 + D2: manual pareriMancanti and requestOpinion never write a scout inbox row', async (t) => {
  const cards = [makeCard('indeed', 1, { title: 'Frontend alpha' }), makeCard('indeed', 2, { title: 'Frontend beta' })];
  const env = setupScoutEnv(t, {
    cards,
    provider: 'gemini',
    auto: false,
    scout: true,
    responder: () => Response.json({ candidates: [{ content: { parts: [{ text: opinionJson('alta') }] } }] }),
  });

  await env.caller.raccogli();
  await env.fake.drain();
  await settle();
  assert.equal(env.inbox.list().length, 0);

  const missing = await env.caller.pareriMancanti();
  assert.equal(missing.started, true);
  await env.fake.drain();
  await settle();
  assert.equal(env.inbox.list().length, 0);

  const listing = await env.caller.list();
  const first = listing.jobs[0];
  assert.ok(first);
  await env.caller.requestOpinion({ key: first.key, redo: true });
  assert.equal(env.inbox.list().length, 0);
});

void test('D1: automatic post-raccolta batch writes nothing when scout is off or no alta posting exists', async (t) => {
  const cards = [makeCard('indeed', 1, { title: 'Frontend alpha' })];
  const disabled = setupScoutEnv(t, {
    cards,
    provider: 'gemini',
    auto: true,
    scout: false,
    responder: () => Response.json({ candidates: [{ content: { parts: [{ text: opinionJson('alta') }] } }] }),
  });
  await disabled.caller.raccogli();
  await disabled.fake.drain();
  await settle();
  assert.equal(disabled.inbox.list().length, 0);

  const mediaOnly = setupScoutEnv(t, {
    cards,
    provider: 'gemini',
    auto: true,
    scout: true,
    responder: () => Response.json({ candidates: [{ content: { parts: [{ text: opinionJson('media') }] } }] }),
  });
  await mediaOnly.caller.raccogli();
  await mediaOnly.fake.drain();
  await settle();
  assert.equal(mediaOnly.inbox.list().length, 0);
});

void test('D1 + D2: automatic post-raccolta batch writes one scout row capped at 5 ordered by Interesse', async (t) => {
  const cards = [
    makeCard('indeed', 1, { company: 'Zeta Corp', title: 'Frontend zeta' }),
    makeCard('indeed', 2, { company: 'Alpha Corp', title: 'Frontend alpha' }),
    makeCard('indeed', 3, { company: 'Gamma Corp', title: 'Frontend gamma' }),
    makeCard('indeed', 4, { company: 'Epsilon Corp', title: 'Frontend epsilon' }),
    makeCard('indeed', 5, { company: 'Beta Corp', title: 'Frontend beta' }),
    makeCard('indeed', 6, { company: 'Delta Corp', title: 'Frontend delta' }),
  ];
  const env = setupScoutEnv(t, {
    cards,
    provider: 'gemini',
    auto: true,
    scout: true,
    responder: () => Response.json({ candidates: [{ content: { parts: [{ text: opinionJson('alta') }] } }] }),
  });

  await env.caller.raccogli();
  await env.fake.drain();
  await settle();

  const items = env.inbox.list();
  assert.equal(items.length, 1);
  const item = items[0];
  assert.ok(item);
  assert.equal(item.writer, 'lavoro');
  assert.equal(item.title, 'Usciti oggi: 5 con possibilità alta');
  assert.equal(item.link, '/desk/ricerca?tab=annunci&segment=review');
  assert.deepEqual(item.summary.split('\n'), [
    'Alpha Corp: Frontend alpha',
    'Va: TypeScript.',
    'Beta Corp: Frontend beta',
    'Va: TypeScript.',
    'Gamma Corp: Frontend gamma',
    'Va: TypeScript.',
    'Delta Corp: Frontend delta',
    'Va: TypeScript.',
    'Epsilon Corp: Frontend epsilon',
    'Va: TypeScript.',
  ]);
  assert.ok(!item.summary.includes('Zeta Corp'));
});

void test('D2: automatic local-llm batch writes one scout row and dedupeKey avoids duplicate batch notifications', async (t) => {
  let peerOnline = false;
  const cards = [makeCard('indeed', 1, { company: 'Officina Web', title: 'Frontend alpha' })];
  const env = setupScoutEnv(t, {
    cards,
    provider: 'ollama',
    auto: true,
    scout: true,
    responder: () => {
      if (!peerOnline) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Peer node offline' });
      return Response.json({ message: { content: opinionJson('alta') } });
    },
  });

  await env.caller.raccogli();
  await env.fake.drain();
  await settle();
  const offlineState = await env.caller.state();
  assert.equal(offlineState.status, 'ready');
  assert.equal(offlineState.pareri?.done, 0);
  assert.equal(env.inbox.list().length, 0);

  peerOnline = true;
  env.triggerLocalLlm();
  await env.fake.drain();
  await settle();
  const onlineState = await env.caller.state();
  assert.equal(onlineState.status, 'ready');
  assert.equal(onlineState.pareri?.done, 1);

  const items = env.inbox.list();
  assert.equal(items.length, 1);
  const first = items[0];
  assert.ok(first);
  assert.equal(first.writer, 'lavoro');
  assert.equal(first.title, 'Uscito oggi: 1 con possibilità alta');
  assert.equal(first.summary, 'Officina Web: Frontend alpha\nVa: TypeScript.');
  assert.equal(first.link, SCOUT_LINK);

  // Re-announcing local-llm or retrying the same batch must not insert a second row.
  env.triggerLocalLlm();
  await env.fake.drain();
  await settle();
  assert.equal(env.inbox.list().length, 1);
});
