import type { TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { addDays } from '../../apps/web/src/lib/day.ts';
import { m } from './copy.ts';
import type { DayTimedReduction } from './placement-read.ts';

export type TodayPlacement = {
  today: string;
  days: readonly {
    date: string;
    blocks: readonly {
      key: string;
      title: string;
      openSteps: number;
      totalSteps: number;
    }[];
  }[];
  timedReductions: Readonly<Record<string, DayTimedReduction>>;
};

export function formatTodayReduction(reduction: DayTimedReduction | undefined): string | null {
  if (!reduction) return null;
  const minutes = Math.round(reduction.minutes);
  const [first, ...rest] = reduction.events;
  if (minutes <= 0 || !first) return null;
  if (!rest.length) return m.study_today_less_one({ minutes, title: first.title, start: first.start });
  return m.study_today_less_many({ minutes });
}

export function studyTodayLines(placement: TodayPlacement | undefined, day: TodayDay): TodayLine[] | null {
  if (!placement) return null;
  const target = placement.days.find(
    (item) => item.date === (day === 'today' ? placement.today : addDays(placement.today, 1)),
  );
  const block = target?.blocks.find((item) => item.openSteps > 0);
  const reduction = day === 'today' ? formatTodayReduction(placement.timedReductions[placement.today]) : null;
  if (!block) {
    if (!reduction) return null;
    return [
      {
        id: 'study-timed-reduction',
        chip: m.study_chip(),
        text: reduction,
        quiet: true,
        href: '/desk/studio',
      },
    ];
  }
  return [
    {
      id: `study-${block.key}`,
      chip: m.study_chip(),
      text: block.title,
      ...(reduction ? { muted: `· ${reduction}` } : {}),
      value:
        day === 'today'
          ? m.study_steps_done({ done: block.totalSteps - block.openSteps, total: block.totalSteps })
          : m.study_steps_total({ total: block.openSteps }),
      href: '/desk/studio',
    },
  ];
}
