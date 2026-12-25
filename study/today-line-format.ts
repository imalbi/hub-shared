import type { TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { addDays } from '../../apps/web/src/lib/day.ts';
import { m } from './copy.ts';
import type { DayTimedReduction } from './placement-read.ts';
import { hoursLabel } from './redo-labels.ts';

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
    used?: number;
  }[];
  timedReductions: Readonly<Record<string, DayTimedReduction>>;
  tomorrow?: { date: string; minutes: number | null; studies: boolean } | null;
};

const TOMORROW_HREF = '/desk/studio?day=tomorrow';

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
  if (day === 'tomorrow' && placement.tomorrow?.studies && placement.tomorrow.minutes === 0)
    return [{ id: 'study-tomorrow-none', chip: m.study_chip(), text: m.study_tomorrow_none(), href: TOMORROW_HREF }];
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
  const line = { id: `study-${block.key}`, text: block.title };
  if (day === 'tomorrow') {
    const count = target?.blocks.filter((item) => item.openSteps > 0).length ?? 0;
    const chip = m.study_tomorrow_chip({ count, time: hoursLabel(Math.round(target?.used ?? 0)) });
    return [{ ...line, chip, href: TOMORROW_HREF }];
  }
  return [
    {
      ...line,
      chip: m.study_chip(),
      ...(reduction ? { muted: `· ${reduction}` } : {}),
      value: m.study_steps_done({ done: block.totalSteps - block.openSteps, total: block.totalSteps }),
      href: '/desk/studio',
    },
  ];
}
