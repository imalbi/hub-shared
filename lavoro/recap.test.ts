import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { InboxItem, ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { eq } from '../../apps/server/src/core/module-db.ts';
import { MAX_CONTEXT_SUMMARY_CHARS } from '../../apps/server/src/core/assistant-context.ts';
import { createInbox, scopeInboxWriter } from '../../apps/server/src/core/inbox.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { buildAskMailInboxInput, buildProposalInboxInput } from './inbox-proposals.ts';
import { extractMailLink, siteLabelFromMail } from './mail-check.ts';
import { briefHourOf, runRecap } from './recap.ts';
import * as schema from './schema.ts';
import { buildLavoroSpecialistContext, lavoroSpecialist } from './specialist.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

function fakeInboxWriter() {
  const written: Array<ModuleInboxWriteInput & { id: number }> = [];
  return {
    written,
    inbox: {
      write(input: ModuleInboxWriteInput): InboxItem | null {
        if (input.dedupeKey && written.some((item) => item.dedupeKey === input.dedupeKey)) return null;
        const entry = { ...input, id: written.length + 1 };
        written.push(entry);
        return {
          id: entry.id,
          writer: 'lavoro',
          createdAt: (input.createdAt ?? new Date()).toISOString(),
          readAt: input.readAt ? input.readAt.toISOString() : null,
          title: input.title,
          summary: input.summary,
          link: input.link ?? null,
          source: input.source ?? null,
          replies: input.replies ?? null,
          outcome: input.outcome ?? null,
          undo: input.undo ?? null,
        };
      },
      resolveByDedupeKey: () => null,
      reopenByDedupeKey: () => null,
    },
  };
}

void test('extractMailLink and siteLabelFromMail prefer message links and recognize LinkedIn/Indeed/InfoJobs', () => {
  const body =
    'Per annullare: https://www.linkedin.com/unsubscribe?x=1\nMessaggio diretto: https://www.linkedin.com/messaging/thread/999/';
  const url = extractMailLink(body);
  assert.equal(url, 'https://www.linkedin.com/messaging/thread/999/');
  assert.equal(siteLabelFromMail(url), 'LinkedIn');
  assert.equal(siteLabelFromMail('https://it.indeed.com/viewjob?jk=1'), 'Indeed');
  assert.equal(siteLabelFromMail(null), 'link');
  assert.equal(
    extractMailLink('Nessun link qui', 'https://calendly.example.test/slot'),
    'https://calendly.example.test/slot',
  );
});

void test('a hostile link never takes the name or the place of a job site', () => {
  for (const url of [
    'https://linkedin.evil.example/login',
    'https://linkedin.com.evil.example/jobs/1',
    'https://notlinkedin.com/jobs/1',
    'https://evil.example/linkedin.com/jobs/1',
  ])
    assert.equal(siteLabelFromMail(url), 'link', url);
  const real = 'https://www.linkedin.com/jobs/view/1';
  assert.equal(extractMailLink(`https://evil.example/linkedin.com/jobs/1 ${real}`), real);
  assert.equal(extractMailLink(`https://meet.evil.example/x ${real}`), real);
});

void test('buildProposalInboxInput and buildAskMailInboxInput produce bounded Italian templates and replies', () => {
  const proposal = buildProposalInboxInput({
    id: 7,
    kind: 'status',
    key: 'avl-tech',
    subject: 'Esito candidatura',
    why: 'Non prosegue',
    status: 'rejected',
    scheduledAt: null,
    label: null,
    createdAt: new Date(2026, 11, 15, 2, 14),
    company: 'AVL Italia',
    title: 'Tecnico/a Manutenzione',
    sender: 'hr@avl.example', // guard-private: allow Synthetic fixture address
    receivedAt: new Date(2026, 11, 15, 2, 14),
  });
  assert.ok(proposal);
  assert.equal(proposal.summary, 'AVL Italia, Tecnico/a Manutenzione: non vanno avanti.');
  assert.equal(proposal.source, 'Mail da hr@avl.example · 2:14'); // guard-private: allow Synthetic fixture address
  assert.deepEqual(
    proposal.replies?.map((r) => [r.label, r.primary ?? false, r.action]),
    [
      ['Segna scartata', true, 'lavoro.mailCheck.accept'],
      ["Lascia com'è", false, 'lavoro.mailCheck.dismiss'],
    ],
  );

  const ask = buildAskMailInboxInput({
    id: 9,
    subject: 'Nuovo messaggio',
    sender: 'messages-noreply@linkedin.com',
    receivedAt: new Date(2026, 11, 15, 23, 40),
    checkedAt: new Date(2026, 11, 15, 23, 45),
    linkUrl: 'https://www.linkedin.com/messaging/thread/999/',
    answer: {
      application: 'nessuna',
      confidence: 'bassa',
      kind: 'altro',
      why: '',
      interviewDate: '',
      interviewTime: '',
      interviewPlace: '',
      ask: 'Giulia Bianchi ti ha risposto su LinkedIn.',
      deadline: '',
      job: true,
    },
  });
  assert.ok(ask.summary.includes('LinkedIn'));
  assert.deepEqual(
    ask.replies?.map((r) => r.label),
    ['Apri LinkedIn', 'Già risposto', 'Non mi interessa'],
  );
});

void test('Plan 215 B1/B2: runRecap writes once for AVL + LinkedIn morning batch and skips quiet hours or empty deltas', () => {
  const db = openDatabase(':memory:', migrations);
  try {
    const morning = new Date(2026, 11, 15, 9, 0).getTime();
    const overnight = new Date(2026, 11, 15, 2, 14);
    const briefHours = { sunday: 10, monday: 9, tuesday: 9, wednesday: 9, thursday: 9, friday: 9, saturday: 10 };
    assert.equal(briefHourOf(new Date(morning), briefHours), 9);

    db.insert(schema.jobs)
      .values({
        key: 'avl-tech',
        comparisonKey: 'avl',
        title: 'Tecnico/a Manutenzione',
        company: 'AVL Italia',
        location: 'Torino',
        site: 'indeed',
        url: 'https://jobs.example.test/avl',
        score: 8,
        total: 8,
        reasons: [],
        categories: [],
        isRemote: false,
        detailsMissing: false,
        firstSeen: overnight,
      })
      .run();
    db.insert(schema.mailChecked)
      .values([
        {
          account: 'work',
          messageId: 'avl-1',
          subject: 'Candidatura Tecnico',
          sender: 'hr@avl.example', // guard-private: allow Synthetic fixture address
          receivedAt: overnight,
          checkedAt: overnight,
          outcome: 'read',
          answer: {
            application: 'A1',
            confidence: 'alta',
            kind: 'rifiuto',
            why: 'Non prosegue',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: '',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'li-1',
          subject: 'Messaggio su LinkedIn',
          sender: 'invitations@linkedin.com',
          receivedAt: overnight,
          checkedAt: overnight,
          outcome: 'read',
          linkUrl: 'https://www.linkedin.com/messaging/thread/42/',
          answer: {
            application: 'nessuna',
            confidence: 'bassa',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Rispondi al recruiter.',
            deadline: '',
          },
        },
      ])
      .run();
    db.insert(schema.mailProposals)
      .values({
        kind: 'status',
        key: 'avl-tech',
        account: 'work',
        messageId: 'avl-1',
        subject: 'Candidatura Tecnico',
        why: 'Non prosegue',
        status: 'rejected',
        createdAt: overnight,
      })
      .run();

    // Quiet hour (08:59 before Brief hour 09, or 22:00) -> skipped even when items exist.
    const { inbox: quietInbox } = fakeInboxWriter();
    assert.deepEqual(
      runRecap({ db, inbox: quietInbox, briefHours, now: new Date(2026, 11, 15, 8, 59).getTime(), todoDays: 7 }),
      { skipped: 'quiet', written: 0 },
    );
    assert.deepEqual(
      runRecap({ db, inbox: quietInbox, briefHours, now: new Date(2026, 11, 15, 22, 0).getTime(), todoDays: 7 }),
      { skipped: 'quiet', written: 0 },
    );

    // Morning Brief hour -> 1 intro + AVL question + LinkedIn reply card.
    const { inbox, written } = fakeInboxWriter();
    const res = runRecap({ db, inbox, briefHours, now: morning, todoDays: 7 });
    assert.deepEqual(res, { skipped: null, written: 3 });
    assert.equal(written.length, 3);
    const intro = written.find((item) => item.dedupeKey?.startsWith('recap:'));
    const proposal = written.find((item) => item.dedupeKey === 'proposal:1');
    const ask = written.find((item) => item.dedupeKey === 'mail-ask:2');
    assert.ok(intro && proposal && ask);
    assert.equal(intro.summary, 'Buongiorno. Dalla posta, 2 novità: AVL Italia, invitations@linkedin.com.');
    assert.ok((intro.createdAt?.getTime() ?? 0) < (proposal.createdAt?.getTime() ?? 0));
    assert.ok((proposal.createdAt?.getTime() ?? 0) < (ask.createdAt?.getTime() ?? 0));

    // Subsequent run at 10:00 with nothing new -> skipped empty, same if no new items on next morning (B2).
    assert.deepEqual(runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 10, 0).getTime(), todoDays: 7 }), {
      skipped: 'empty',
      written: 0,
    });

    // Specialist context summarizes data within the 2400-char cap.
    const context = buildLavoroSpecialistContext(db, morning);
    assert.ok(context.length <= MAX_CONTEXT_SUMMARY_CHARS);
    assert.ok(context.includes('AVL Italia'));
    assert.ok(lavoroSpecialist.description.length > 0);
    assert.ok(lavoroSpecialist.prompt.includes('lavoro.*'));
  } finally {
    db.$client.close();
  }
});

void test('rechecked mail whose card already exists writes no second intro an hour later', () => {
  const db = openDatabase(':memory:', migrations);
  try {
    const briefHours = { sunday: 9, monday: 9, tuesday: 9, wednesday: 9, thursday: 9, friday: 9, saturday: 9 };
    const { inbox, written } = fakeInboxWriter();
    const t0 = new Date(2026, 11, 15, 19, 0);
    db.insert(schema.mailChecked)
      .values({
        account: 'work',
        messageId: 'msg-recheck',
        subject: 'Offerta colloquio',
        sender: 'hr@azienda.example', // guard-private: allow Synthetic fixture address
        receivedAt: t0,
        checkedAt: t0,
        outcome: 'read',
        answer: {
          application: 'nessuna',
          confidence: 'alta',
          kind: 'altro',
          why: '',
          interviewDate: '',
          interviewTime: '',
          interviewPlace: '',
          ask: 'Rispondi con la tua disponibilità.',
          deadline: '',
        },
      })
      .run();

    const first = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 19, 4).getTime(), todoDays: 7 });
    assert.equal(first.skipped, null);
    assert.equal(first.written, 2);
    const countAfterFirst = written.length;

    // Simulate the same mail being checked again at 19:30 with a newer checkedAt.
    db.update(schema.mailChecked)
      .set({ checkedAt: new Date(2026, 11, 15, 19, 30) })
      .where(eq(schema.mailChecked.messageId, 'msg-recheck'))
      .run();

    const second = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 20, 4).getTime(), todoDays: 7 });
    assert.deepEqual(second, { skipped: 'empty', written: 0 });
    assert.equal(written.length, countAfterFirst);
  } finally {
    db.$client.close();
  }
});

void test('recap intro names one card, several cards, morning variant, partial dedupe, and respects 600-char cap', () => {
  const briefHours = { sunday: 9, monday: 9, tuesday: 9, wednesday: 9, thursday: 9, friday: 9, saturday: 9 };
  const insertAsk = (db: ReturnType<typeof openDatabase>, id: number, sender: string, subject: string, at: Date) => {
    db.insert(schema.mailChecked)
      .values({
        account: 'work',
        messageId: `msg-${id}`,
        subject,
        sender,
        receivedAt: at,
        checkedAt: at,
        outcome: 'read',
        answer: {
          application: 'nessuna',
          confidence: 'alta',
          kind: 'altro',
          why: '',
          interviewDate: '',
          interviewTime: '',
          interviewPlace: '',
          ask: 'Rispondi.',
          deadline: '',
        },
      })
      .run();
  };

  // Afternoon single card.
  {
    const db = openDatabase(':memory:', migrations);
    try {
      const { inbox, written } = fakeInboxWriter();
      const at = new Date(2026, 11, 15, 14, 0);
      insertAsk(db, 1, 'hr@rossi.example', 'Colloquio tecnico', at); // guard-private: allow Synthetic fixture address
      const res = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 14, 5).getTime(), todoDays: 7 });
      assert.deepEqual(res, { skipped: null, written: 2 });
      const intro = written.find((item) => item.dedupeKey?.startsWith('recap:'));
      assert.equal(intro?.summary, 'Dalla posta: hr@rossi.example, Colloquio tecnico.'); // guard-private: allow Synthetic fixture address
    } finally {
      db.$client.close();
    }
  }

  // Morning single card.
  {
    const db = openDatabase(':memory:', migrations);
    try {
      const { inbox, written } = fakeInboxWriter();
      const at = new Date(2026, 11, 15, 2, 0);
      insertAsk(db, 1, 'hr@rossi.example', 'Colloquio tecnico', at); // guard-private: allow Synthetic fixture address
      const res = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 9, 0).getTime(), todoDays: 7 });
      assert.deepEqual(res, { skipped: null, written: 2 });
      const intro = written.find((item) => item.dedupeKey?.startsWith('recap:'));
      assert.equal(intro?.summary, 'Buongiorno. Dalla posta: hr@rossi.example, Colloquio tecnico.'); // guard-private: allow Synthetic fixture address
    } finally {
      db.$client.close();
    }
  }

  // Several cards (4 in afternoon, 3 in morning, plus partial dedupe where 1 card already exists).
  {
    const db = openDatabase(':memory:', migrations);
    try {
      const { inbox, written } = fakeInboxWriter();
      const t1 = new Date(2026, 11, 15, 8, 0);
      insertAsk(db, 1, 'Azienda Uno', 'Oggetto 1', t1);
      insertAsk(db, 2, 'Azienda Due', 'Oggetto 2', t1);
      insertAsk(db, 3, 'Azienda Tre', 'Oggetto 3', t1);
      const morningRes = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 9, 0).getTime(), todoDays: 7 });
      assert.equal(morningRes.written, 4);
      const morningIntro = written.find((item) => item.dedupeKey?.startsWith('recap:'));
      assert.equal(morningIntro?.summary, "Buongiorno. Dalla posta, 3 novità: Azienda Uno, Azienda Due e un'altra.");

      // Re-check msg-3 and add 4 new ones in afternoon: 5 candidate rows, only 4 newly inserted.
      const t2 = new Date(2026, 11, 15, 14, 0);
      db.update(schema.mailChecked).set({ checkedAt: t2 }).where(eq(schema.mailChecked.messageId, 'msg-3')).run();
      insertAsk(db, 4, 'Azienda Quattro', 'Oggetto 4', t2);
      insertAsk(db, 5, 'Azienda Cinque', 'Oggetto 5', t2);
      insertAsk(db, 6, 'Azienda Sei', 'Oggetto 6', t2);
      insertAsk(db, 7, 'Azienda Sette', 'Oggetto 7', t2);
      const afternoonNow = new Date(2026, 11, 15, 15, 0).getTime();
      const afternoonRes = runRecap({ db, inbox, briefHours, now: afternoonNow, todoDays: 7 });
      assert.equal(afternoonRes.written, 5);
      const afternoonIntro = written.find((item) => item.dedupeKey === `recap:${afternoonNow}`);
      assert.equal(afternoonIntro?.summary, 'Dalla posta, 4 novità: Azienda Quattro, Azienda Cinque e altre 2.');
    } finally {
      db.$client.close();
    }
  }

  // Long sender + subject caps at 600 chars.
  {
    const db = openDatabase(':memory:', migrations);
    try {
      const { inbox, written } = fakeInboxWriter();
      const at = new Date(2026, 11, 15, 14, 0);
      insertAsk(db, 1, 'Azienda '.repeat(40).trim(), 'Oggetto '.repeat(60).trim(), at);
      runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 15, 0).getTime(), todoDays: 7 });
      const intro = written.find((item) => item.dedupeKey?.startsWith('recap:'));
      assert.ok(intro);
      assert.ok(intro.summary.length <= 600);
      assert.ok(intro.summary.endsWith('…'));
    } finally {
      db.$client.close();
    }
  }
});

void test('Plan 237 A1: mail with proposal and ask writes one proposal card containing the ask as one line', () => {
  const db = openDatabase(':memory:', migrations);
  try {
    const briefHours = { sunday: 9, monday: 9, tuesday: 9, wednesday: 9, thursday: 9, friday: 9, saturday: 9 };
    const at = new Date(2026, 11, 15, 10, 0);

    db.insert(schema.jobs)
      .values([
        {
          key: 'acme-dev',
          comparisonKey: 'acme',
          title: 'Sviluppatore Backend',
          company: 'Acme Srl',
          location: 'Torino',
          site: 'indeed',
          url: 'https://jobs.example.test/acme',
          score: 8,
          total: 8,
          reasons: [],
          categories: [],
          isRemote: false,
          detailsMissing: false,
          firstSeen: at,
        },
        {
          key: 'beta-dev',
          comparisonKey: 'beta',
          title: 'Frontend Dev',
          company: 'Beta SpA',
          location: 'Milano',
          site: 'indeed',
          url: 'https://jobs.example.test/beta',
          score: 7,
          total: 7,
          reasons: [],
          categories: [],
          isRemote: false,
          detailsMissing: false,
          firstSeen: at,
        },
      ])
      .run();

    db.insert(schema.mailChecked)
      .values([
        {
          account: 'work',
          messageId: 'both-1',
          subject: 'Esito e documenti',
          sender: 'hr@acme.example', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'A1',
            confidence: 'alta',
            kind: 'rifiuto',
            why: 'Non prosegue',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Conferma se vuoi restare\nnel database.',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'link-only-1',
          subject: 'Risposta candidatura Beta',
          sender: 'hr@beta.example', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'A2',
            confidence: 'alta',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Invia il portfolio aggiornato.',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'ask-only-1',
          subject: 'Richiesta disponibilità',
          sender: 'recruiter@gamma.example', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'nessuna',
            confidence: 'bassa',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Quando sei libero per una call?',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'answered-1',
          subject: 'Aggiornamento Beta',
          sender: 'hr@beta.example', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          answeredAt: at,
          outcome: 'read',
          answer: {
            application: 'A2',
            confidence: 'alta',
            kind: 'rifiuto',
            why: 'Passa al secondo colloquio',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Rispondi con la disponibilità.',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'not-job-1',
          subject: 'Codice di verifica',
          sender: 'noreply@market.example', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'nessuna',
            confidence: 'bassa',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Inserisci il codice di verifica.',
            deadline: '',
            job: false,
          },
        },
      ])
      .run();

    db.insert(schema.mailProposals)
      .values([
        {
          kind: 'status',
          key: 'acme-dev',
          account: 'work',
          messageId: 'both-1',
          subject: 'Esito e documenti',
          why: 'Non prosegue',
          status: 'rejected',
          createdAt: at,
        },
        {
          kind: 'link',
          key: 'beta-dev',
          account: 'work',
          messageId: 'link-only-1',
          subject: 'Risposta candidatura Beta',
          why: 'Stesso mittente',
          status: null,
          createdAt: at,
        },
        {
          kind: 'status',
          key: 'beta-dev',
          account: 'work',
          messageId: 'answered-1',
          subject: 'Aggiornamento Beta',
          why: 'Passa al secondo colloquio',
          status: 'rejected',
          createdAt: at,
        },
      ])
      .run();

    const { inbox, written } = fakeInboxWriter();
    const res = runRecap({ db, inbox, briefHours, now: new Date(2026, 11, 15, 10, 30).getTime(), todoDays: 7 });
    // 2 proposal cards + 1 ask card for link-only proposal + 1 ask-only card + 1 intro = 5 items.
    assert.deepEqual(res, { skipped: null, written: 5 });
    const bothProposal = written.find((item) => item.dedupeKey === 'proposal:1');
    const bothAsk = written.find((item) => item.dedupeKey === 'mail-ask:1');
    const linkAsk = written.find((item) => item.dedupeKey === 'mail-ask:2');
    const onlyAsk = written.find((item) => item.dedupeKey === 'mail-ask:3');
    assert.ok(bothProposal);
    assert.equal(bothAsk, undefined);
    assert.equal(
      bothProposal.summary,
      'Acme Srl, Sviluppatore Backend: non vanno avanti.\nConferma se vuoi restare nel database.',
    );
    assert.ok(linkAsk);
    assert.ok(onlyAsk);
    // An ask already answered stays out of the proposal card, as it stays out of the ask cards.
    const answered = written.find((item) => item.dedupeKey === 'proposal:3');
    assert.ok(answered);
    assert.equal(answered.summary.includes('disponibilità'), false);
    assert.equal(
      written.find((item) => item.dedupeKey === 'mail-ask:4'),
      undefined,
    );
    // Plan 237 B: a mail that is not about the job search writes no card in Ricerca lavoro.
    assert.equal(
      written.find((item) => item.dedupeKey === 'mail-ask:5'),
      undefined,
    );
  } finally {
    db.$client.close();
  }
});

void test('Plan 237 A2: recap opener is written already read so unread count equals cards written', () => {
  const db = openDatabase(':memory:', migrations);
  const coreDb = openDb(':memory:');
  try {
    const coreInbox = createInbox({ db: coreDb, now: () => new Date(2026, 11, 15, 9, 0).getTime() });
    const scoped = scopeInboxWriter(coreInbox.writer, 'lavoro');
    const briefHours = { sunday: 9, monday: 9, tuesday: 9, wednesday: 9, thursday: 9, friday: 9, saturday: 9 };
    const at = new Date(2026, 11, 15, 8, 30);

    db.insert(schema.mailChecked)
      .values([
        {
          account: 'work',
          messageId: 'm1',
          subject: 'Messaggio 1',
          sender: 'hr1@example.test', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'nessuna',
            confidence: 'bassa',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Rispondi 1.',
            deadline: '',
          },
        },
        {
          account: 'work',
          messageId: 'm2',
          subject: 'Messaggio 2',
          sender: 'hr2@example.test', // guard-private: allow Synthetic fixture address
          receivedAt: at,
          checkedAt: at,
          outcome: 'read',
          answer: {
            application: 'nessuna',
            confidence: 'bassa',
            kind: 'altro',
            why: '',
            interviewDate: '',
            interviewTime: '',
            interviewPlace: '',
            ask: 'Rispondi 2.',
            deadline: '',
          },
        },
      ])
      .run();

    const now = new Date(2026, 11, 15, 9, 0).getTime();
    const res = runRecap({ db, inbox: scoped, briefHours, now, todoDays: 7 });
    assert.deepEqual(res, { skipped: null, written: 3 });

    const state = coreInbox.state();
    assert.equal(state.items.length, 3);
    assert.equal(state.unreadCount, 2);
    assert.deepEqual(state.unreadByWriter, { lavoro: 2 });
    const intro = state.items.find((item) => item.title === 'Aggiornamento posta');
    assert.ok(intro);
    assert.equal(intro.readAt, intro.createdAt);
  } finally {
    coreDb.$client.close();
    db.$client.close();
  }
});
