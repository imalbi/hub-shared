import { INBOX_SUMMARY_MAX } from '../../apps/server/src/core/inbox.ts';
import {
  localDay,
  type BriefHours,
  type ModuleInboxWriteInput,
  type ModuleInboxWriter,
} from '../../apps/server/src/core/module.ts';
import { and, asc, eq, gt, isNull, ne } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { buildAskMailInboxInput, buildProposalInboxInput, type AskMailInboxRow } from './inbox-proposals.ts';
import { mailAnswerSchema } from './mail-prompt.ts';
import { jobs, mailChecked, mailProposals, recapState } from './schema.ts';

const DAY_KEYS: readonly (keyof BriefHours)[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];
const DEFAULT_BRIEF_HOUR = 9;
const QUIET_START_HOUR = 22;

function deadlineEndMs(deadline: string): number | null {
  const [year = 0, month = 0, day = 0] = deadline.split('-').map(Number);
  const at = new Date(year, month - 1, day, 23, 59);
  return at.getMonth() === month - 1 ? at.getTime() : null;
}

export function briefHourOf(now: Date, briefHours?: BriefHours): number {
  const key = DAY_KEYS[now.getDay()];
  if (!briefHours || !key) return DEFAULT_BRIEF_HOUR;
  const hour = briefHours[key];
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : DEFAULT_BRIEF_HOUR;
}

type RecapEntry = {
  input: ModuleInboxWriteInput;
  name: string;
  subject: string;
};

function truncateSummary(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= INBOX_SUMMARY_MAX) return trimmed;
  return `${trimmed.slice(0, INBOX_SUMMARY_MAX - 1).trimEnd()}…`;
}

function recapIntroSummary(inserted: readonly RecapEntry[], morning: boolean): string {
  const prefix = morning ? 'Buongiorno. ' : '';
  const [first, second] = inserted;
  if (!first) return '';
  if (inserted.length === 1) {
    const detail = first.subject ? `${first.name}, ${first.subject}` : first.name;
    return truncateSummary(`${prefix}Dalla posta: ${detail}.`);
  }
  if (inserted.length === 2 && second) {
    return truncateSummary(`${prefix}Dalla posta, 2 novità: ${first.name}, ${second.name}.`);
  }
  const rest = inserted.length - 2;
  const tail = rest === 1 ? "e un'altra" : `e altre ${rest}`;
  const secondName = second ? second.name : '';
  return truncateSummary(`${prefix}Dalla posta, ${inserted.length} novità: ${first.name}, ${secondName} ${tail}.`);
}

export type RecapRunResult = {
  skipped: 'quiet' | 'empty' | null;
  written: number;
};

export function runRecap(args: {
  db: Db;
  inbox: ModuleInboxWriter;
  briefHours?: BriefHours;
  now: number;
  todoDays: number;
}): RecapRunResult {
  const nowDate = new Date(args.now);
  const hour = nowDate.getHours();
  const briefHour = briefHourOf(nowDate, args.briefHours);
  if (hour < briefHour || hour >= QUIET_START_HOUR) {
    return { skipped: 'quiet', written: 0 };
  }

  const stateRow = args.db.select().from(recapState).where(eq(recapState.id, 1)).get();
  const sinceMs = stateRow?.lastRecapAt ? stateRow.lastRecapAt.getTime() : 0;
  const sinceDate = new Date(sinceMs);

  const proposals = args.db
    .select({
      id: mailProposals.id,
      kind: mailProposals.kind,
      key: mailProposals.key,
      account: mailProposals.account,
      messageId: mailProposals.messageId,
      subject: mailProposals.subject,
      why: mailProposals.why,
      status: mailProposals.status,
      scheduledAt: mailProposals.scheduledAt,
      label: mailProposals.label,
      createdAt: mailProposals.createdAt,
      company: jobs.company,
      title: jobs.title,
      sender: mailChecked.sender,
      receivedAt: mailChecked.receivedAt,
      answer: mailChecked.answer,
      answeredAt: mailChecked.answeredAt,
      dismissedAt: mailChecked.dismissedAt,
    })
    .from(mailProposals)
    .innerJoin(jobs, eq(jobs.key, mailProposals.key))
    .leftJoin(
      mailChecked,
      and(eq(mailChecked.account, mailProposals.account), eq(mailChecked.messageId, mailProposals.messageId)),
    )
    .where(
      and(isNull(mailProposals.resolution), ne(mailProposals.kind, 'link'), gt(mailProposals.createdAt, sinceDate)),
    )
    .orderBy(asc(mailProposals.id))
    .all();

  const proposalMailKeys = new Set<string>();
  const proposalEntries: RecapEntry[] = proposals.flatMap((row) => {
    const mailKey = `${row.account}\0${row.messageId}`;
    const isFirstForMail = !proposalMailKeys.has(mailKey);
    const parsedAnswer =
      isFirstForMail && row.answer && !row.answeredAt && !row.dismissedAt
        ? mailAnswerSchema.safeParse(row.answer)
        : null;
    const ask = parsedAnswer?.success ? parsedAnswer.data.ask : null;
    const built = buildProposalInboxInput({ ...row, ask });
    if (!built) return [];
    proposalMailKeys.add(mailKey);
    return [
      {
        input: built,
        name: row.company.trim() || row.sender?.trim() || 'mittente sconosciuto',
        subject: row.subject.trim() || row.title.trim(),
      },
    ];
  });

  const windowCutoff = args.now - args.todoDays * 86_400_000;
  const checkedRows = args.db
    .select()
    .from(mailChecked)
    .where(and(eq(mailChecked.outcome, 'read'), gt(mailChecked.checkedAt, sinceDate)))
    .orderBy(asc(mailChecked.id))
    .all();
  const askRows: AskMailInboxRow[] = [];
  for (const row of checkedRows) {
    if (proposalMailKeys.has(`${row.account}\0${row.messageId}`)) continue;
    if (row.dismissedAt || row.answeredAt) continue;
    const received = (row.receivedAt ?? row.checkedAt).getTime();
    if (received < windowCutoff) continue;
    const parsed = mailAnswerSchema.safeParse(row.answer);
    // Plan 237 B: a mail that is not about the job search writes no card in Ricerca lavoro.
    if (!parsed.success || !parsed.data.job || !parsed.data.ask.trim()) continue;
    if (parsed.data.deadline) {
      const end = deadlineEndMs(parsed.data.deadline);
      if (end !== null && end < args.now) continue;
    }
    askRows.push({
      id: row.id,
      subject: row.subject,
      sender: row.sender,
      receivedAt: row.receivedAt,
      checkedAt: row.checkedAt,
      linkUrl: row.linkUrl,
      answer: parsed.data,
    });
  }
  const askEntries: RecapEntry[] = askRows.map((row) => ({
    input: buildAskMailInboxInput(row),
    name: row.sender.trim() || 'mittente sconosciuto',
    subject: row.subject.trim(),
  }));

  const entries = [...proposalEntries, ...askEntries];
  if (entries.length === 0) {
    return { skipped: 'empty', written: 0 };
  }

  // Write cards first so deduped rechecks never trigger an empty opener; intro keeps an earlier timestamp for display order.
  const inserted: RecapEntry[] = [];
  for (const [index, entry] of entries.entries()) {
    const item = args.inbox.write({
      ...entry.input,
      createdAt: new Date(args.now + index + 1),
    });
    if (item) inserted.push(entry);
  }
  if (inserted.length === 0) {
    return { skipped: 'empty', written: 0 };
  }

  let written = inserted.length;
  const morning = hour < 12 && (!stateRow?.lastRecapAt || localDay(stateRow.lastRecapAt) !== localDay(nowDate));
  const intro = recapIntroSummary(inserted, morning);
  const introAt = new Date(args.now);
  if (
    args.inbox.write({
      title: 'Aggiornamento posta',
      summary: intro,
      dedupeKey: `recap:${args.now}`,
      createdAt: introAt,
      readAt: introAt,
    })
  ) {
    written += 1;
  }

  args.db
    .insert(recapState)
    .values({ id: 1, lastRecapAt: new Date(args.now) })
    .onConflictDoUpdate({ target: recapState.id, set: { lastRecapAt: new Date(args.now) } })
    .run();

  return { skipped: null, written };
}
