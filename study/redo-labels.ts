import { m } from './copy.ts';
import { minutesLabel } from './format-minutes.ts';

/** "passo 2", "passi 2-4", "passi 2, 4": which steps of a block a row is about. */
export function stepNumbers(numbers: readonly number[]) {
  const [first] = numbers;
  const last = numbers.at(-1);
  if (first === undefined || last === undefined) return '';
  if (numbers.length === 1) return `passo ${first}`;
  return last - first === numbers.length - 1 ? `passi ${first}-${last}` : `passi ${numbers.join(', ')}`;
}

/** The done part of a block, then the open one; a block that is all done or all open needs no numbers. */
export function rowTitle(
  block: { title: string; totalSteps: number; openNumbers: readonly number[] },
  part: 'done' | 'open',
) {
  const open = new Set(block.openNumbers);
  if (open.size === 0 || open.size === block.totalSteps) return block.title;
  const done = Array.from({ length: block.totalSteps }, (_, index) => index + 1).filter((number) => !open.has(number));
  return `${block.title}, ${stepNumbers(part === 'done' ? done : block.openNumbers)}`;
}

const at = (iso: string) => new Date(`${iso}T12:00:00`);
export const weekdayDate = (iso: string) => at(iso).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' });
/** "29 gennaio", "1° febbraio". */
export const monthDate = (iso: string) => {
  const text = at(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'long' });
  return at(iso).getDate() === 1 ? text.replace(/^1/u, '1°') : text;
};
/** Italian elides before 8 and 11: "l'8 marzo", "dall'11 marzo". */
export function dated(word: 'il' | 'dal' | 'al', iso: string) {
  const day = at(iso).getDate();
  const elided = { il: "l'", dal: "dall'", al: "all'" }[word];
  return day === 8 || day === 11 ? `${elided}${monthDate(iso)}` : `${word} ${monthDate(iso)}`;
}

type Plan = {
  planId: string;
  title: string;
  deadline: string | null;
  endBefore: string | null;
  endAfter: string | null;
  lateBefore: number;
  lateAfter: number;
};

/** What happens to the deadlines, as facts with a number. */
export function deadlineFacts(plans: readonly Plan[]): { key: string; title: string; text: string }[] {
  const later = plans.filter((plan) => plan.deadline !== null && plan.lateAfter > plan.lateBefore);
  if (later.length)
    return later.map((plan) => ({
      key: plan.planId,
      title: m.study_redo_late({ plan: plan.title, minutes: minutesLabel(plan.lateAfter) }),
      text: [
        plan.deadline && m.study_redo_deadline({ date: dated('il', plan.deadline) }),
        endText(plan.endBefore, plan.endAfter),
      ]
        .filter(Boolean)
        .join(' '),
    }));
  const withDeadline = plans.flatMap((plan) => (plan.deadline ? [`${plan.title} ${monthDate(plan.deadline)}`] : []));
  if (withDeadline.length)
    return [{ key: 'same', title: m.study_redo_deadlines_same(), text: `${withDeadline.join(', ')}.` }];
  const last = (dates: (string | null)[]) =>
    dates
      .filter((date) => date !== null)
      .toSorted()
      .at(-1) ?? null;
  return [
    {
      key: 'none',
      title: m.study_redo_no_deadline(),
      text: endText(last(plans.map((plan) => plan.endBefore)), last(plans.map((plan) => plan.endAfter))),
    },
  ];
}

function endText(before: string | null, after: string | null) {
  if (!after) return '';
  return before && before !== after
    ? m.study_redo_end_moves({ from: dated('dal', before), to: dated('al', after) })
    : m.study_redo_end_same({ date: dated('il', after) });
}

export const hoursLabel = (minutes: number) =>
  minutes === 60 ? '1 ora' : minutes > 0 && minutes % 60 === 0 ? `${minutes / 60} ore` : minutesLabel(minutes);

/** "Oggi 1 ora. 2 blocchi passati a venerdì 15." */
export function redoReceipt(
  minutes: number,
  redo: { moved: readonly string[]; dates: readonly string[]; added: number },
) {
  const time = minutes === 0 ? m.study_redo_receipt_none() : m.study_redo_receipt_time({ time: hoursLabel(minutes) });
  const [date] = redo.dates;
  const blocks =
    redo.moved.length > 0
      ? m.study_redo_receipt_moved({
          count: redo.moved.length,
          to: redo.dates.length === 1 && date ? `a ${weekdayDate(date)}` : 'ai prossimi giorni',
        })
      : redo.added > 0
        ? m.study_redo_receipt_added({ count: redo.added })
        : '';
  return [time, blocks].filter(Boolean).join(' ');
}
