import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { InboxItem, ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { MAX_CONTEXT_SUMMARY_CHARS } from '../../apps/server/src/core/assistant-context.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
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
          readAt: null,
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
  assert.equal(siteLabelFromMail('messages-noreply@linkedin.com', url), 'LinkedIn');
  assert.equal(siteLabelFromMail('noreply@example.org', 'https://it.indeed.com/viewjob?jk=1'), 'Indeed');
  assert.equal(siteLabelFromMail('hr@company.example', null), 'link');
  assert.equal(
    extractMailLink('Nessun link qui', 'https://calendly.example.test/slot'),
    'https://calendly.example.test/slot',
  );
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
    assert.ok(written[0]?.summary.includes('due cose'));
    assert.equal(written[1]?.dedupeKey, 'proposal:1');
    assert.equal(written[2]?.dedupeKey, 'mail-ask:2');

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
