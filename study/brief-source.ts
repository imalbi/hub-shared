import type { BriefSourceCapability } from '../../apps/server/src/core/capabilities.ts';
import { addDays } from '../../apps/web/src/lib/day.ts';
import { minutesLabel } from './format-minutes.ts';

type Deadline = { planTitle: string; deadline: string | null };

type StudyRead = {
  days: { date: string; blocks: { subject: string; title: string; minutes?: number; allocatedMinutes?: number }[] }[];
  deadlines: Deadline[];
};

/** DD/MM from a `YYYY-MM-DD` string, never a Date: the brief speaks in the owner's local day. */
const ddmm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

const TITLES_MAX = 3;

export function createStudyBriefSource(read: () => StudyRead): BriefSourceCapability {
  return {
    items(day) {
      const { days, deadlines } = read();
      const through = addDays(day, 3);
      const inReach = (entry: Deadline): entry is Deadline & { deadline: string } =>
        entry.deadline !== null && entry.deadline >= day && entry.deadline <= through;
      const deadlineItems = deadlines
        .filter(inReach)
        .toSorted((a, b) => a.deadline.localeCompare(b.deadline))
        .map(({ planTitle, deadline }) => ({ text: `Scadenza ${planTitle} il ${ddmm(deadline)}`, time: null }));
      const blocks = days.find((entry) => entry.date === day)?.blocks ?? [];
      // One line per subject with its own total: the Brief keeps only a few items per source, so single blocks were cut
      // and the sum of what was left was wrong.
      const studyItems = [...Map.groupBy(blocks, (block) => block.subject)].map(([subject, own]) => {
        const minutes = own.reduce((sum, block) => sum + (block.allocatedMinutes ?? block.minutes ?? 0), 0);
        const facts = [
          own.length === 1 ? '1 blocco' : `${own.length} blocchi`,
          ...(minutes > 0 ? [minutesLabel(minutes)] : []),
        ];
        const titles = own.slice(0, TITLES_MAX).map((block) => block.title);
        const rest = own.length - titles.length;
        return {
          text: `Studio ${subject}: ${facts.join(', ')} (${titles.join(', ')}${rest > 0 ? ` e altri ${rest}` : ''})`,
          time: null,
        };
      });
      return [...deadlineItems, ...studyItems];
    },
  };
}
