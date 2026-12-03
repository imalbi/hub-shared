import type { CalendarItem } from '../../apps/web/src/lib/module-ui.ts';
import { addDays, localDay } from '../../apps/web/src/lib/day.ts';
import { minutesLabel } from './format-minutes.ts';

type Day = { key: string; title: string; subject: string; done: boolean; doneAt: string | null };
type Copy = { open: string; done: string; subject: (key: string) => string | undefined };

type ComputedBlock = {
  key: string;
  title: string;
  subject: string;
  openSteps: number;
  minutes?: number;
  allocatedMinutes?: number;
};

const blockMinutes = (block: ComputedBlock) => block.allocatedMinutes ?? block.minutes ?? 0;

function formatFoldedTitle(prefix: string, origin: string | undefined, minutes: number) {
  const detail = [origin, minutes > 0 ? minutesLabel(minutes) : null].filter(Boolean).join(', ');
  return detail ? `${prefix}: ${detail}` : prefix;
}

export function computedCalendarItems(
  placement: {
    days: { date: string; blocks: ComputedBlock[] }[];
    blocks: (ComputedBlock & { completedAt: string | null })[];
    settings?: { daysOff?: readonly string[] };
  },
  range: { from: string; to: string },
  copy: Copy,
): CalendarItem[] {
  const daysOff = new Set(placement.settings?.daysOff ?? []);
  const groups = new Map<string, { day: string; subject: string; minutes: number; hasOpen: boolean }>();
  const add = (day: string, block: ComputedBlock, open: boolean) => {
    if (day < range.from || day > range.to) return;
    const key = `${day}\0${block.subject}`;
    const group = groups.get(key) ?? { day, subject: block.subject, minutes: 0, hasOpen: false };
    group.minutes += blockMinutes(block);
    if (open) group.hasOpen = true;
    groups.set(key, group);
  };
  for (const block of placement.blocks) {
    if (block.openSteps === 0 && block.completedAt) add(localDay(new Date(block.completedAt)), block, false);
  }
  for (const day of placement.days) {
    if (daysOff.has(day.date)) continue;
    for (const block of day.blocks) {
      if (block.openSteps > 0) add(day.date, block, true);
    }
  }
  return [...groups.values()].map(({ day, subject, minutes, hasOpen }) => {
    const origin = copy.subject(subject);
    return {
      id: `study-${day}-${subject}`,
      day,
      title: formatFoldedTitle(copy.open, origin, minutes),
      kind: 'study',
      label: hasOpen ? copy.open : copy.done,
      ...(origin ? { origin } : {}),
      href: '/desk/studio',
    };
  });
}

/**
 * Study days on the calendar (owner, 2026-11-15): a done day stays on the day it was done; open days have no date,
 * so they slide one a day from today (from tomorrow once a day is done today), the current one first, in plan order.
 */
export function studyCalendarItems(
  index: { current: string | null; days: readonly Day[]; hiddenDays: readonly Day[] },
  today: string,
  range: { from: string; to: string },
  copy: Copy,
): CalendarItem[] {
  const item = (day: Day, on: string, label: string): CalendarItem => {
    const origin = copy.subject(day.subject);
    return {
      id: `study-${day.key}`,
      day: on,
      title: day.title,
      kind: 'study',
      label,
      ...(origin ? { origin } : {}),
      href: '/desk/studio',
    };
  };
  const done = [...index.days, ...index.hiddenDays].flatMap((day) =>
    day.done && day.doneAt ? [{ day, on: localDay(new Date(day.doneAt)) }] : [],
  );
  const open = index.days.filter((day) => !day.done);
  const current = open.find((day) => day.key === index.current);
  const queue = current ? [current, ...open.filter((day) => day !== current)] : open;
  const start = done.some(({ on }) => on === today) ? addDays(today, 1) : today;
  return [
    ...done.filter(({ on }) => on >= range.from && on <= range.to).map(({ day, on }) => item(day, on, copy.done)),
    ...queue
      .map((day, index_) => ({ day, on: addDays(start, index_) }))
      .filter(({ on }) => on >= range.from && on <= range.to)
      .map(({ day, on }) => item(day, on, copy.open)),
  ];
}
