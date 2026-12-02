import type { PomodoroDurations } from '../../apps/server/src/core/capabilities.ts';

type Block = { id: string; subject: string; minutes: number; missing: number };
type Options = { budget: number; maxSubjects: number; mix: Record<string, number>; timer: PomodoroDurations };

export function distribute<T extends Block>(blocks: readonly T[], options: Options) {
  const { budget, maxSubjects, mix, timer } = options;
  // An unestimated step takes one focus: free blocks would otherwise pile every open block onto one day.
  const cost = (block: Block) => block.minutes + block.missing * timer.focusMinutes;
  const active = blocks.filter((block) => (mix[block.subject] ?? 0) > 0);
  const incompatible = active.filter((block) => budget > 0 && cost(block) > budget);
  const blocked = new Set<string>();
  const pending = active.filter((block) => {
    if (budget > 0 && cost(block) > budget) blocked.add(block.subject);
    return !blocked.has(block.subject) && cost(block) <= budget;
  });
  const partial = active.some((block) => block.missing > 0);
  const days: { blocks: T[]; used: number; free: number }[] = [];
  const spent = new Map<string, number>();
  if (budget <= 0 || maxSubjects <= 0) return { days, incompatible, partial };
  while (pending.length) {
    const chosen: T[] = [];
    const subjects = new Set<string>();
    let used = 0;
    while (pending.length) {
      const gap =
        chosen.length === 0
          ? 0
          : timer.longBreakEvery > 0 && chosen.length % timer.longBreakEvery === 0
            ? timer.longBreakMinutes
            : timer.shortBreakMinutes;
      const firstPerSubject = pending.filter(
        (block, index) => pending.findIndex((other) => other.subject === block.subject) === index,
      );
      const fits = firstPerSubject.filter(
        (block) => (subjects.has(block.subject) || subjects.size < maxSubjects) && used + gap + cost(block) <= budget,
      );
      fits.sort((a, b) => (spent.get(a.subject) ?? 0) / mix[a.subject] - (spent.get(b.subject) ?? 0) / mix[b.subject]);
      const next = fits[0];
      if (!next) break;
      pending.splice(pending.indexOf(next), 1);
      chosen.push(next);
      subjects.add(next.subject);
      used += gap + cost(next);
      spent.set(next.subject, (spent.get(next.subject) ?? 0) + cost(next));
    }
    if (!chosen.length) break;
    const order = [...subjects];
    chosen.sort((a, b) => order.indexOf(a.subject) - order.indexOf(b.subject));
    days.push({ blocks: chosen, used, free: budget - used });
  }
  return { days, incompatible, partial };
}
