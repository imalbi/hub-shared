import { localDay, type BriefHours, type ModuleInboxWriter } from '../../apps/server/src/core/module.ts';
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

function italianCountWord(count: number): string {
  const words = ['zero', 'una', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci'];
  return words[count] ?? String(count);
}

function recapIntroSummary(count: number, morning: boolean): string {
  if (morning) {
    if (count === 1) return "Buongiorno. Dalla posta di stanotte c'è una cosa per te.";
    return `Buongiorno. Dalla posta di stanotte ci sono ${italianCountWord(count)} cose per te.`;
  }
  if (count === 1) return "Dalla posta c'è una novità per te.";
  return `Dalla posta ci sono ${italianCountWord(count)} cose per te.`;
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

  const proposalInputs = proposals.flatMap((row) => {
    const built = buildProposalInboxInput(row);
    return built ? [built] : [];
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
    if (row.dismissedAt || row.answeredAt) continue;
    const received = (row.receivedAt ?? row.checkedAt).getTime();
    if (received < windowCutoff) continue;
    const parsed = mailAnswerSchema.safeParse(row.answer);
    if (!parsed.success || !parsed.data.ask.trim()) continue;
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
  const askInputs = askRows.map(buildAskMailInboxInput);

  const items = [...proposalInputs, ...askInputs];
  if (items.length === 0) {
    return { skipped: 'empty', written: 0 };
  }

  let written = 0;
  const morning = hour < 12 && (!stateRow?.lastRecapAt || localDay(stateRow.lastRecapAt) !== localDay(nowDate));
  const intro = recapIntroSummary(items.length, morning);
  if (
    args.inbox.write({
      title: 'Aggiornamento posta',
      summary: intro,
      dedupeKey: `recap:${args.now}`,
      createdAt: new Date(args.now),
    })
  ) {
    written += 1;
  }

  for (const [index, input] of items.entries()) {
    const item = args.inbox.write({
      ...input,
      createdAt: new Date(args.now + index + 1),
    });
    if (item) written += 1;
  }

  args.db
    .insert(recapState)
    .values({ id: 1, lastRecapAt: new Date(args.now) })
    .onConflictDoUpdate({ target: recapState.id, set: { lastRecapAt: new Date(args.now) } })
    .run();

  return { skipped: null, written };
}
