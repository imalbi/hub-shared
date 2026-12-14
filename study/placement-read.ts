import { and, eq, inArray, sql } from '../../apps/server/src/core/module-db.ts';
import { localDay } from '../../apps/server/src/core/day.ts';
import type { CapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { z } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { evaluateDeadlines } from './deadline.ts';
import { studyDurations } from './durations.ts';
import { effectiveMix } from './order.ts';
import { followingDate, normalizeDaysOff, place } from './placement.ts';
import { planShape } from './plan.ts';
import { activeHeaders, GLOBAL, readIndex, subjectKey } from './read.ts';
import { days, progress } from './schema.ts';

const availabilityShape = z.object({
  weekdays: z.array(z.int().min(0).max(6)),
  maxSubjects: z.int().min(1).max(100),
  daysOff: z.array(z.string()).default([]),
  daysOn: z.array(z.string()).default([]),
});

export function readAvailability(
  db: Db,
  today: string,
): { weekdays: number[]; maxSubjects: number; daysOff: string[]; daysOn: string[] } {
  const settingsRow = db
    .select()
    .from(progress)
    .where(and(eq(progress.planId, GLOBAL), eq(progress.kind, 'availability')))
    .get();
  const saved = settingsRow ? availabilityShape.safeParse(JSON.parse(settingsRow.value)) : null;
  if (!saved?.success) return { weekdays: [], maxSubjects: 2, daysOff: [], daysOn: [] };
  return {
    weekdays: saved.data.weekdays,
    maxSubjects: saved.data.maxSubjects,
    daysOff: normalizeDaysOff(saved.data.daysOff, today),
    daysOn: normalizeDaysOff(saved.data.daysOn, today),
  };
}
const snapshotShape = z.object({
  date: z.string(),
  keys: z.array(z.string()),
  allocations: z.record(z.string(), z.number()).optional(),
  used: z.number(),
  free: z.number(),
  budget: z.number(),
});

export function readPlacement(db: Db, capabilities: CapabilityRegistry, now = new Date()) {
  const headers = activeHeaders(db);
  const index = readIndex(db);
  const timer = studyDurations(capabilities);
  const today = localDay(now);
  const records = headers.length
    ? db
        .select()
        .from(progress)
        .where(
          inArray(
            progress.planId,
            headers.map((header) => header.id),
          ),
        )
        .all()
    : [];
  const availability = readAvailability(db, today);
  const horizonDate = new Date(`${today}T12:00:00Z`);
  horizonDate.setUTCDate(horizonDate.getUTCDate() + 365);
  const horizon = horizonDate.toISOString().slice(0, 10);
  const daysOn = new Set(availability.daysOn);
  const busyTitles = new Map<string, string[]>();
  for (const event of capabilities.get('calendar')?.ownerAllDayEvents(today, horizon) ?? []) {
    if (daysOn.has(event.day)) continue;
    const titles = busyTitles.get(event.day) ?? [];
    if (!titles.includes(event.title)) titles.push(event.title);
    busyTitles.set(event.day, titles);
  }
  const busyDays = Object.fromEntries([...busyTitles].map(([day, titles]) => [day, titles.join(', ')]));
  const effectiveDaysOff = [...new Set([...availability.daysOff, ...Object.keys(busyDays)])].toSorted((a, b) =>
    a.localeCompare(b),
  );
  const subjects = headers.flatMap((header) => header.subjects.map((subject) => subjectKey(header.id, subject.id)));
  const mix =
    index?.mix ??
    effectiveMix(
      Object.fromEntries(subjects.map((key) => [key, subjects.length ? 100 / subjects.length : 0])),
      index?.states ?? {},
    );
  const settings = { ...availability, daysOff: effectiveDaysOff, hours: index?.weeklyHours ?? null, mix };
  const entries = headers.length
    ? db
        .select({
          planId: days.planId,
          id: days.id,
          subject: sql<string>`json_extract(${days.data}, '$.subject')`,
          title: sql<string>`json_extract(${days.data}, '$.title')`,
          minutes: sql<number | null>`json_extract(${days.data}, '$.minutes')`,
          blocks: sql<string>`json_extract(${days.data}, '$.blocks')`,
        })
        .from(days)
        .where(
          inArray(
            days.planId,
            headers.map((header) => header.id),
          ),
        )
        .orderBy(days.planId, days.position)
        .all()
    : [];
  const source = entries.map((entry) => ({
    ...entry,
    minutes: entry.minutes ?? undefined,
    blocks: planShape.shape.days.element.shape.blocks.parse(JSON.parse(entry.blocks)),
  }));
  const snapshotRow = db
    .select()
    .from(progress)
    .where(and(eq(progress.planId, GLOBAL), eq(progress.kind, 'session')))
    .get();
  const stored = snapshotRow ? snapshotShape.safeParse(JSON.parse(snapshotRow.value)) : null;
  const snapshot = stored?.success && stored.data.date === today ? stored.data : null;
  const startDate = snapshot ? followingDate(today) : today;
  const excluded = new Set(snapshot?.keys);
  const result = place(source, records, settings, timer.durations, startDate, excluded);
  const locked = snapshot
    ? snapshot.keys.flatMap((key) =>
        result.blocks
          .filter((block) => block.key === key)
          .map((block) => ({
            ...block,
            allocatedMinutes: snapshot.allocations?.[key] ?? block.minutes,
          })),
      )
    : [];
  if (snapshot) {
    result.days.unshift({ date: today, blocks: locked, used: snapshot.used, free: snapshot.free });
  }
  const deadlines = evaluateDeadlines({
    plans: headers.map((header) => ({
      id: header.id,
      title: header.title,
      subjects: header.subjects.map((subject) => subjectKey(header.id, subject.id)),
      deadline:
        records.find((row) => row.planId === header.id && row.kind === 'deadline' && row.id === 'deadline')?.value ??
        null,
    })),
    blocks: result.blocks,
    days: result.days,
    incompatible: result.incompatible,
    settings,
    subjectStates: index?.states ?? {},
    timer: timer.durations,
    today,
    startDate,
    excluded,
    lockedTodayBlocks: locked,
  });
  return { ...result, settings, busyDays, timer, today, started: Boolean(snapshot), deadlines };
}
