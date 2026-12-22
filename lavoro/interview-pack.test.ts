import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets } from '../../apps/server/src/core/auth.ts';
import { configSchema } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createInbox, scopeInboxWriter } from '../../apps/server/src/core/inbox.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createCapabilityRegistry, localDay } from '../../apps/server/src/core/module.ts';
import { createScheduler } from '../../apps/server/src/core/scheduler.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { silentLog, testProfile } from './harness.ts';
import {
  buildInterviewPack,
  buildPrepareInterviewPrompt,
  extractOnlineLink,
  interviewPackDedupeKey,
  nextLocalDay,
} from './interview-pack.ts';
import * as schema from './schema.ts';
import { createLavoroModule } from './server.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

function setupPackServer(
  t: TestContext,
  options: {
    initialNow: number;
    invokeAction?: (action: string, input?: unknown) => Promise<unknown>;
  },
) {
  let currentNow = options.initialNow;
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'], now: options.initialNow });

  const db = openDatabase(':memory:', migrations);
  const coreDb = openDb(':memory:');
  const inbox = createInbox({ db: coreDb, now: () => currentNow });
  const moduleInbox = scopeInboxWriter(inbox.writer, 'lavoro');

  const seeded: Array<{ action: string; spec: Parameters<ReturnType<typeof createScheduler>['seed']>[1] }> = [];
  let callerRef: ReturnType<ReturnType<typeof createLavoroModule>['create']>['router']['createCaller'] extends (
    ...args: never[]
  ) => infer R
    ? R
    : never;

  const scheduler = createScheduler({
    db: coreDb,
    log: silentLog,
    now: () => currentNow,
    invoke: async (action) => {
      if (action === 'lavoro.interviewPack') return callerRef.interviewPack();
      return undefined;
    },
  });

  const instance = createLavoroModule({
    clock: { now: () => currentNow, sleep: () => Promise.resolve() },
  }).create({
    config: testProfile(),
    db,
    capabilities: createCapabilityRegistry(),
    run: createFakeDesktop(),
    fetch: () => {
      throw new Error('No network expected');
    },
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
    trackJob: () => ({ id: 'job-1', log: () => {}, finish: () => {} }),
    seedSchedule: (action, spec) => {
      seeded.push({ action, spec });
      scheduler.seed(action, spec);
    },
    inbox: moduleInbox,
    invokeAction: options.invokeAction,
  });

  const caller = instance.router.createCaller({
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
  callerRef = caller;

  t.after(async () => {
    await scheduler.close();
    await instance.close?.();
    db.$client.close();
    coreDb.$client.close();
  });

  async function advance(ms: number) {
    currentNow += ms;
    t.mock.timers.tick(ms);
    await flush();
    await scheduler.flush();
  }

  return {
    db,
    coreDb,
    inbox,
    scheduler,
    seeded,
    caller,
    now: () => currentNow,
    advance,
  };
}

function seedApplication(
  db: ReturnType<typeof openDatabase>,
  args: {
    key: string;
    company: string;
    title: string;
    location?: string;
    possibility?: 'alta' | 'media' | 'bassa' | 'fuori';
    mailSubject?: string;
    mailDate?: Date;
  },
) {
  const now = new Date(2026, 11, 10, 10, 0);
  db.insert(schema.jobs)
    .values({
      key: args.key,
      comparisonKey: args.key,
      title: args.title,
      company: args.company,
      location: args.location ?? '',
      site: 'indeed',
      url: `https://jobs.example.test/${args.key}`,
      score: 8,
      total: 8,
      reasons: [],
      categories: [],
      isRemote: false,
      detailsMissing: false,
      firstSeen: now,
    })
    .run();

  db.insert(schema.jobApplied)
    .values({
      key: args.key,
      appliedAt: now,
      status: 'pending',
    })
    .run();

  if (args.possibility) {
    db.insert(schema.opinions)
      .values({
        key: args.key,
        verdict: {
          codes: [],
          verdict: args.possibility,
          why: 'Profilo allineato.',
          fit: ['Requisiti presenti'],
          contro: ['Nessuno'],
          next: 'Prepara il colloquio',
          unverified: [],
        },
        model: 'fixture',
        inputHash: 'hash-1',
        createdAt: now,
      })
      .run();
  }

  if (args.mailSubject) {
    const mailAt = args.mailDate ?? now;
    db.insert(schema.mailChecked)
      .values({
        account: 'work',
        messageId: `msg-${args.key}`,
        subject: args.mailSubject,
        sender: 'hr@example.test', // guard-private: allow Synthetic fixture address
        receivedAt: mailAt,
        checkedAt: mailAt,
        outcome: 'read',
        answer: null,
      })
      .run();
    db.insert(schema.jobMailLink)
      .values({
        key: args.key,
        account: 'work',
        messageId: `msg-${args.key}`,
        linkedAt: mailAt,
        linkReason: 'address',
      })
      .run();
  }
}

void test('buildInterviewPack includes every fact in summary and omits deleted interviews', () => {
  const scheduledAt = new Date(2026, 11, 17, 10, 30);
  const now = new Date(2026, 11, 16, 18, 0);

  const built = buildInterviewPack({
    interview: { id: 12, key: 'k-1', scheduledAt, label: 'Sede via Roma 10, Torino', removedAt: null },
    job: { key: 'k-1', company: 'Beta SRL', title: 'Sviluppatore Backend', location: 'Torino' },
    application: { appliedAt: new Date(2026, 11, 10, 9, 0), status: 'interviewing', closedAt: null },
    lastMail: { subject: 'Conferma colloquio tecnico', at: new Date(2026, 11, 14, 15, 0) },
    possibility: 'alta',
    now,
  });

  assert.ok(built);
  assert.equal(built.dedupeKey, interviewPackDedupeKey(12, localDay(scheduledAt)));
  assert.ok(built.title.includes('Beta SRL'));
  assert.ok(built.title.includes('Sviluppatore Backend'));
  // Every fact must appear in the item body (`summary`), not only in `title`.
  assert.ok(built.summary.includes('Beta SRL, Sviluppatore Backend'));
  assert.ok(built.summary.includes('10:30'));
  assert.ok(built.summary.includes('Sede via Roma 10, Torino'));
  assert.ok(built.summary.includes('Conferma colloquio tecnico'));
  assert.ok(built.summary.includes('Possibilità alta'));
  assert.ok(!built.summary.includes('\u2014'));
  assert.deepEqual(
    built.replies?.map((r) => [r.label, r.action ?? r.link]),
    [
      ['Prepara il colloquio', 'lavoro.prepareInterviewPack'],
      ['Apri la candidatura', '/desk/ricerca?tab=candidature&job=k-1'],
    ],
  );

  // Deleted interview writes nothing.
  const deleted = buildInterviewPack({
    interview: { id: 12, key: 'k-1', scheduledAt, label: 'Sede via Roma 10', removedAt: now },
    job: { key: 'k-1', company: 'Beta SRL', title: 'Sviluppatore Backend', location: 'Torino' },
    application: { appliedAt: new Date(2026, 11, 10, 9, 0), status: 'interviewing', closedAt: null },
    lastMail: null,
    possibility: null,
    now,
  });
  assert.equal(deleted, null);
});

void test('buildInterviewPack handles moved day, no mail, no place, and online link', () => {
  const dayOne = new Date(2026, 11, 17, 14, 0);
  const dayTwo = new Date(2026, 11, 18, 15, 30);
  const now = new Date(2026, 11, 16, 18, 0);

  const first = buildInterviewPack({
    interview: { id: 5, key: 'k-2', scheduledAt: dayOne, label: '', removedAt: null },
    job: { key: 'k-2', company: 'Gamma SpA', title: 'QA Engineer', location: '' },
    application: { appliedAt: new Date(2026, 11, 5, 9, 0), status: 'interviewing', closedAt: null },
    lastMail: null,
    possibility: null,
    now,
  });
  assert.ok(first);
  assert.ok(!first.summary.includes('Ultima mail'));
  assert.ok(!first.summary.includes('Parere'));
  assert.equal(first.summary.split('\n').length, 1);

  // Moved interview produces a different dedupe key for the new day.
  const moved = buildInterviewPack({
    interview: {
      id: 5,
      key: 'k-2',
      scheduledAt: dayTwo,
      label: 'Colloquio tecnico https://meet.example.test/room-42',
      removedAt: null,
    },
    job: { key: 'k-2', company: 'Gamma SpA', title: 'QA Engineer', location: 'Milano' },
    application: { appliedAt: new Date(2026, 11, 5, 9, 0), status: 'interviewing', closedAt: null },
    lastMail: null,
    possibility: 'media',
    now: new Date(2026, 11, 17, 18, 0),
  });
  assert.ok(moved);
  assert.notEqual(moved.dedupeKey, first.dedupeKey);
  assert.ok(moved.summary.includes('Colloquio tecnico'));
  assert.ok(moved.summary.includes('Online: https://meet.example.test/room-42'));
  assert.ok(moved.summary.includes('Possibilità media'));

  assert.deepEqual(extractOnlineLink('Videochiamata (https://meet.example.test/abc).'), {
    url: 'https://meet.example.test/abc',
    text: 'Videochiamata',
  });
  assert.ok(
    buildPrepareInterviewPrompt({
      company: 'Gamma SpA',
      title: 'QA Engineer',
      scheduledAt: dayTwo,
      label: 'Colloquio tecnico https://meet.example.test/room-42',
    }).length <= 300,
  );
});

void test('scheduler fires at 18:00 for tomorrow interview, writes late-created immediately, and never duplicates', async (t) => {
  const start = new Date(2026, 11, 16, 17, 50, 0, 0).getTime();
  const s = setupPackServer(t, { initialNow: start });

  assert.ok(
    s.seeded.some(
      (entry) => entry.action === 'lavoro.interviewPack' && entry.spec.kind === 'daily' && entry.spec.time === '18:00',
    ),
  );

  seedApplication(s.db, {
    key: 'app-1',
    company: 'Alpha Tech',
    title: 'Ingegnere Software',
    location: 'Torino',
    possibility: 'alta',
    mailSubject: 'Invito colloquio conoscitivo',
    mailDate: new Date(2026, 11, 15, 11, 0),
  });
  const tomorrowMorning = new Date(2026, 11, 17, 9, 30, 0, 0).getTime();
  await s.caller.addInterview({ key: 'app-1', scheduledAt: tomorrowMorning, label: 'Conoscitivo HR' });

  // Before 18:00 (created at 17:50): not written immediately.
  assert.equal(s.inbox.list().length, 0);

  s.scheduler.start();
  await flush();
  assert.equal(s.inbox.list().length, 0);

  // Advance to 18:00:01 -> daily schedule fires once.
  await s.advance(10 * 60_000 + 1_000);
  const after18 = s.inbox.list();
  assert.equal(after18.length, 1);
  assert.ok(after18[0]?.summary.includes('Alpha Tech, Ingegnere Software'));
  assert.ok(after18[0]?.summary.includes('Invito colloquio conoscitivo'));
  assert.ok(after18[0]?.summary.includes('Possibilità alta'));

  // Calling interviewPack again on the same day never writes a duplicate.
  const secondRun = await s.caller.interviewPack();
  assert.deepEqual(secondRun, { matched: 1, written: 0 });
  assert.equal(s.inbox.list().length, 1);

  // Advance to 19:30 and create a late interview for tomorrow -> written at once.
  await s.advance(90 * 60_000);
  seedApplication(s.db, {
    key: 'app-2',
    company: 'Delta Sistemi',
    title: 'DevOps',
    location: 'Milano',
  });
  const lateCreated = await s.caller.addInterview({
    key: 'app-2',
    scheduledAt: new Date(2026, 11, 17, 15, 0, 0, 0).getTime(),
    label: 'Online https://meet.example.test/delta',
  });
  const afterLate = s.inbox.list();
  assert.equal(afterLate.length, 2);
  assert.ok(
    afterLate.some(
      (item) => item.summary.includes('Delta Sistemi') && item.summary.includes('https://meet.example.test/delta'),
    ),
  );

  // Moving app-2's interview to the day after tomorrow does not write now (target is still Dec 17),
  // then at 18:00 on Dec 17 it writes a new pack for Dec 18.
  const dec18Morning = new Date(2026, 11, 18, 11, 0, 0, 0).getTime();
  await s.caller.updateInterview({ id: lateCreated.id, scheduledAt: dec18Morning });
  assert.equal(s.inbox.list().length, 2);

  const nextDay18 = new Date(2026, 11, 17, 18, 0, 1, 0).getTime();
  await s.advance(nextDay18 - s.now());
  assert.equal(nextLocalDay(s.now()), '2026-12-18');
  const afterMove = s.inbox.list();
  assert.equal(afterMove.length, 3);
  assert.ok(afterMove.some((item) => item.summary.includes('Delta Sistemi') && item.summary.includes('11:00')));
});

void test('prepareInterviewPack delegates to specialist when available and writes readable fallback when no model answers', async (t) => {
  const nowMs = new Date(2026, 11, 16, 18, 15, 0, 0).getTime();
  const asked: Array<{ action: string; input: unknown }> = [];
  let shouldFail = false;

  const s = setupPackServer(t, {
    initialNow: nowMs,
    invokeAction: async (action, input) => {
      asked.push({ action, input });
      if (shouldFail) throw new Error('Peer node offline');
      return { steps: [], text: 'Ecco i punti chiave.' };
    },
  });

  seedApplication(s.db, {
    key: 'app-prep',
    company: 'Epsilon Labs',
    title: 'Data Engineer',
  });
  const created = await s.caller.addInterview({
    key: 'app-prep',
    scheduledAt: new Date(2026, 11, 17, 10, 0, 0, 0).getTime(),
    label: 'Tecnico',
  });

  assert.equal(s.inbox.list().length, 1);

  const okRes = await s.caller.prepareInterviewPack({ interviewId: created.id });
  assert.deepEqual(okRes, { ok: true, fallback: false });
  assert.deepEqual(asked, [
    {
      action: 'assistant.ask',
      input: {
        text: buildPrepareInterviewPrompt({
          company: 'Epsilon Labs',
          title: 'Data Engineer',
          scheduledAt: new Date(2026, 11, 17, 10, 0, 0, 0),
          label: 'Tecnico',
        }),
        specialist: 'lavoro',
      },
    },
  ]);

  // When PC is off and cloud is down (assistant.ask throws), fallback writes a readable message and resolves the pack.
  shouldFail = true;
  const fallbackRes = await s.caller.prepareInterviewPack({ interviewId: created.id });
  assert.deepEqual(fallbackRes, { ok: false, fallback: true });

  const items = s.inbox.list();
  assert.equal(items.length, 2);
  const packItem = items.find((item) => item.title.includes('Colloquio domani'));
  const fallbackItem = items.find((item) => item.title.includes('Preparazione colloquio non disponibile'));
  assert.ok(packItem?.outcome?.startsWith('Nessun modello disponibile alle '));
  assert.ok(fallbackItem?.summary.includes('Epsilon Labs, Data Engineer'));
  assert.ok(fallbackItem?.summary.includes('nessun modello risponde'));
});
