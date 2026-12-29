import assert from 'node:assert/strict';
import { test } from 'node:test';
import { eq } from '../../apps/server/src/core/module-db.ts';
import { fileURLToPath } from 'node:url';
import {
  LlmHttpError,
  type LlmCapability,
  type LlmOptions,
  type MailCapability,
  type MailThreadEntry,
} from '../../apps/server/src/core/module.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import type { Profile } from './config.ts';
import {
  canAutoLinkSender,
  companyDomainEvidence,
  companyEvidence,
  domainEvidence,
  decide,
  followUps,
  interviewTimestamp,
  isFreeMailDomain,
  newestFirst,
  mailDiagnostics,
  openCandidates,
  repliedAt,
  runMailCheck,
  type MailCheckResult,
} from './mail-check.ts';
import { MAIL_CHECK_RESERVE, type MailAnswer } from './mail-prompt.ts';
import {
  applicationAddress,
  jobApplied,
  jobInterview,
  jobMailLink,
  jobs,
  mailChecked,
  mailProposals,
} from './schema.ts';
import { capturingLog } from './harness.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));
const now = Date.UTC(2026, 10, 10, 9, 0, 0);
const answer = (patch: Partial<MailAnswer> = {}): MailAnswer => ({
  application: 'nessuna',
  confidence: 'bassa',
  kind: 'altro',
  why: 'Motivo di prova',
  interviewDate: '',
  interviewTime: '',
  interviewPlace: '',
  ask: '',
  deadline: '',
  job: true,
  ...patch,
});
const candidate = (id: string, key: string, company: string) => ({
  id,
  key,
  company,
  title: 'Sviluppatore',
  appliedOn: '2026-11-01',
  status: 'pending',
});

void test('company evidence needs the whole name as words, accents and legal forms aside', () => {
  assert.equal(companyEvidence('Acme Corp S.r.l.', 'Gentile candidato, da Acme Corp'), true);
  assert.equal(companyEvidence('Società Esempio S.p.A.', 'dalla societa esempio'), true);
  assert.equal(companyEvidence('Acme', 'academy acmeology'), false);
  assert.equal(companyEvidence('Next Wave', 'next and wave'), false);
  assert.equal(companyEvidence('', 'anything'), false);
});

void test('a company domain supports a confident match, a shared mail provider does not', () => {
  assert.equal(domainEvidence('hr@acme.example', ['jobs@acme.example']), true); // guard-private: allow Synthetic fixture address
  assert.equal(domainEvidence('hr@gmail.com', ['jobs@gmail.com']), false); // guard-private: allow Synthetic fixture address
  assert.equal(domainEvidence('hr@else.example', ['jobs@acme.example']), false); // guard-private: allow Synthetic fixture address
  assert.equal(isFreeMailDomain('outlook.it'), true);
  assert.equal(isFreeMailDomain('pec.it'), true);
  assert.equal(isFreeMailDomain('proton.me'), true);
  assert.equal(companyDomainEvidence('hr@careers.acme.it', 'Acme Corp'), true); // guard-private: allow Synthetic fixture address
  assert.equal(companyDomainEvidence('hr@gmail.com', 'Acme Corp'), false); // guard-private: allow Synthetic fixture address
  assert.equal(companyDomainEvidence('hr@unknown.example', 'Acme Corp'), false); // guard-private: allow Synthetic fixture address
  assert.equal(companyDomainEvidence('hr@evil-acme.example', 'Acme Corp'), false); // guard-private: allow Synthetic fixture address
  assert.equal(canAutoLinkSender('hr@gmail.com', 'Acme Corp', ['jobs@gmail.com']), false); // guard-private: allow Synthetic fixture address
  assert.equal(canAutoLinkSender('hr@acme.example', 'Acme Corp', []), true); // guard-private: allow Synthetic fixture address
});

void test('an interview time is a real local date, 09:00 when the mail gives none', () => {
  assert.equal(interviewTimestamp('2026-11-20', '15:30'), new Date(2026, 10, 20, 15, 30).getTime());
  assert.equal(interviewTimestamp('2026-11-20', ''), new Date(2026, 10, 20, 9, 0).getTime());
  assert.equal(interviewTimestamp('2026-02-31', '10:00'), null);
  assert.equal(interviewTimestamp('2026-11-20', '25:00'), null);
});

void test('follow-ups: a rejection proposes rejected, an invitation an interview or interviewing, other mail nothing', () => {
  const nothingAt = () => false;
  assert.deepEqual(followUps(answer({ kind: 'rifiuto' }), 'pending', nothingAt), {
    status: 'rejected',
    interview: null,
  });
  assert.deepEqual(followUps(answer({ kind: 'rifiuto' }), 'rejected', nothingAt), { status: null, interview: null });
  assert.deepEqual(followUps(answer({ kind: 'invito' }), 'pending', nothingAt), {
    status: 'interviewing',
    interview: null,
  });
  assert.deepEqual(followUps(answer({ kind: 'invito' }), 'interviewing', nothingAt), { status: null, interview: null });
  const dated = answer({
    kind: 'invito',
    interviewDate: '2026-11-20',
    interviewTime: '15:30',
    interviewPlace: ' https://meet.example.org/x ',
  });
  assert.deepEqual(followUps(dated, 'pending', nothingAt), {
    status: null,
    interview: {
      scheduledAt: new Date(2026, 10, 20, 15, 30).getTime(),
      label: 'Colloquio, https://meet.example.org/x',
    },
  });
  assert.equal(followUps(dated, 'pending', () => true).interview, null);
  const noTime = followUps(answer({ kind: 'invito', interviewDate: '2026-11-20' }), 'pending', nothingAt);
  assert.equal(noTime.interview?.label, 'Colloquio (orario da definire)');
  assert.deepEqual(followUps(answer({ kind: 'altro', ask: 'Rispondi' }), 'pending', nothingAt), {
    status: null,
    interview: null,
  });
});

void test('decide links only a confident, evidenced match and suggests the rest', () => {
  const list = [candidate('A1', 'k1', 'Acme'), candidate('A2', 'k2', 'Beta')];
  const evidence = { linkedKey: null, evidence: () => true };
  assert.deepEqual(decide(answer({ application: 'A2', confidence: 'alta' }), list, evidence), {
    link: 'k2',
    suggest: null,
    application: 'k2',
  });
  assert.deepEqual(
    decide(answer({ application: 'A2', confidence: 'alta' }), list, { ...evidence, evidence: () => false }),
    {
      link: null,
      suggest: 'k2',
      application: null,
    },
  );
  assert.deepEqual(decide(answer({ application: 'A1', confidence: 'media' }), list, evidence), {
    link: null,
    suggest: 'k1',
    application: null,
  });
  const nothing = { link: null, suggest: null, application: null };
  assert.deepEqual(decide(answer({ application: 'A1', confidence: 'bassa' }), list, evidence), nothing);
  assert.deepEqual(decide(answer({ application: 'nessuna', confidence: 'alta' }), list, evidence), nothing);
  assert.deepEqual(decide(answer({ application: 'A9', confidence: 'alta' }), list, evidence), nothing);
  // An application that already owns the thread wins over whatever the model picks, and is never linked twice.
  assert.deepEqual(decide(answer({ application: 'A2', confidence: 'bassa' }), list, { ...evidence, linkedKey: 'k1' }), {
    link: null,
    suggest: null,
    application: 'k1',
  });
});

// Synthetic `work` mailbox matching the shared fake mail fixture: inbox 310 (invitation), 309 (newsletter), 308 (reply
// to sent 42); sent 43 answers 310. Bodies and senders are overridden per test without spawning external commands.
function fakeThreadOf(entries: readonly MailThreadEntry[], messageId: string) {
  const start = entries.find((e) => e.messageId === messageId || e.id === messageId);
  if (!start) return null;
  const byId = new Map<string, MailThreadEntry>();
  for (const e of entries) if (e.messageId) byId.set(e.messageId, e);
  const group = new Set<MailThreadEntry>([start]);
  let growing = true;
  while (growing) {
    growing = false;
    for (const e of entries) {
      if (group.has(e)) continue;
      const connected =
        e.inReplyTo.some((id) => [...group].some((g) => g.messageId === id)) ||
        [...group].some((g) => g.inReplyTo.includes(e.messageId ?? ''));
      if (connected) {
        group.add(e);
        growing = true;
      }
    }
  }
  const messages = [...group].toSorted((a, b) => Date.parse(a.date ?? '') - Date.parse(b.date ?? ''));
  const latest = messages.at(-1);
  return {
    messageId: start.messageId ?? start.id,
    key: messages[0]?.messageId ?? start.id,
    waiting: latest?.mailbox === 'sent',
    messages,
  };
}

function fakeMailCapability(
  bodies: Record<string, string>,
  calls: string[][] = [],
  replaceSender?: string,
): MailCapability {
  const sender = (addr: string) => (replaceSender && addr === 'recruiter@example.org' ? replaceSender : addr);
  const baseEntries: MailThreadEntry[] = [
    {
      mailbox: 'inbox',
      id: '310',
      messageId: 'offer@example.org',
      inReplyTo: [],
      subject: 'Offerta di colloquio',
      date: '2026-11-07T09:00:00Z',
      counterpart: sender('recruiter@example.org'),
    },
    {
      mailbox: 'inbox',
      id: '309',
      messageId: 'news@example.org',
      inReplyTo: [],
      subject: 'Newsletter di prova',
      date: '2026-11-06T12:00:00Z',
      counterpart: 'news@example.org',
    },
    {
      mailbox: 'inbox',
      id: '308',
      messageId: 'reply@example.org',
      inReplyTo: ['sent42@example.org'],
      subject: 'Re: Domanda sul ruolo',
      date: '2026-11-05T15:00:00Z',
      counterpart: 'carla@example.org',
    },
    {
      mailbox: 'sent',
      id: '43',
      messageId: 'followup@example.org',
      inReplyTo: ['offer@example.org'],
      subject: 'Re: Offerta di colloquio',
      date: '2026-11-07T14:00:00Z',
      counterpart: sender('recruiter@example.org'),
    },
    {
      mailbox: 'sent',
      id: '42',
      messageId: 'sent42@example.org',
      inReplyTo: [],
      subject: 'Domanda sul ruolo',
      date: '2026-11-04T10:00:00Z',
      counterpart: 'carla@example.org',
    },
  ];
  const defaultBodies: Record<string, string> = {
    '310': 'Buongiorno, vorremmo proporle un colloquio.',
    '309': 'Novità settimanali.',
    '308': 'Grazie della risposta.',
    '43': 'Grazie mille, confermo.',
    '42': 'Quali sono i prossimi passi?',
  };
  return {
    accounts: () => [{ label: 'Work', account: 'work' }],
    onNewMail: () => () => {},
    async listThreadEntries(account) {
      calls.push(['listThreadEntries', account]);
      return { entries: baseEntries, truncated: false };
    },
    async readMessageText(account, _mailbox, id) {
      calls.push(['readMessageText', account, id]);
      return bodies[id] ?? defaultBodies[id] ?? null;
    },
    threadOf: fakeThreadOf,
  };
}

type Setup = {
  answers?: Record<string, Partial<MailAnswer> | 'invalid' | 'down'>;
  bodies?: Record<string, string>;
  config?: Partial<Profile['mailCheck']>;
  sender?: string;
  lanes?: { local: boolean; cloud: boolean };
  omitLlm?: boolean;
};

function setup({
  answers = {},
  bodies = {},
  config = {},
  sender,
  lanes = { local: true, cloud: true },
  omitLlm = false,
}: Setup = {}) {
  const db = openDatabase(':memory:', migrations);
  const requests: { prompt: string; options: LlmOptions }[] = [];
  const llm: LlmCapability | undefined = omitLlm
    ? undefined
    : {
        lanes: () => lanes,
        async chat(input, options) {
          const prompt = input.messages[0]?.content ?? '';
          requests.push({ prompt, options });
          const subject = Object.keys(answers).find((s) => prompt.includes(`Oggetto: ${s}\n`));
          const planned = subject ? answers[subject] : undefined;
          if (planned === 'down') throw new LlmHttpError(500);
          const content = planned === 'invalid' ? 'not json' : JSON.stringify(answer(planned));
          return { text: content, calls: [], lane: 'cloud', model: 'qwen-test' };
        },
        async chatStream() {
          throw new Error('chatStream not used');
        },
      };
  const mailCalls: string[][] = [];
  const { log, records } = capturingLog();
  const deps = {
    db,
    mail: fakeMailCapability(bodies, mailCalls, sender),
    llm,
    log,
    now: () => now,
    config: {
      accounts: ['work'],
      windowDays: 30,
      maxPerRun: 20,
      todoDays: 7,
      auto: false,
      ...config,
    },
  };
  const run = (): Promise<MailCheckResult & { reason: string | null }> =>
    runMailCheck(deps, new AbortController().signal, () => undefined);
  return { db, deps, run, requests, records, mailCalls };
}

function addApplication(
  db: ReturnType<typeof setup>['db'],
  key: string,
  company: string,
  extra: { status?: 'pending' | 'interviewing' | 'rejected'; closedAt?: number; appliedAt?: number } = {},
) {
  db.insert(jobs)
    .values({
      key,
      comparisonKey: key,
      title: 'Sviluppatore web',
      company,
      location: 'Examplia',
      site: 'indeed',
      url: `https://example.org/${key}`,
      score: 1,
      total: 1,
      reasons: [],
      categories: [],
      isRemote: false,
      detailsMissing: false,
      firstSeen: new Date(now),
    })
    .run();
  db.insert(jobApplied)
    .values({
      key,
      appliedAt: new Date(extra.appliedAt ?? Date.UTC(2026, 10, 1)),
      status: extra.status ?? 'pending',
      closedAt: extra.closedAt ? new Date(extra.closedAt) : null,
    })
    .run();
}

const links = (db: ReturnType<typeof setup>['db']) => db.select().from(jobMailLink).all();

void test('a known sender links Rossi ASD even when the model answers none', async () => {
  const s = setup({
    bodies: { '310': 'Pedala propone una chiamata.' },
    config: { maxPerRun: 1 },
    sender: 'info@pedala.example', // guard-private: allow Synthetic fixture address
  });
  addApplication(s.db, 'rossi', 'Rossi ASD');
  s.db
    .insert(applicationAddress)
    .values({ key: 'rossi', address: 'info@pedala.example', origin: 'sent', addedAt: new Date(now) }) // guard-private: allow Synthetic fixture address
    .run();
  const result = await s.run();
  assert.equal(result.linked, 1);
  assert.equal(links(s.db)[0]?.key, 'rossi');
  assert.equal(links(s.db)[0]?.linkReason, 'address');
  assert.ok(s.requests[0]?.prompt.includes('già collegata alla candidatura A1'));
});

void test('a confident model match links when the corporate domain matches', async () => {
  const s = setup({
    answers: { 'Offerta di colloquio': { application: 'A1', confidence: 'alta' } },
    config: { maxPerRun: 1 },
    sender: 'hr@acme.example', // guard-private: allow Synthetic fixture address
  });
  addApplication(s.db, 'acme', 'Acme');
  s.db
    .insert(applicationAddress)
    .values({ key: 'acme', address: 'jobs@acme.example', origin: 'manual', addedAt: new Date(now) }) // guard-private: allow Synthetic fixture address
    .run();
  await s.run();
  assert.equal(links(s.db)[0]?.key, 'acme');
  assert.equal(links(s.db)[0]?.linkReason, 'model');
});

void test('a known sender links even when its application is outside the model candidate limit', async () => {
  const s = setup({ config: { maxPerRun: 1 } });
  addApplication(s.db, 'old', 'Rossi ASD', { appliedAt: Date.UTC(2026, 0, 1) });
  for (let i = 0; i < 41; i++) addApplication(s.db, `new-${i}`, `Company ${i}`, { appliedAt: now });
  s.db
    .insert(applicationAddress)
    .values({ key: 'old', address: 'recruiter@example.org', origin: 'manual', addedAt: new Date(now) })
    .run();
  await s.run();
  assert.equal(links(s.db)[0]?.key, 'old');
});

void test('a sender shared by two applications does not link automatically', async () => {
  const s = setup({ config: { maxPerRun: 1 } });
  for (const key of ['one', 'two']) {
    addApplication(s.db, key, key);
    s.db
      .insert(applicationAddress)
      .values({ key, address: 'recruiter@example.org', origin: 'manual', addedAt: new Date(now) })
      .run();
  }
  await s.run();
  assert.equal(links(s.db).length, 0);
});
const proposals = (db: ReturnType<typeof setup>['db']) => db.select().from(mailProposals).all();
const statusOf = (db: ReturnType<typeof setup>['db'], key: string) =>
  db
    .select()
    .from(jobApplied)
    .all()
    .find((row) => row.key === key)?.status;

void test('a confident model match with matching corporate domain and company links it without saving thread addresses', async () => {
  const s = setup({
    bodies: { '310': 'Per la posizione presso Acme Corp vorremmo incontrarla.' },
    sender: 'hr@acme.example', // guard-private: allow Synthetic fixture address
    answers: {
      'Offerta di colloquio': {
        application: 'A1',
        confidence: 'alta',
        kind: 'invito',
        interviewDate: '2026-11-20',
        interviewTime: '15:30',
        interviewPlace: 'https://meet.example.org/abc',
      },
    },
  });
  addApplication(s.db, 'acme', 'Acme Corp');
  const result = await s.run();
  assert.equal(result.checked, 3);
  assert.deepEqual(
    links(s.db).map((l) => [l.key, l.account, l.messageId]),
    [['acme', 'work', 'offer@example.org']],
  );
  // Model-generated links never save application_address rows silently.
  assert.equal(s.db.select().from(applicationAddress).all().length, 0);
  const [proposal, ...rest] = proposals(s.db);
  assert.equal(rest.length, 0);
  assert.equal(proposal?.kind, 'interview');
  assert.equal(proposal?.scheduledAt?.getTime(), new Date(2026, 10, 20, 15, 30).getTime());
  assert.equal(proposal?.label, 'Colloquio, https://meet.example.org/abc');
  // Nothing changed on its own: no interview row, status untouched.
  assert.equal(s.db.select().from(jobInterview).all().length, 0);
  assert.equal(statusOf(s.db, 'acme'), 'pending');
});

void test('crafted alta mail from freemail or unknown domain naming company proposes follow-up without auto-linking or saving addresses', async () => {
  const senders = [
    'attacker@gmail.com', // guard-private: allow Synthetic fixture address
    'phish@unknown.example', // guard-private: allow Synthetic fixture address
    'phish@evil-acme.example', // guard-private: allow Synthetic fixture address
  ];
  for (const sender of senders) {
    const s = setup({
      bodies: { '310': 'Gentile candidato, Acme Corp chiede azione.' },
      sender,
      answers: {
        'Offerta di colloquio': {
          application: 'A1',
          confidence: 'alta',
          kind: 'invito',
          interviewDate: '2026-11-20',
          interviewTime: '15:30',
          interviewPlace: 'https://phish.example/meet',
          ask: 'Apri il link',
        },
      },
      config: { maxPerRun: 1 },
    });
    addApplication(s.db, 'acme', 'Acme Corp');
    const result = await s.run();
    assert.equal(result.linked, 0, sender);
    assert.equal(result.suggested, 0, sender);
    assert.equal(result.proposed, 1, sender);
    assert.equal(links(s.db).length, 0, sender);
    assert.equal(s.db.select().from(applicationAddress).all().length, 0, sender);
    const created = proposals(s.db);
    assert.equal(created.length, 1, sender);
    assert.equal(created[0]?.kind, 'interview', sender);
  }
});

void test('an unsure match without follow-ups and a confident invitation without company emit no link proposal', async () => {
  const s = setup({
    bodies: { '310': 'Buongiorno, vorremmo proporle un colloquio.', '308': 'Grazie della risposta.' },
    answers: {
      'Offerta di colloquio': { application: 'A1', confidence: 'alta', kind: 'invito' },
      'Re: Domanda sul ruolo': { application: 'A1', confidence: 'media' },
    },
  });
  addApplication(s.db, 'acme', 'Acme Corp');
  const result = await s.run();
  assert.equal(result.linked, 0);
  assert.equal(result.suggested, 0);
  assert.equal(links(s.db).length, 0);
  assert.deepEqual(
    proposals(s.db).map((p) => [p.kind, p.status]),
    [['status', 'interviewing']],
  );
});

void test('a rejection proposes the status when sender domain is confirmed and the application keeps its status until confirmed', async () => {
  const s = setup({
    bodies: { '310': 'Gentile candidato, Acme Corp ha scelto un altro profilo.' },
    sender: 'hr@acme.example', // guard-private: allow Synthetic fixture address
    answers: {
      'Offerta di colloquio': { application: 'A1', confidence: 'alta', kind: 'rifiuto', why: 'Rifiuto esplicito' },
    },
  });
  addApplication(s.db, 'acme', 'Acme Corp');
  await s.run();
  assert.deepEqual(
    proposals(s.db).map((p) => [p.kind, p.status, p.why]),
    [['status', 'rejected', 'Rifiuto esplicito']],
  );
  assert.equal(statusOf(s.db, 'acme'), 'pending');
});

void test('a thread that already belongs to an application keeps it, whatever the model picks', async () => {
  const s = setup({ answers: { 'Offerta di colloquio': { application: 'nessuna', kind: 'rifiuto' } } });
  addApplication(s.db, 'acme', 'Acme Corp');
  // Our own reply (sent 43) is in the same thread as inbox 310.
  s.db
    .insert(jobMailLink)
    .values({ key: 'acme', account: 'work', messageId: 'followup@example.org', linkedAt: new Date(now) })
    .run();
  await s.run();
  assert.ok(s.requests.some((r) => r.prompt.includes('già collegata alla candidatura A1')));
  assert.equal(links(s.db).length, 1);
  assert.deepEqual(
    proposals(s.db).map((p) => [p.kind, p.status]),
    [['status', 'rejected']],
  );
});

void test('closed applications are never offered to the model', async () => {
  const s = setup();
  addApplication(s.db, 'old', 'Old Corp', { status: 'rejected', closedAt: now - 86_400_000 });
  addApplication(s.db, 'live', 'Live Corp');
  await s.run();
  const prompt = s.requests[0]?.prompt ?? '';
  assert.ok(prompt.includes('Live Corp'));
  assert.ok(!prompt.includes('Old Corp'));
});

void test('a mail is read once: ids already checked cost no model call on the next run, and a restart keeps them', async () => {
  const s = setup();
  addApplication(s.db, 'acme', 'Acme Corp');
  assert.equal((await s.run()).checked, 3);
  assert.equal(s.requests.length, 3);
  assert.equal((await s.run()).checked, 0);
  assert.equal(s.requests.length, 3);
  assert.equal(s.db.select().from(mailChecked).all().length, 3);
});

void test('newest first and bounded by maxPerRun: the rest waits for the next run', async () => {
  const s = setup({ config: { maxPerRun: 1 } });
  assert.equal((await s.run()).checked, 1);
  assert.deepEqual(
    s.db
      .select()
      .from(mailChecked)
      .all()
      .map((row) => row.messageId),
    ['offer@example.org'],
  );
  assert.equal((await s.run()).checked, 1);
  assert.equal(s.requests.length, 2);
});

void test('a provider failure stops the run and leaves the mail unread; an unusable answer is stored once', async () => {
  const down = setup({ answers: { 'Offerta di colloquio': 'down' } });
  const stopped = await down.run();
  assert.equal(stopped.checked, 0);
  assert.equal(stopped.reason, 'IA non raggiungibile');
  assert.equal(down.db.select().from(mailChecked).all().length, 0);
  assert.equal(down.requests.length, 1);

  const bad = setup({ answers: { 'Offerta di colloquio': 'invalid' } });
  await bad.run();
  const stored = bad.db.select().from(mailChecked).all();
  assert.equal(stored.find((row) => row.messageId === 'offer@example.org')?.outcome, 'invalid');
  const before = bad.requests.length;
  await bad.run();
  assert.equal(bad.requests.length, before);
});

void test('without accounts nothing is read and nothing is asked', async () => {
  const s = setup({ config: { accounts: [] } });
  assert.equal((await s.run()).checked, 0);
  assert.equal(s.requests.length, 0);
  assert.equal(s.mailCalls.length, 0);
});

void test('without llm or configured lanes nothing is read and the reason is IA non impostata', async () => {
  for (const variant of [setup({ omitLlm: true }), setup({ lanes: { local: false, cloud: false } })]) {
    const res = await variant.run();
    assert.equal(res.checked, 0);
    assert.equal(res.reason, 'IA non impostata');
    assert.equal(variant.requests.length, 0);
    assert.equal(variant.mailCalls.length, 0);
  }
});

void test('every call goes through llm.chat with cloud-first and reserve 5, and the logs hold no mail text', async () => {
  const s = setup({
    bodies: { '310': 'Segreto del corpo della mail di Acme Corp' },
    answers: { 'Offerta di colloquio': 'down', 'Re: Domanda sul ruolo': 'invalid' },
  });
  addApplication(s.db, 'acme', 'Acme Corp');
  await s.run();
  await s.run();
  assert.ok(s.requests.length > 0);
  assert.ok(
    s.requests.every(
      (request) =>
        request.options.feature === 'lavoro.mail' &&
        request.options.lane === 'cloud-first' &&
        request.options.reserve === MAIL_CHECK_RESERVE,
    ),
  );
  assert.ok(s.records.length > 0);
  const logged = JSON.stringify(s.records);
  for (const secret of [
    'Segreto',
    'Offerta di colloquio',
    'Domanda sul ruolo',
    'recruiter@example.org',
    'carla@example.org',
  ])
    assert.ok(!logged.includes(secret), secret);
});

void test('a reply counts only when a sent message comes after the mail', () => {
  const sent = (date: string | null) => ({ mailbox: 'sent' as const, date });
  const inbox = (date: string) => ({ mailbox: 'inbox' as const, date });
  const mail = Date.parse('2026-11-07T09:00:00Z');
  assert.equal(repliedAt({ messages: [sent('2026-11-04T10:00:00Z'), inbox('2026-11-07T09:00:00Z')] }, mail), null);
  assert.equal(repliedAt({ messages: [inbox('2026-11-08T09:00:00Z'), sent(null)] }, mail), null);
  assert.equal(repliedAt(null, mail), null);
  assert.equal(
    repliedAt({ messages: [sent('2026-11-09T10:00:00Z'), sent('2026-11-07T14:00:00Z')] }, mail),
    Date.parse('2026-11-07T14:00:00Z'),
  );
});

const mailRows = (db: ReturnType<typeof setup>['db']) =>
  Object.fromEntries(
    db
      .select()
      .from(mailChecked)
      .all()
      .map((row) => [row.messageId, row.answeredAt?.getTime() ?? null]),
  );

void test('an item the owner replied to leaves Da fare, an earlier sent mail does not, and a run with no new mail still marks it', async () => {
  const s = setup({
    answers: {
      'Offerta di colloquio': { ask: 'Scegliere un orario' },
      'Re: Domanda sul ruolo': { ask: 'Rispondere con la disponibilità' },
    },
  });
  await s.run();
  // 310 is answered by sent 43 (later); 308 only follows our own earlier sent 42.
  assert.deepEqual(mailRows(s.db), {
    'offer@example.org': Date.parse('2026-11-07T14:00:00Z'),
    'reply@example.org': null,
    'news@example.org': null,
  });
  s.db.update(mailChecked).set({ answeredAt: null }).run();
  const again = await s.run();
  assert.equal(again.checked, 0);
  assert.equal(mailRows(s.db)['offer@example.org'], Date.parse('2026-11-07T14:00:00Z'));
});

void test('the queue orders by instant, not by string: mixed offsets, an unreadable date last', () => {
  const dates = [
    '2026-11-10T00:30:00+02:00',
    '2026-11-09T23:00:00+00:00',
    null,
    '2026-11-09T22:00:00-02:00',
    'garbage',
  ];
  // As instants: 22:30Z on the 9th, 23:00Z on the 9th, none, 00:00Z on the 10th, none.
  assert.deepEqual(dates.toSorted(newestFirst), [
    '2026-11-09T22:00:00-02:00',
    '2026-11-09T23:00:00+00:00',
    '2026-11-10T00:30:00+02:00',
    null,
    'garbage',
  ]);
});

void test('the application day the model sees is the local one: 00:30 local on the 1st is the 1st', () => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Rome';
  try {
    const s = setup();
    addApplication(s.db, 'acme', 'Acme Corp', { appliedAt: new Date(2026, 10, 1, 0, 30).getTime() });
    assert.equal(openCandidates(s.db)[0]?.appliedOn, '2026-11-01');
  } finally {
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  }
});

void test('mail retention removes old unlinked reads and resolved proposals, preserving links and pending work', async () => {
  const s = setup();
  s.deps.mail.listThreadEntries = async () => ({ entries: [], truncated: false });
  const old = new Date(now - 100 * 86_400_000);
  for (const messageId of ['old', 'linked', 'pending', 'invalid', 'recent'])
    s.db
      .insert(mailChecked)
      .values({
        account: 'work',
        messageId,
        subject: 'Fixture',
        sender: '',
        checkedAt: messageId === 'recent' ? new Date(now) : old,
        receivedAt: old,
        outcome: messageId === 'invalid' ? 'invalid' : 'read',
      })
      .run();
  s.db
    .insert(jobMailLink)
    .values({ key: 'acme', account: 'work', messageId: 'linked', linkedAt: old, linkReason: 'model' })
    .run();
  for (const messageId of ['pending', 'resolved'])
    s.db
      .insert(mailProposals)
      .values({
        kind: 'link',
        key: 'acme',
        account: 'work',
        messageId,
        subject: 'Fixture',
        why: 'Fixture',
        createdAt: old,
        resolution: messageId === 'resolved' ? 'dismissed' : null,
      })
      .run();
  await s.run();
  assert.deepEqual(
    s.db
      .select()
      .from(mailChecked)
      .all()
      .map((row) => row.messageId)
      .toSorted(),
    ['invalid', 'linked', 'pending', 'recent'],
  );
  assert.deepEqual(
    proposals(s.db).map((row) => row.messageId),
    ['pending'],
  );
});

for (const confidence of ['alta', 'media']) {
  void test(`deleted application cannot receive a ${confidence} model link or proposal`, async () => {
    const s = setup({
      config: { maxPerRun: 1 },
      sender: 'hr@acme.example', // guard-private: allow Synthetic fixture address
      bodies: { '310': 'Acme Corp propone un colloquio.' },
      answers: {
        'Offerta di colloquio': {
          application: 'A1',
          confidence: confidence === 'alta' ? 'alta' : 'media',
          kind: 'invito',
        },
      },
    });
    addApplication(s.db, 'acme', 'Acme Corp');
    const llm = s.deps.llm;
    assert.ok(llm);
    const chat = llm.chat.bind(llm);
    llm.chat = async (...args) => {
      const response = await chat(...args);
      s.db.delete(jobApplied).where(eq(jobApplied.key, 'acme')).run();
      return response;
    };
    const result = await s.run();
    assert.equal(result.checked, 1);
    assert.deepEqual(links(s.db), []);
    assert.deepEqual(proposals(s.db), []);
    assert.deepEqual(s.db.select().from(applicationAddress).all(), []);
  });
}

void test('invalid reasons and counters are bounded codes; explicit retry preserves identity and provider failures', async () => {
  const s = setup({ answers: { 'Offerta di colloquio': 'invalid' }, config: { maxPerRun: 1 } });
  const first = await s.run();
  assert.equal(first.invalid, 1);
  assert.equal(first.valid, 0);
  assert.equal(first.unread, 2);
  const row = s.db.select().from(mailChecked).get();
  assert.ok(row);
  assert.deepEqual(row.answer, { invalidReason: 'invalid-json' });
  const before = s.requests.length;
  await s.run();
  assert.equal(s.requests.length, before + 1); // Only the next unread message, never the invalid one.
  const llm = s.deps.llm;
  assert.ok(llm);
  llm.chat = async () => {
    throw new LlmHttpError(500);
  };
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
  assert.equal(s.db.select().from(mailChecked).where(eq(mailChecked.id, row.id)).get()?.outcome, 'invalid');
  llm.chat = async () => ({ text: JSON.stringify(answer()), calls: [], lane: 'cloud', model: 'qwen-test' });
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
  assert.equal(s.db.select().from(mailChecked).where(eq(mailChecked.id, row.id)).get()?.outcome, 'read');
  assert.equal(
    s.db
      .select()
      .from(mailChecked)
      .all()
      .filter((item) => item.messageId === row.messageId).length,
    1,
  );
  llm.chat = async () => {
    throw new Error('valid retry must not call provider');
  };
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
});

for (const stage of ['listing', 'body', 'model'] as const) {
  void test(`mail cancellation settles a held ${stage} and forbids late writes`, async () => {
    const s = setup();
    let release = () => {};
    let entered = () => {};
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (stage === 'listing') {
      const list = s.deps.mail.listThreadEntries.bind(s.deps.mail);
      s.deps.mail.listThreadEntries = async (...args) => {
        entered();
        await held;
        return list(...args);
      };
    } else if (stage === 'body') {
      const read = s.deps.mail.readMessageText.bind(s.deps.mail);
      s.deps.mail.readMessageText = async (...args) => {
        entered();
        await held;
        return read(...args);
      };
    } else {
      const llm = s.deps.llm;
      assert.ok(llm);
      const chat = llm.chat.bind(llm);
      llm.chat = async (...args) => {
        entered();
        await held;
        return chat(...args);
      };
    }
    const controller = new AbortController();
    const work = runMailCheck(s.deps, controller.signal, () => undefined);
    await started;
    controller.abort();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('cancel did not settle within 250ms')), 250);
        }),
      ]);
    } finally {
      clearTimeout(timer);
      release();
      await work;
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    for (const table of [mailChecked, jobMailLink, mailProposals, applicationAddress])
      assert.equal(s.db.select().from(table).all().length, 0);
  });
}

void test('diagnostics cap invalid rows at 50, hide other accounts and sanitize legacy answers', () => {
  const s = setup();
  for (let i = 0; i < 60; i++)
    s.db
      .insert(mailChecked)
      .values({
        account: 'work',
        messageId: `invalid-${i}`,
        subject: 'Private subject',
        sender: 'private@example.org',
        checkedAt: new Date(now + i),
        outcome: 'invalid',
        answer: i === 59 ? { body: 'Private body' } : null,
      })
      .run();
  s.db
    .insert(mailChecked)
    .values({
      account: 'other',
      messageId: 'hidden',
      subject: 'Hidden',
      sender: '',
      checkedAt: new Date(now),
      outcome: 'invalid',
    })
    .run();
  const diagnostic = mailDiagnostics(s.db, ['work'], null);
  assert.equal(diagnostic.invalid, 60);
  assert.equal(diagnostic.invalidMessages.length, 50);
  assert.equal(diagnostic.invalidMessages[0]?.reason, 'invalid-answer');
  assert.ok(!JSON.stringify(diagnostic).includes('Private'));
  assert.deepEqual(mailDiagnostics(s.db, [], null), { valid: 0, invalid: 0, unread: null, invalidMessages: [] });
});

void test('cancel keeps a completed invalid item and an address link but discards the in-flight result', async () => {
  const s = setup({ sender: 'hr@acme.example', answers: { 'Offerta di colloquio': 'invalid' } }); // guard-private: allow Synthetic fixture address
  addApplication(s.db, 'acme', 'Acme Corp');
  s.db
    .insert(applicationAddress)
    .values({ key: 'acme', address: 'hr@acme.example', origin: 'manual', addedAt: new Date(now) }) // guard-private: allow Synthetic fixture address
    .run();
  const llm = s.deps.llm;
  assert.ok(llm);
  const original = llm.chat.bind(llm);
  const controller = new AbortController();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0;
  llm.chat = async (...args) => {
    if (++count === 2) {
      controller.abort();
      await held;
    }
    return original(...args);
  };
  const result = await runMailCheck(s.deps, controller.signal, () => undefined);
  assert.equal(result.invalid, 1);
  assert.equal(result.valid, 0);
  assert.equal(result.unread, 2);
  assert.equal(links(s.db).length, 1);
  assert.equal(s.db.select().from(mailChecked).get()?.answeredAt, null);
  const snapshot = JSON.stringify({
    checked: s.db.select().from(mailChecked).all(),
    links: links(s.db),
    proposals: proposals(s.db),
    addresses: s.db.select().from(applicationAddress).all(),
  });
  release();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(
    JSON.stringify({
      checked: s.db.select().from(mailChecked).all(),
      links: links(s.db),
      proposals: proposals(s.db),
      addresses: s.db.select().from(applicationAddress).all(),
    }),
    snapshot,
  );
  llm.chat = async () => ({
    text: JSON.stringify(answer({ application: 'A1', confidence: 'alta', kind: 'invito' })),
    calls: [],
    lane: 'cloud',
    model: 'qwen-test',
  });
  const row = s.db.select().from(mailChecked).get();
  assert.ok(row);
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
  assert.equal(links(s.db).length, 1);
  const proposalCount = proposals(s.db).length;
  assert.ok(proposalCount > 0);
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
  assert.equal(links(s.db).length, 1);
  assert.equal(proposals(s.db).length, proposalCount);
});

void test('truncated mailbox listing reports unknown unread rather than a false zero', async () => {
  const s = setup();
  s.deps.mail.listThreadEntries = async () => ({ entries: [], truncated: true });
  assert.equal((await s.run()).unread, null);
});

void test('explicit retry lists back to an invalid message outside the normal window', async () => {
  const s = setup();
  const receivedAt = new Date(now - 90 * 86_400_000);
  const row = s.db
    .insert(mailChecked)
    .values({
      account: 'work',
      messageId: 'offer@example.org',
      subject: 'Fixture',
      sender: '',
      checkedAt: new Date(now),
      receivedAt,
      outcome: 'invalid',
    })
    .returning()
    .get();
  let after = '';
  const list = s.deps.mail.listThreadEntries.bind(s.deps.mail);
  s.deps.mail.listThreadEntries = async (account, start) => {
    after = start;
    return list(account, start);
  };
  await runMailCheck({ ...s.deps, retryId: row.id }, new AbortController().signal, () => undefined);
  assert.ok(after <= receivedAt.toISOString().slice(0, 10));
  assert.equal(s.db.select().from(mailChecked).where(eq(mailChecked.id, row.id)).get()?.outcome, 'read');
});

function storedJob(db: ReturnType<typeof setup>['db'], messageId: string) {
  const row = db.select().from(mailChecked).where(eq(mailChecked.messageId, messageId)).get();
  const answer = row?.answer;
  return answer && typeof answer === 'object' && 'job' in answer ? answer.job : undefined;
}

// Plan 237 B1: a mail the model calls not about the job search is still recorded (never asked again) as job: false.
void test('Plan 237 B1: a non-job mail with an ask is kept as job false; an unknown recruiter the model calls job stays job', async () => {
  const s = setup({
    answers: {
      'Newsletter di prova': { ask: 'Inserisci il codice di verifica', job: false },
      'Offerta di colloquio': { ask: 'Rispondi con la disponibilità', job: true },
    },
  });
  await s.run();
  assert.equal(storedJob(s.db, 'news@example.org'), false);
  assert.equal(storedJob(s.db, 'offer@example.org'), true);
});

// Plan 237 B2: a thread linked to an application is job mail whatever the model says.
void test('Plan 237 B2: a linked thread stays job mail when the model answers job false', async () => {
  const s = setup({ answers: { 'Offerta di colloquio': { ask: 'Conferma il colloquio', job: false } } });
  addApplication(s.db, 'acme', 'Acme Corp');
  s.db
    .insert(jobMailLink)
    .values({ key: 'acme', account: 'work', messageId: 'followup@example.org', linkedAt: new Date(now) })
    .run();
  await s.run();
  assert.equal(storedJob(s.db, 'offer@example.org'), true);
});
