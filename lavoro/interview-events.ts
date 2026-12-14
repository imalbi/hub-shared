import { and, eq, gte, isNull } from '../../apps/server/src/core/module-db.ts';
import type { CalendarCapability, LinkedChange, LinkedEventFields } from '../../apps/server/src/core/module.ts';
import { localDay } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { interviewTimestamp } from './mail-check.ts';
import { jobInterview, jobs } from './schema.ts';

export const INTERVIEW_REF = 'lavoro:interview:';
export const interviewRef = (id: number) => `${INTERVIEW_REF}${id}`;

const pad = (value: number) => String(value).padStart(2, '0');
const clock = (minutes: number) => `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;

/** The calendar event of an interview, in the server's local time. Local midnight means "no time given": a day-only event. */
export function interviewEvent(company: string, label: string, scheduledAt: number): LinkedEventFields {
  const at = new Date(scheduledAt);
  const from = at.getHours() * 60 + at.getMinutes();
  const length = /(\d{1,3})\s*min/i.exec(label)?.[1];
  const to = length === undefined ? null : from + Number(length);
  return {
    title: company ? `Colloquio ${company} (${label})` : label,
    day: localDay(at),
    start: from === 0 ? null : clock(from),
    // An end past midnight is dropped: the calendar reads an end before the start as the next day.
    end: from === 0 || to === null || to >= 1440 ? null : clock(to),
  };
}

function companyOf(db: Db, key: string) {
  return db.select({ company: jobs.company }).from(jobs).where(eq(jobs.key, key)).get()?.company ?? '';
}

export function syncInterviewEvent(
  db: Db,
  calendar: CalendarCapability | undefined,
  row: { id: number; key: string; scheduledAt: Date; label: string },
) {
  calendar?.upsertLinked(
    interviewRef(row.id),
    interviewEvent(companyOf(db, row.key), row.label, row.scheduledAt.getTime()),
  );
}

/** Every upcoming interview gets its event: a hand-added one of the same day, start and company is adopted, a deleted one stays deleted. */
export function backfillInterviewEvents(db: Db, calendar: CalendarCapability, now: number) {
  const rows = db
    .select()
    .from(jobInterview)
    .where(and(isNull(jobInterview.removedAt), gte(jobInterview.scheduledAt, new Date(now))))
    .all();
  for (const row of rows) {
    const company = companyOf(db, row.key);
    calendar.ensureLinked(
      interviewRef(row.id),
      interviewEvent(company, row.label, row.scheduledAt.getTime()),
      company || undefined,
    );
  }
}

/** An edit made in Calendario reaches the interview: a new day or start moves it, removal soft-deletes it, restore brings it back. */
export function applyEventChange(db: Db, change: LinkedChange, now: number) {
  const id = Number(change.ref.slice(INTERVIEW_REF.length));
  const row = db.select().from(jobInterview).where(eq(jobInterview.id, id)).get();
  if (!row) return;
  if (change.removed) {
    if (row.removedAt === null)
      db.update(jobInterview)
        .set({ removedAt: new Date(now) })
        .where(eq(jobInterview.id, id))
        .run();
    return;
  }
  const moved = interviewTimestamp(change.day, change.start ?? '00:00');
  // A title edit changes nothing here, and an unmoved event leaves the stored time alone (its seconds included).
  const same =
    moved === null ||
    (interviewEvent('', row.label, row.scheduledAt.getTime()).start === change.start &&
      localDay(row.scheduledAt) === change.day);
  db.update(jobInterview)
    .set({ removedAt: null, ...(same ? {} : { scheduledAt: new Date(moved) }) })
    .where(eq(jobInterview.id, id))
    .run();
}
