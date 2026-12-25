import { and, eq, inArray, sql } from '../../apps/server/src/core/module-db.ts';
import { localDay } from '../../apps/server/src/core/day.ts';
import type { CapabilityRegistry, OwnerTimedEvent } from '../../apps/server/src/core/module.ts';
import { z } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { evaluateDeadlines } from './deadline.ts';
import { studyDurations } from './durations.ts';
import { effectiveMix } from './order.ts';
import { factorOf } from './factor.ts';
import { measuredSteps } from './factor-read.ts';
import { paceOf, realisticEnd } from './pace.ts';
import { stepTicks } from './pace-read.ts';
import { followingDate, isIsoDate, normalizeDaysOff, place } from './placement.ts';
import { planShape } from './plan.ts';
import { activeHeaders, GLOBAL, readIndex, subjectKey } from './read.ts';
import { days, progress } from './schema.ts';

export const TIMED_EVENT_BUFFER_MINUTES = 30;

export type DayTimedReduction = {
  minutes: number;
  events: { start: string; end: string | null; title: string }[];
};

const CLOCK = /^(\d{2}):(\d{2})$/;

function parseClockMinutes(value: string | null) {
  if (!value) return null;
  const match = CLOCK.exec(value);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function computeTimedReductions(
  events: readonly OwnerTimedEvent[],
  options: {
    dayBudget: number;
    weekdays: readonly number[];
    daysOff: ReadonlySet<string>;
    bufferMinutes?: number;
  },
): Record<string, DayTimedReduction> {
  if (options.dayBudget <= 0 || options.weekdays.length === 0) return {};
  const buffer = Math.max(0, options.bufferMinutes ?? TIMED_EVENT_BUFFER_MINUTES);
  const before = Math.floor(buffer / 2);
  const after = buffer - before;
  const byDay = new Map<string, OwnerTimedEvent[]>();
  for (const event of events) {
    const list = byDay.get(event.day) ?? [];
    list.push(event);
    byDay.set(event.day, list);
  }
  const result: Record<string, DayTimedReduction> = {};
  for (const [day, dayEvents] of byDay) {
    if (options.daysOff.has(day)) continue;
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay();
    if (Number.isNaN(weekday) || !options.weekdays.includes(weekday)) continue;
    const intervals: { from: number; to: number }[] = [];
    const validEvents: { start: string; end: string | null; title: string }[] = [];
    for (const event of dayEvents) {
      const startMin = parseClockMinutes(event.start);
      if (startMin === null) continue;
      const parsedEnd = parseClockMinutes(event.end);
      const endMin = parsedEnd !== null && parsedEnd > startMin ? parsedEnd : startMin;
      intervals.push({ from: startMin - before, to: endMin + after });
      validEvents.push({ start: event.start, end: event.end, title: event.title });
    }
    if (!intervals.length) continue;
    const sorted = intervals.toSorted((a, b) => a.from - b.from || a.to - b.to);
    const merged: { from: number; to: number }[] = [];
    for (const interval of sorted) {
      const last = merged.at(-1);
      if (last && interval.from <= last.to) last.to = Math.max(last.to, interval.to);
      else merged.push({ ...interval });
    }
    const rawMinutes = merged.reduce((sum, interval) => sum + (interval.to - interval.from), 0);
    const minutes = Math.min(options.dayBudget, rawMinutes);
    if (minutes > 0) result[day] = { minutes, events: validEvents };
  }
  return result;
}

const availabilityShape = z.object({
  weekdays: z.array(z.int().min(0).max(6)),
  maxSubjects: z.int().min(1).max(100),
  daysOff: z.array(z.string()).default([]),
  daysOn: z.array(z.string()).default([]),
  dayMinutes: z.record(z.string(), z.number()).default({}),
});
export type StoredAvailability = z.infer<typeof availabilityShape>;

/** The one writer of the row, so no caller can drop a field. */
export function saveAvailability(db: Db, availability: StoredAvailability) {
  const value = JSON.stringify(availability);
  db.insert(progress)
    .values({ planId: GLOBAL, kind: 'availability', id: 'availability', value })
    .onConflictDoUpdate({ target: [progress.planId, progress.kind, progress.id], set: { value } })
    .run();
}

export function readAvailability(db: Db, today: string): StoredAvailability {
  const settingsRow = db
    .select()
    .from(progress)
    .where(and(eq(progress.planId, GLOBAL), eq(progress.kind, 'availability')))
    .get();
  const saved = settingsRow ? availabilityShape.safeParse(JSON.parse(settingsRow.value)) : null;
  if (!saved?.success) return { weekdays: [], maxSubjects: 2, daysOff: [], daysOn: [], dayMinutes: {} };
  return {
    weekdays: saved.data.weekdays,
    maxSubjects: saved.data.maxSubjects,
    daysOff: normalizeDaysOff(saved.data.daysOff, today),
    daysOn: normalizeDaysOff(saved.data.daysOn, today),
    dayMinutes: Object.fromEntries(
      Object.entries(saved.data.dayMinutes).filter(([date]) => isIsoDate(date) && date >= today),
    ),
  };
}
/** Today's list once it is fixed: by the first step ticked, or by "Rifai la giornata". */
const snapshotShape = z.object({
  date: z.string(),
  keys: z.array(z.string()),
  allocations: z.record(z.string(), z.number()).optional(),
  used: z.number(),
  free: z.number(),
  budget: z.number(),
  /** What the owner said is left, breaks included: it replaces the day's budget, appointments already counted. */
  minutes: z.number().optional(),
  /** The day as it was before the last redo, for its undo and its receipt. */
  redo: z
    .object({
      keys: z.array(z.string()),
      allocations: z.record(z.string(), z.number()),
      used: z.number(),
      free: z.number(),
      budget: z.number(),
      minutes: z.number().optional(),
      locked: z.boolean(),
      ends: z.record(z.string(), z.string().nullable()),
    })
    .optional(),
});
export type DaySnapshot = z.infer<typeof snapshotShape>;

export function readSnapshot(db: Db, today: string): DaySnapshot | null {
  const row = db
    .select()
    .from(progress)
    .where(and(eq(progress.planId, GLOBAL), eq(progress.kind, 'session')))
    .get();
  const stored = row ? snapshotShape.safeParse(JSON.parse(row.value)) : null;
  return stored?.success && stored.data.date === today ? stored.data : null;
}

/** What the last redo moved, as the day stands now: Oggi shows it until midnight or its undo. */
function redoReceipt(
  days: { date: string; blocks: { key: string }[] }[],
  blocks: { key: string; openSteps: number }[],
  keys: readonly string[],
  redo: NonNullable<DaySnapshot['redo']>,
) {
  const before = new Set(redo.keys);
  const now = new Set(keys);
  const open = new Set(blocks.filter((block) => block.openSteps > 0).map((block) => block.key));
  const moved = redo.keys.filter((key) => !now.has(key) && open.has(key));
  return {
    moved,
    dates: [...new Set(days.filter((day) => day.blocks.some((block) => moved.includes(block.key))).map((d) => d.date))],
    added: keys.filter((key) => !before.has(key)).length,
    ends: redo.ends,
  };
}

export function readPlacement(
  db: Db,
  capabilities: CapabilityRegistry,
  now = new Date(),
  focusMinutes: Record<string, number> = {},
  /** A list to try instead of the stored one: the preview of a redo writes nothing. */
  trial?: DaySnapshot,
  /** A number to try for one date, for the preview of tomorrow. */
  trialMinutes: Record<string, number> = {},
) {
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
  const stored = readAvailability(db, today);
  const availability = { ...stored, dayMinutes: { ...stored.dayMinutes, ...trialMinutes } };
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
  const weeklyHours = index?.weeklyHours ?? null;
  const baseBudget =
    !availability.weekdays.length || !weeklyHours ? 0 : (weeklyHours * 60) / availability.weekdays.length;
  const computed = headers.length
    ? computeTimedReductions(capabilities.get('calendar')?.ownerTimedEvents(today, horizon) ?? [], {
        dayBudget: baseBudget,
        weekdays: availability.weekdays,
        daysOff: new Set(effectiveDaysOff),
      })
    : {};
  // The owner counted that date's appointments when choosing its number.
  const timedReductions = Object.fromEntries(
    Object.entries(computed).filter(([day]) => availability.dayMinutes[day] === undefined),
  );
  const dayReductions = Object.fromEntries(
    Object.entries(timedReductions).map(([day, reduction]) => [day, reduction.minutes]),
  );
  const subjects = headers.flatMap((header) => header.subjects.map((subject) => subjectKey(header.id, subject.id)));
  const mix =
    index?.mix ??
    effectiveMix(
      Object.fromEntries(subjects.map((key) => [key, subjects.length ? 100 / subjects.length : 0])),
      index?.states ?? {},
    );
  const settings = { ...availability, daysOff: effectiveDaysOff, dayReductions, hours: weeklyHours, mix };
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
  const snapshot = trial ?? readSnapshot(db, today);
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
  const pace = paceOf({
    ticks: stepTicks({ source, records, defaultMinutes: timer.durations.focusMinutes, dayOf: localDay }),
    plannedWeeklyMinutes: (weeklyHours ?? 0) * 60,
    today,
  });
  const paceByPlan = deadlines.map((plan) => ({
    planId: plan.planId,
    planTitle: plan.planTitle,
    estimatedEnd: plan.estimatedEnd,
    realisticEnd: realisticEnd({
      openMinutes: plan.openMinutes,
      perWeek: pace.perWeek,
      share: plan.planShare / 100,
      today,
    }),
  }));
  const factors = factorOf({
    steps: measuredSteps({ source, records, minutes: focusMinutes, defaultMinutes: timer.durations.focusMinutes }),
  }).map((item) => {
    const split = item.subject.indexOf(':');
    const plan = item.subject.slice(0, split);
    const subject = item.subject.slice(split + 1);
    const stored = Number(
      records.find((row) => row.planId === plan && row.kind === 'factor' && row.id === subject)?.value,
    );
    return {
      plan,
      subject,
      title:
        headers.find((header) => header.id === plan)?.subjects.find((entry) => entry.id === subject)?.name ?? subject,
      count: item.count,
      factor: item.factor,
      applied: Number.isFinite(stored) && stored > 0 ? stored : null,
    };
  });
  return {
    ...result,
    settings,
    busyDays,
    // The owner counted today's appointments when saying how much is left.
    timedReductions:
      snapshot?.minutes === undefined
        ? timedReductions
        : Object.fromEntries(Object.entries(timedReductions).filter(([day]) => day !== today)),
    timer,
    today,
    started: Boolean(snapshot),
    dayMinutes: snapshot?.minutes ?? availability.dayMinutes[today] ?? null,
    tomorrow: {
      date: followingDate(today),
      minutes: availability.dayMinutes[followingDate(today)] ?? null,
      studies:
        !result.incomplete &&
        availability.weekdays.includes(new Date(`${followingDate(today)}T12:00:00Z`).getUTCDay()) &&
        !effectiveDaysOff.includes(followingDate(today)),
    },
    redo: snapshot?.redo ? redoReceipt(result.days, result.blocks, snapshot.keys, snapshot.redo) : null,
    deadlines,
    pace: { ...pace, plans: paceByPlan },
    factors,
  };
}
