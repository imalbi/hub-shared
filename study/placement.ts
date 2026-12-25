import type { PomodoroDurations } from '../../apps/server/src/core/capabilities.ts';
import { distribute } from './distribute.ts';

type Step = { id: string; text: string; minutes?: number };
type SourceDay = {
  planId: string;
  id: string;
  subject: string;
  title: string;
  minutes?: number;
  blocks: { id: string; title: string; steps: Step[] }[];
};
type RecordRow = { planId: string; kind: string; id: string; value: string };
export type Availability = {
  hours: number | null;
  weekdays: number[];
  maxSubjects: number;
  mix: Record<string, number>;
  daysOff?: readonly string[];
  dayReductions?: Readonly<Record<string, number>>;
  /** Minutes the owner chose for one date: they replace that day's budget, appointments already counted. */
  dayMinutes?: Readonly<Record<string, number>>;
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export function isIsoDate(value: string) {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(`${value}T12:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function normalizeDaysOff(dates: readonly string[], today: string) {
  return [...new Set(dates.filter((date) => isIsoDate(date) && date >= today))].toSorted((a, b) => a.localeCompare(b));
}

export function toggleDayOff(existing: readonly string[], date: string, off: boolean, today: string) {
  const kept = new Set(normalizeDaysOff(existing, today));
  if (off) {
    if (isIsoDate(date) && date >= today) kept.add(date);
  } else {
    kept.delete(date);
  }
  return [...kept].toSorted((a, b) => a.localeCompare(b));
}

function nextDate(date: string, weekdays: number[], daysOff: ReadonlySet<string>) {
  const value = new Date(`${date}T12:00:00Z`);
  for (;;) {
    const iso = value.toISOString().slice(0, 10);
    if (weekdays.includes(value.getUTCDay()) && !daysOff.has(iso)) return iso;
    value.setUTCDate(value.getUTCDate() + 1);
  }
}
export function followingDate(date: string) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
}

export type PlacedBlock = {
  id: string;
  key: string;
  planId: string;
  dayId: string;
  dayTitle: string;
  title: string;
  subject: string;
  minutes: number;
  allocatedMinutes: number;
  missing: number;
  totalSteps: number;
  openSteps: number;
  /** Positions (from 1) of the steps still open, for "passo 2" and "passi 2-4". */
  openNumbers: number[];
  completedAt: string | null;
};

export function scheduleBlocks<
  T extends { key: string; id: string; subject: string; minutes: number; missing: number; openSteps: number },
>(blocks: readonly T[], settings: Availability, timer: PomodoroDurations, today: string, excluded = new Set<string>()) {
  const incomplete = !settings.hours || !settings.weekdays.length;
  const budget = incomplete ? 0 : ((settings.hours ?? 0) * 60) / settings.weekdays.length;
  const daysOff = new Set(settings.daysOff);
  const slotDates: string[] = [];
  let cursor = today;
  const dateForSlot = (slot: number) => {
    while (slotDates.length <= slot) {
      const next = nextDate(cursor, settings.weekdays, daysOff);
      slotDates.push(next);
      cursor = followingDate(next);
    }
    return slotDates[slot] ?? cursor;
  };
  const { dayReductions: reductions = {}, dayMinutes: chosen = {} } = settings;
  const uneven = Object.keys(reductions).length > 0 || Object.keys(chosen).length > 0;
  const result = distribute(
    blocks.filter((block) => block.openSteps > 0 && !excluded.has(block.key)),
    {
      budget,
      mix: settings.mix,
      maxSubjects: settings.maxSubjects,
      timer,
      dayBudget: uneven
        ? (slot) => {
            const date = dateForSlot(slot);
            return chosen[date] ?? budget - (reductions[date] ?? 0);
          }
        : undefined,
    },
  );
  return {
    ...result,
    incomplete,
    budget,
    days: result.days.map(({ slot, ...item }) => ({ ...item, date: dateForSlot(slot) })),
  };
}

export function place(
  days: SourceDay[],
  records: RecordRow[],
  settings: Availability,
  timer: PomodoroDurations,
  today: string,
  excluded = new Set<string>(),
) {
  const blocks: PlacedBlock[] = days.flatMap((day) => {
    const steps = day.blocks.flatMap((block) => block.steps);
    const fallback =
      day.minutes !== undefined && steps.every((step) => step.minutes === undefined) && steps.length
        ? day.minutes / steps.length
        : undefined;
    const doneDay = records.some(
      (item) => item.planId === day.planId && item.kind === 'day' && item.id === day.id && item.value === 'done',
    );
    const stored = Number(
      records.find((item) => item.planId === day.planId && item.kind === 'factor' && item.id === day.subject)?.value,
    );
    const factor = Number.isFinite(stored) && stored > 0 ? stored : 1;
    return day.blocks.flatMap((block) => {
      const open = block.steps.filter(
        (step) =>
          !doneDay &&
          !records.some(
            (item) =>
              item.planId === day.planId && item.kind === 'step' && item.id === step.id && item.value === 'done',
          ),
      );
      const legacyDoneAt = doneDay
        ? records.find((item) => item.planId === day.planId && item.kind === 'doneAt' && item.id === day.id)?.value
        : undefined;
      const plannedMinutes = (open.length ? open : block.steps).reduce(
        (sum, step) => sum + (step.minutes ?? fallback ?? timer.focusMinutes),
        0,
      );
      return [
        {
          id: block.id,
          key: `${day.planId}/${block.id}`,
          planId: day.planId,
          dayId: day.id,
          dayTitle: day.title,
          title: block.title,
          subject: `${day.planId}:${day.subject}`,
          minutes: Math.round(open.reduce((sum, step) => sum + (step.minutes ?? fallback ?? 0), 0) * factor),
          // Completed blocks keep their planned step duration so the calendar fold can still show a day's total.
          allocatedMinutes: open.length ? Math.round(plannedMinutes * factor) : plannedMinutes,
          missing: open.filter((step) => step.minutes === undefined && fallback === undefined).length,
          totalSteps: block.steps.length,
          openSteps: open.length,
          openNumbers: open.map((step) => block.steps.indexOf(step) + 1),
          completedAt: open.length
            ? null
            : (records
                .filter(
                  (item) =>
                    item.planId === day.planId &&
                    item.kind === 'stepAt' &&
                    block.steps.some((step) => step.id === item.id) &&
                    item.value,
                )
                .map((item) => item.value)
                .toSorted()
                .at(-1) ??
              legacyDoneAt ??
              null),
        },
      ];
    });
  });
  return {
    ...scheduleBlocks(blocks, settings, timer, today, excluded),
    blocks,
  };
}
