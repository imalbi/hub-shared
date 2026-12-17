import { addDays } from '../../apps/web/src/lib/day.ts';

type Tick = { day: string; minutes: number };

export type Pace = {
  status: 'few-data' | 'ok';
  doneMinutes: number;
  plannedMinutes: number;
  perWeek: number;
  days: number;
};

/** The pace window: the 14 days up to and including today, ISO days compared as strings. */
const WINDOW_DAYS = 14;
/** The window spans two weeks, so a two-week total halves into a weekly pace. */
const WEEKS = 2;
const DAYS_PER_WEEK = 7;
/** Below three distinct days there is not enough history to call a pace. */
const MIN_OK_DAYS = 3;

export function paceOf({
  ticks,
  plannedWeeklyMinutes,
  today,
}: {
  ticks: Tick[];
  plannedWeeklyMinutes: number;
  today: string;
}): Pace {
  const first = addDays(today, -(WINDOW_DAYS - 1));
  const inWindow = ticks.filter((tick) => tick.day >= first && tick.day <= today);
  const doneMinutes = inWindow.reduce((total, tick) => total + tick.minutes, 0);
  const days = new Set(inWindow.map((tick) => tick.day)).size;
  const status = days >= MIN_OK_DAYS ? 'ok' : 'few-data';
  return {
    status,
    doneMinutes,
    plannedMinutes: plannedWeeklyMinutes * WEEKS,
    perWeek: status === 'ok' ? doneMinutes / WEEKS : 0,
    days,
  };
}

export function realisticEnd({
  openMinutes,
  perWeek,
  share,
  today,
}: {
  openMinutes: number;
  perWeek: number;
  share: number;
  today: string;
}): string | null {
  if (perWeek <= 0 || share <= 0) return null;
  if (openMinutes === 0) return today;
  return addDays(today, Math.ceil((openMinutes / (perWeek * share)) * DAYS_PER_WEEK));
}
