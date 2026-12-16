import { useQuery } from '@tanstack/react-query';
import type { TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { studyTodayLines } from './today-line-format.ts';
import { useStudyTRPC, placementOptions } from './use-study.ts';

export { formatTodayReduction, studyTodayLines } from './today-line-format.ts';

/**
 * Oggi's Studio line (step 66): the current day "G3 · <title>" with "N di M passi", tomorrow the next day still to do
 * with "M passi". Nothing without an active plan. Reads the queries the Oggi tab already reads; no new one.
 */
export function useStudyTodayLines(day: TodayDay): TodayLine[] | null {
  const trpc = useStudyTRPC();
  const placement = useQuery(placementOptions(trpc)).data;
  return studyTodayLines(placement, day);
}

export function useStudyDaySummary() {
  return useStudyTodayLines('today')?.[0]?.value ?? null;
}
