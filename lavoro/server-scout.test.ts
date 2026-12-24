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
import { createCapabilityRegistry, type LlmCapability } from '../../apps/server/src/core/module.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { profileSchema } from './config.ts';
import { createFakeClock, settle } from './fake-clock.ts';
import { createFakeSource, makeCard } from './fake-source.ts';
import { silentLog, testProfile } from './harness.ts';
import { buildScoutInboxEntry, SCOUT_LINK } from './scout.ts';
import { createLavoroModule, type JobRow, type RuleRow } from './server.ts';
import type { Card } from './source.ts';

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
    auto: boolean;
    scout: boolean;
    responder: () => string | Promise<string>;
    recapAt?: () => number;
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
      auto: options.auto,
      scout: options.scout,
      profile: 'Profilo inventato',
      dailyCap: 10,
      manualReserve: 1,
    },
  });

  const capabilities = createCapabilityRegistry();
  const fakeLlm: LlmCapability = {
    lanes: () => ({ local: true, cloud: true }),
    async chat() {
      return { text: await options.responder(), calls: [], lane: 'cloud', model: 'qwen-test' };
    },
    async chatStream() {
      throw new Error('chatStream not used');
    },
  };
  capabilities.register('llm', fakeLlm);

  let onLocalLlm: (() => void) | undefined;
  const instance = createLavoroModule({
    sources,
    clock: fake.clock,
    ...(options.recapAt ? { recapNow: options.recapAt } : {}),
    profile,
  }).create({
    config: profile,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.reject(new Error('unexpected fetch')),
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
    capabilities,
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

const today = (hour: number, minute = 0) => new Date(2026, 10, 5, hour, minute).getTime();
const yesterday = (hour: number, minute = 0) => new Date(2026, 10, 4, hour, minute).getTime();

void test('unit: the postings of one morning, best first, with company, place and a reason that is not the place', () => {
  const alta = { verdict: 'alta' as const, possibility: 'alta' as const, codes: [], unverified: [], outdated: false };
  const night = { firstSeen: today(3), opinion: { ...alta, fit: [], contro: [] } };
  const rows: JobRow[] = [
    makeJobRow({
      key: 'k1',
      title: 'Tecnico elettronico Junior',
      company: 'Electro Srl',
      location: 'Borgo Finto, Piedmont, Italy',
      total: 40,
      firstSeen: today(3),
      opinion: { ...alta, fit: ['Sede a Borgo Finto, raggiungibile.', 'Accetta il diploma di perito.'], contro: [] },
    }),
    makeJobRow({ key: 'k2', title: 'Second role', company: 'Gamma Srl', total: 30, ...night }),
    makeJobRow({ key: 'early', title: 'Told yesterday', total: 99, ...night, firstSeen: yesterday(8, 59) }),
    makeJobRow({ key: 'late', title: 'For tomorrow', total: 99, ...night, firstSeen: today(9) }),
    makeJobRow({ key: 'media', total: 99, ...night, opinion: { ...alta, verdict: 'media', possibility: 'media' } }),
    makeJobRow({ key: 'no-op', total: 99, ...night, opinion: null }),
    makeJobRow({ key: 'archived', total: 99, ...night, archivedAt: today(4) }),
    makeJobRow({
      key: 'applied',
      total: 99,
      ...night,
      application: { appliedAt: today(4), status: 'pending', closedAt: null, reason: null, notes: null },
    }),
    makeJobRow({ key: 'blocked', company: 'Blocked Srl', total: 99, ...night }),
  ];
  const entry = buildScoutInboxEntry(rows, [makeRule()], today(9, 5));
  assert.deepEqual(entry, {
    title: '2 annunci nuovi con possibilità alta',
    summary: [
      '2 annunci nuovi con possibilità alta.',
      'Tecnico elettronico Junior\nElectro Srl, Borgo Finto\nAccetta il diploma di perito.',
      'Second role\nGamma Srl, Exampleville',
    ].join('\n\n'),
    link: SCOUT_LINK,
    dedupeKey: 'scout:2026-11-05',
  });
  assert.equal(buildScoutInboxEntry(rows.slice(4), [makeRule()], today(9, 5)), null);
});

void test('unit: every posting falls in exactly one morning, whatever hour each day starts at', () => {
  const hours = { sunday: 10, monday: 9, tuesday: 9, wednesday: 11, thursday: 8, friday: 9, saturday: 10 };
  for (let hour = 0; hour < 48; hour++) {
    const row = makeJobRow({ key: 'one', firstSeen: new Date(2026, 10, 4, hour).getTime() });
    const told = [4, 5, 6].filter((day) =>
      buildScoutInboxEntry([row], [], new Date(2026, 10, day, 21).getTime(), hours),
    );
    assert.equal(told.length, 1, `hour ${hour}: told ${told.length} times`);
  }
});

void test('unit: a long message leaves out whole lines, never cuts one, and says how many postings are left', () => {
  const reason =
    'Chiede esattamente gli strumenti usati nei due lavori precedenti, con contratto stabile e orario pieno.';
  const rows = Array.from({ length: 7 }, (_, i) =>
    makeJobRow({
      key: `long-${i}`,
      title: `Ingegnere Software Piattaforma Distribuita ${i}`,
      company: `Azienda Numero ${i} SpA`,
      total: 100 - i,
      firstSeen: today(3),
      opinion: {
        verdict: 'alta',
        possibility: 'alta',
        codes: [],
        unverified: [],
        outdated: false,
        fit: [reason],
        contro: [],
      },
    }),
  );
  const summary = buildScoutInboxEntry(rows, [], today(9, 5))?.summary ?? '';
  assert.ok(summary.length <= 600, String(summary.length));
  assert.match(summary, /^7 annunci nuovi/);
  assert.match(summary, /E altri 2 nella pagina\.$/);
  assert.equal(summary.match(/Azienda Numero \d SpA, Exampleville/g)?.length, 5);
  assert.ok(summary.includes(reason));
  assert.doesNotMatch(summary, /…/);
});

void test('Pareri batches write nothing: the hourly recap writes one row after the Brief hour, once a day', async (t) => {
  let at = today(8, 5);
  const env = setupScoutEnv(t, {
    cards: [
      makeCard('indeed', 1, { company: 'Alpha Corp', title: 'Frontend alpha' }),
      makeCard('indeed', 2, { company: 'Beta Corp', title: 'Frontend beta' }),
    ],
    auto: true,
    scout: true,
    responder: () => opinionJson('alta'),
    recapAt: () => at,
  });
  await env.caller.raccogli();
  await env.fake.drain();
  await settle();
  env.triggerLocalLlm();
  await env.fake.drain();
  await settle();
  assert.equal(env.inbox.list().length, 0);

  await env.caller.recap();
  assert.equal(env.inbox.list().length, 0, 'before the Brief hour');
  // The fake clock found the postings on the morning of 5 November: they are told on the first day that covers it.
  for (const day of [5, 6, 7])
    for (const hour of [9, 10, 15]) {
      at = new Date(2026, 10, day, hour, 5).getTime();
      await env.caller.recap();
    }
  const rows = env.inbox.list();
  assert.equal(rows.length, 1);
  assert.match(rows[0]?.summary ?? '', /Frontend alpha\nAlpha Corp/);
});

void test('with the summary off the recap writes no postings', async (t) => {
  let at = today(9, 5);
  const env = setupScoutEnv(t, {
    cards: [makeCard('indeed', 1, { title: 'Frontend alpha' })],
    auto: true,
    scout: false,
    responder: () => opinionJson('alta'),
    recapAt: () => at,
  });
  await env.caller.raccogli();
  await env.fake.drain();
  await settle();
  for (const day of [5, 6]) {
    at = new Date(2026, 10, day, 9, 5).getTime();
    await env.caller.recap();
  }
  assert.equal(env.inbox.list().length, 0);
});
