import { useQuery } from '@tanstack/react-query';
import type { TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { m } from './copy.ts';
import { useStudyTRPC, placementOptions } from './use-study.ts';
import { addDays } from '../../apps/web/src/lib/day.ts';

/**
 * Oggi's Studio line (step 66): the current day "G3 · <title>" with "N di M passi", tomorrow the next day still to do
 * with "M passi". Nothing without an active plan. Reads the queries the Oggi tab already reads; no new one.
 */
export function useStudyTodayLines(day: TodayDay): TodayLine[] | null {
  const trpc = useStudyTRPC();
  const placement = useQuery(placementOptions(trpc)).data;
  const target = placement?.days.find(
    (item) => item.date === (day === 'today' ? placement.today : addDays(placement.today, 1)),
  );
  const block = target?.blocks.find((item) => item.openSteps > 0);
  if (!block) return null;
  return [
    {
      id: `study-${block.key}`,
      chip: m.study_chip(),
      text: block.title,
      value:
        day === 'today'
          ? m.study_steps_done({ done: block.totalSteps - block.openSteps, total: block.totalSteps })
          : m.study_steps_total({ total: block.openSteps }),
      href: '/desk/studio',
    },
  ];
}

export function useStudyDaySummary() {
  return useStudyTodayLines('today')?.[0]?.value ?? null;
}
