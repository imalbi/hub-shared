import type { BriefSourceCapability } from '../../apps/server/src/core/capabilities.ts';
import { addDays } from '../../apps/web/src/lib/day.ts';

type Deadline = { planTitle: string; deadline: string | null };

type StudyRead = {
  days: { date: string; blocks: { subject: string; title: string; minutes?: number; allocatedMinutes?: number }[] }[];
  deadlines: Deadline[];
};

/** DD/MM from a `YYYY-MM-DD` string, never a Date: the brief speaks in the owner's local day. */
const ddmm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;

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
      const studyItems = blocks.map((block) => {
        const minutes = block.allocatedMinutes ?? block.minutes ?? 0;
        return {
          text: minutes > 0 ? `Studio: ${block.title} (${minutes} min)` : `Studio: ${block.title}`,
          time: null,
        };
      });
      return [...deadlineItems, ...studyItems];
    },
  };
}
