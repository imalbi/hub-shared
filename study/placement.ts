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
};

function nextDate(date: string, weekdays: number[]) {
  const value = new Date(`${date}T12:00:00Z`);
  while (!weekdays.includes(value.getUTCDay())) value.setUTCDate(value.getUTCDate() + 1);
  return value.toISOString().slice(0, 10);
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
  completedAt: string | null;
};

export function scheduleBlocks<
  T extends { key: string; id: string; subject: string; minutes: number; missing: number; openSteps: number },
>(blocks: readonly T[], settings: Availability, timer: PomodoroDurations, today: string, excluded = new Set<string>()) {
  const incomplete = !settings.hours || !settings.weekdays.length;
  const budget = incomplete ? 0 : ((settings.hours ?? 0) * 60) / settings.weekdays.length;
  const result = distribute(
    blocks.filter((block) => block.openSteps > 0 && !excluded.has(block.key)),
    { budget, mix: settings.mix, maxSubjects: settings.maxSubjects, timer },
  );
  let date = today;
  return {
    ...result,
    incomplete,
    budget,
    days: result.days.map((item) => {
      date = nextDate(date, settings.weekdays);
      const placed = { ...item, date };
      date = followingDate(date);
      return placed;
    }),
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
      return [
        {
          id: block.id,
          key: `${day.planId}/${block.id}`,
          planId: day.planId,
          dayId: day.id,
          dayTitle: day.title,
          title: block.title,
          subject: `${day.planId}:${day.subject}`,
          minutes: open.reduce((sum, step) => sum + (step.minutes ?? fallback ?? 0), 0),
          allocatedMinutes: open.reduce((sum, step) => sum + (step.minutes ?? fallback ?? timer.focusMinutes), 0),
          missing: open.filter((step) => step.minutes === undefined && fallback === undefined).length,
          totalSteps: block.steps.length,
          openSteps: open.length,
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
