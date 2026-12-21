import { formatInboxOutcome, formatInboxTime, type InboxReply } from '../../apps/server/src/core/inbox.ts';
import type { ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { applicationStatusLabels, type ApplicationStatus } from './application-status.ts';
import { siteLabelFromMail } from './mail-check.ts';
import type { MailAnswer } from './mail-prompt.ts';

const whenFormatter = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
});

export type ProposalInboxRow = {
  id: number;
  kind: 'link' | 'status' | 'interview';
  key: string;
  subject: string;
  why: string;
  status: ApplicationStatus | null;
  scheduledAt: Date | null;
  label: string | null;
  createdAt: Date;
  company: string;
  title: string;
  sender: string | null;
  receivedAt: Date | null;
  ask?: string | null;
};

export type AskMailInboxRow = {
  id: number;
  subject: string;
  sender: string;
  receivedAt: Date | null;
  checkedAt: Date;
  linkUrl: string | null;
  answer: MailAnswer;
};

export function proposalDedupeKey(id: number): string {
  return `proposal:${id}`;
}

export function askMailDedupeKey(id: number): string {
  return `mail-ask:${id}`;
}

function mailSourceLabel(sender: string | null, when: Date): string {
  const from = sender?.trim() || 'mittente sconosciuto';
  return `Mail da ${from} · ${formatInboxTime(when)}`;
}

function withAskLine(base: string, ask: string | null | undefined): string {
  const oneLine = ask?.replace(/\s+/g, ' ').trim();
  return oneLine ? `${base}\n${oneLine}` : base;
}

export function buildProposalInboxInput(row: ProposalInboxRow): ModuleInboxWriteInput | null {
  if (row.kind === 'link') return null;

  const when = row.receivedAt ?? row.createdAt;
  const source = mailSourceLabel(row.sender, when);
  const dedupeKey = proposalDedupeKey(row.id);

  if (row.kind === 'status' && row.status) {
    if (row.status === 'rejected') {
      const replies: InboxReply[] = [
        {
          label: 'Segna scartata',
          primary: true,
          action: 'lavoro.mailCheck.accept',
          input: { id: row.id },
          outcome: 'Segnata scartata',
          undoAction: 'lavoro.mailCheck.undoProposal',
          undoInput: { id: row.id },
        },
        {
          label: "Lascia com'è",
          action: 'lavoro.mailCheck.dismiss',
          input: { id: row.id },
          outcome: 'Lasciata in attesa',
          undoAction: 'lavoro.mailCheck.undoProposal',
          undoInput: { id: row.id },
        },
      ];
      return {
        title: `${row.company}, ${row.title}`,
        summary: withAskLine(`${row.company}, ${row.title}: non vanno avanti.`, row.ask),
        link: '/desk/ricerca?tab=candidature',
        dedupeKey,
        createdAt: row.createdAt,
        source,
        replies,
      };
    }

    const statusLabel = applicationStatusLabels[row.status].toLowerCase();
    const replies: InboxReply[] = [
      {
        label: `Segna ${statusLabel}`,
        primary: true,
        action: 'lavoro.mailCheck.accept',
        input: { id: row.id },
        outcome: `Segnata ${statusLabel}`,
        undoAction: 'lavoro.mailCheck.undoProposal',
        undoInput: { id: row.id },
      },
      {
        label: "Lascia com'è",
        action: 'lavoro.mailCheck.dismiss',
        input: { id: row.id },
        outcome: 'Lasciata in attesa',
        undoAction: 'lavoro.mailCheck.undoProposal',
        undoInput: { id: row.id },
      },
    ];
    return {
      title: `${row.company}, ${row.title}`,
      summary: withAskLine(`${row.company}, ${row.title}: stato ${statusLabel}.`, row.ask),
      link: '/desk/ricerca?tab=candidature',
      dedupeKey,
      createdAt: row.createdAt,
      source,
      replies,
    };
  }

  if (row.kind === 'interview' && row.scheduledAt) {
    const formattedDate = whenFormatter.format(row.scheduledAt);
    const labelSuffix = row.label?.trim() ? ` (${row.label.trim()})` : '';
    const replies: InboxReply[] = [
      {
        label: 'Segna colloquio',
        primary: true,
        action: 'lavoro.mailCheck.accept',
        input: { id: row.id },
        outcome: 'Colloquio segnato',
        undoAction: 'lavoro.mailCheck.undoProposal',
        undoInput: { id: row.id },
      },
      {
        label: 'Ignora',
        action: 'lavoro.mailCheck.dismiss',
        input: { id: row.id },
        outcome: 'Ignorata',
        undoAction: 'lavoro.mailCheck.undoProposal',
        undoInput: { id: row.id },
      },
    ];
    return {
      title: `${row.company}, ${row.title}`,
      summary: withAskLine(`${row.company}, ${row.title}: colloquio il ${formattedDate}${labelSuffix}.`, row.ask),
      link: '/desk/ricerca?tab=candidature',
      dedupeKey,
      createdAt: row.createdAt,
      source,
      replies,
    };
  }

  return null;
}

export function buildAskMailInboxInput(row: AskMailInboxRow): ModuleInboxWriteInput {
  const when = row.receivedAt ?? row.checkedAt;
  const source = mailSourceLabel(row.sender, when);
  const site = siteLabelFromMail(row.sender, row.linkUrl);
  const ask = row.answer.ask.trim();

  const summary =
    site === 'LinkedIn'
      ? `Su LinkedIn Hub non vede il testo del messaggio (${row.subject}). ${ask}`
      : `${ask} (${row.subject})`;

  const replies: InboxReply[] = [];
  if (row.linkUrl) {
    replies.push({
      label: `Apri ${site}`,
      link: row.linkUrl,
      primary: true,
    });
  }
  replies.push({
    label: 'Già risposto',
    primary: !row.linkUrl,
    action: 'lavoro.mailCheck.markAnswered',
    input: { id: row.id },
    outcome: 'Segnata risposta',
    undoAction: 'lavoro.mailCheck.reopenAsk',
    undoInput: { id: row.id },
  });
  replies.push({
    label: 'Non mi interessa',
    action: 'lavoro.mailCheck.dismissTodo',
    input: { id: row.id },
    outcome: 'Archiviata',
    undoAction: 'lavoro.mailCheck.reopenAsk',
    undoInput: { id: row.id },
  });

  return {
    title: row.subject || 'Messaggio da leggere',
    summary,
    link: '/desk/ricerca?tab=candidature',
    dedupeKey: askMailDedupeKey(row.id),
    createdAt: row.checkedAt,
    source,
    replies,
  };
}

export function proposalAcceptedOutcome(
  proposal: { kind: 'link' | 'status' | 'interview'; status: ApplicationStatus | null },
  at: Date,
): string {
  if (proposal.kind === 'interview') return formatInboxOutcome('Colloquio segnato', at);
  if (proposal.kind === 'status' && proposal.status === 'rejected') return formatInboxOutcome('Segnata scartata', at);
  if (proposal.kind === 'status' && proposal.status) {
    return formatInboxOutcome(`Segnata ${applicationStatusLabels[proposal.status].toLowerCase()}`, at);
  }
  return formatInboxOutcome('Confermata', at);
}

export function proposalDismissedOutcome(proposal: { kind: 'link' | 'status' | 'interview' }, at: Date): string {
  if (proposal.kind === 'interview') return formatInboxOutcome('Ignorata', at);
  if (proposal.kind === 'status') return formatInboxOutcome('Lasciata in attesa', at);
  return formatInboxOutcome('Ignorata', at);
}

export function askAnsweredOutcome(at: Date): string {
  return formatInboxOutcome('Segnata risposta', at);
}

export function askDismissedOutcome(at: Date): string {
  return formatInboxOutcome('Archiviata', at);
}
