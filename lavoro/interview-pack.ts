import { formatInboxTime, type InboxReply } from '../../apps/server/src/core/inbox.ts';
import { localDay, type ModuleInboxWriter, type ModuleInboxWriteInput } from '../../apps/server/src/core/module.ts';
import { and, eq, isNull } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import type { ApplicationStatus } from './application-status.ts';
import { copy } from './copy.ts';
import { possibilityOf, storedOpinionSchema, type Possibility } from './opinion-prompt.ts';
import { jobApplied, jobInterview, jobMailLink, jobs, mailChecked, mailProposals, opinions } from './schema.ts';

export const DEFAULT_PACK_HOUR = 18;
const MAX_MAIL_SUBJECT_CHARS = 120;
const MAX_ASK_TEXT_CHARS = 300;

const packDayFormatter = new Intl.DateTimeFormat('it-IT', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
});

const mailDateFormatter = new Intl.DateTimeFormat('it-IT', {
  day: 'numeric',
  month: 'short',
});

export type InterviewPackInput = {
  interview: { id: number; key: string; scheduledAt: Date; label: string; removedAt: Date | null };
  job: { key: string; company: string; title: string; location: string };
  application: { appliedAt: Date; status: ApplicationStatus; closedAt: Date | null } | null;
  lastMail: { subject: string; at: Date } | null;
  possibility: Possibility | null;
  now: Date;
};

export function interviewPackDedupeKey(interviewId: number, day: string): string {
  return `interview-pack:${interviewId}:${day}`;
}

export function nextLocalDay(now: number): string {
  const date = new Date(now);
  // Noon avoids DST midnight skips when advancing one calendar day.
  return localDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1, 12, 0, 0, 0));
}

export function applicationHref(key: string): string {
  return `/desk/ricerca?${new URLSearchParams({ tab: 'candidature', job: key })}`;
}

export function extractOnlineLink(label: string): { url: string | null; text: string } {
  const match = /https?:\/\/\S+/i.exec(label);
  if (!match) {
    return { url: null, text: label.replace(/\s+/g, ' ').trim() };
  }
  const url = match[0].replace(/[.,;)]+$/, '');
  const before = label.slice(0, match.index).replace(/\(\s*$/, '');
  const after = label.slice(match.index + match[0].length);
  const text = `${before} ${after}`
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-:,;()]+|[\s\-:,;()]+$/g, '')
    .trim();
  return { url, text };
}

function formatWhen(scheduledAt: Date): string {
  const dayLabel = packDayFormatter.format(scheduledAt);
  const hours = scheduledAt.getHours();
  const minutes = scheduledAt.getMinutes();
  if (hours === 0 && minutes === 0) return copy.interviewPack.when_day_only(dayLabel);
  const time = `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
  return copy.interviewPack.when_with_time(dayLabel, time);
}

function clipText(value: string, max: number): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

function formatPlaceLine(label: string, jobLocation: string): string | null {
  const { url, text } = extractOnlineLink(label);
  if (url) {
    return text ? `${text}. ${copy.interviewPack.online(url)}` : copy.interviewPack.online(url);
  }
  if (text) return `${text}.`;
  const location = jobLocation.trim();
  if (location) return `${location}.`;
  return null;
}

/** Pure builder for the day-before interview pack; keeps every fact in `summary` so InboxThread displays all details. */
export function buildInterviewPack(input: InterviewPackInput): ModuleInboxWriteInput | null {
  if (input.interview.removedAt !== null) return null;
  if (!input.application || input.application.closedAt !== null) return null;

  const day = localDay(input.interview.scheduledAt);
  const dedupeKey = interviewPackDedupeKey(input.interview.id, day);
  const when = formatWhen(input.interview.scheduledAt);

  const lines: string[] = [`${input.job.company}, ${input.job.title}: ${when}.`];
  const placeLine = formatPlaceLine(input.interview.label, input.job.location);
  if (placeLine) lines.push(placeLine);

  if (input.lastMail && input.lastMail.subject.trim()) {
    const subject = clipText(input.lastMail.subject, MAX_MAIL_SUBJECT_CHARS);
    const mailDate = mailDateFormatter.format(input.lastMail.at);
    lines.push(copy.interviewPack.last_mail(subject, mailDate));
  }

  if (input.possibility) {
    lines.push(copy.interviewPack.parere(copy.stats.opinions[input.possibility]));
  }

  const replies: InboxReply[] = [
    {
      label: copy.interviewPack.prepare_reply,
      primary: true,
      action: 'lavoro.prepareInterviewPack',
      input: { interviewId: input.interview.id, dedupeKey },
      outcome: copy.interviewPack.prepare_outcome,
    },
    {
      label: copy.interviewPack.open_application_reply,
      link: applicationHref(input.interview.key),
    },
  ];

  return {
    title: copy.interviewPack.title(input.job.company, input.job.title),
    summary: lines.join('\n'),
    link: applicationHref(input.interview.key),
    dedupeKey,
    createdAt: input.now,
    source: copy.interviewPack.source(formatInboxTime(input.now)),
    replies,
  };
}

export function buildPrepareInterviewPrompt(input: {
  company: string;
  title: string;
  scheduledAt: Date;
  label: string;
}): string {
  const when = formatWhen(input.scheduledAt);
  const { text } = extractOnlineLink(input.label);
  const context = text ? `${when}, ${text}` : when;
  return clipText(copy.interviewPack.prepare_prompt(input.company, input.title, context), MAX_ASK_TEXT_CHARS);
}

export function loadInterviewPackInput(db: Db, interviewId: number, now: number): InterviewPackInput | null {
  const interview = db.select().from(jobInterview).where(eq(jobInterview.id, interviewId)).get();
  if (!interview || interview.removedAt !== null) return null;

  const job = db
    .select({ key: jobs.key, company: jobs.company, title: jobs.title, location: jobs.location })
    .from(jobs)
    .where(eq(jobs.key, interview.key))
    .get();
  if (!job) return null;

  const application = db
    .select({ appliedAt: jobApplied.appliedAt, status: jobApplied.status, closedAt: jobApplied.closedAt })
    .from(jobApplied)
    .where(eq(jobApplied.key, interview.key))
    .get();
  if (!application || application.closedAt !== null) return null;

  const linkRows = db
    .select({
      account: jobMailLink.account,
      messageId: jobMailLink.messageId,
      linkedAt: jobMailLink.linkedAt,
      subject: mailChecked.subject,
      receivedAt: mailChecked.receivedAt,
    })
    .from(jobMailLink)
    .leftJoin(
      mailChecked,
      and(eq(mailChecked.account, jobMailLink.account), eq(mailChecked.messageId, jobMailLink.messageId)),
    )
    .where(eq(jobMailLink.key, interview.key))
    .all();

  let lastMail: { subject: string; at: Date } | null = null;
  for (const link of linkRows) {
    let subject = link.subject?.trim() ?? '';
    if (!subject) {
      const proposal = db
        .select({ subject: mailProposals.subject })
        .from(mailProposals)
        .where(
          and(
            eq(mailProposals.key, interview.key),
            eq(mailProposals.account, link.account),
            eq(mailProposals.messageId, link.messageId),
          ),
        )
        .get();
      subject = proposal?.subject.trim() ?? '';
    }
    if (!subject) continue;
    const at = link.receivedAt ?? link.linkedAt;
    if (!lastMail || at.getTime() > lastMail.at.getTime()) {
      lastMail = { subject, at };
    }
  }

  const opinionRow = db
    .select({ verdict: opinions.verdict })
    .from(opinions)
    .where(eq(opinions.key, interview.key))
    .get();
  const parsedOpinion = opinionRow ? storedOpinionSchema.safeParse(opinionRow.verdict) : null;
  const possibility = parsedOpinion?.success ? possibilityOf(parsedOpinion.data) : null;

  return {
    interview,
    job,
    application,
    lastMail,
    possibility,
    now: new Date(now),
  };
}

export function runInterviewPacks(args: { db: Db; inbox: ModuleInboxWriter; now: number }): {
  matched: number;
  written: number;
} {
  const targetDay = nextLocalDay(args.now);
  const rows = args.db.select().from(jobInterview).where(isNull(jobInterview.removedAt)).all();

  let matched = 0;
  let written = 0;
  for (const row of rows) {
    if (localDay(row.scheduledAt) !== targetDay) continue;
    const input = loadInterviewPackInput(args.db, row.id, args.now);
    if (!input) continue;
    const item = buildInterviewPack(input);
    if (!item) continue;
    matched += 1;
    if (args.inbox.write(item)) written += 1;
  }

  return { matched, written };
}

export function maybeWriteInterviewPackNow(args: {
  db: Db;
  inbox: ModuleInboxWriter;
  interviewId: number;
  now: number;
  packHour?: number;
}): boolean {
  const hour = new Date(args.now).getHours();
  if (hour < (args.packHour ?? DEFAULT_PACK_HOUR)) return false;

  const input = loadInterviewPackInput(args.db, args.interviewId, args.now);
  if (!input) return false;
  if (localDay(input.interview.scheduledAt) !== nextLocalDay(args.now)) return false;

  const item = buildInterviewPack(input);
  if (!item) return false;
  return args.inbox.write(item) !== null;
}
