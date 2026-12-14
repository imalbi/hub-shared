import type { CalendarItem } from '../../apps/web/src/lib/module-ui.ts';
import { copy } from './copy.ts';

type Answer = {
  deadlines: { id: number; day: string; ask: string; sender: string }[];
};

/** Open deadlines as items of the Calendario page; interviews are calendar events of their own. */
export function calendarItemsOf(answer: Answer): CalendarItem[] {
  return answer.deadlines.map((due): CalendarItem => ({
    id: `lavoro-deadline-${due.id}`,
    day: due.day,
    title: due.ask,
    kind: 'work',
    label: copy.calendar.deadline,
    origin: copy.calendar.from(due.sender),
    href: '/desk',
  }));
}
