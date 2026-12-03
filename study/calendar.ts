import { useQuery } from '@tanstack/react-query';
import type { CalendarItem } from '../../apps/web/src/lib/module-ui.ts';
import { m } from './copy.ts';
import { computedCalendarItems } from './calendar-days.ts';
import { studySubjects, useStudyTRPC, placementOptions } from './use-study.ts';

/** Studio days for the Calendario page: done ones on their day, open ones sliding from today. */
export function useStudyCalendarItems(range: { from: string; to: string }): CalendarItem[] | undefined {
  const trpc = useStudyTRPC();
  const placement = useQuery(placementOptions(trpc)).data;
  const headers = useQuery(trpc.active.queryOptions()).data;
  if (placement === undefined || headers === undefined) return undefined;
  const subjects = studySubjects(headers);
  return computedCalendarItems(placement, range, {
    open: m.calendar_kind_study(),
    done: m.calendar_study_done(),
    subject: (key) => subjects.find((subject) => subject.key === key)?.label,
  });
}
