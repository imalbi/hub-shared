import { stepEstimate } from './pace-read.ts';

type SourceDay = {
  planId: string;
  id: string;
  subject: string;
  minutes?: number;
  blocks: { id: string; steps: { id: string; minutes?: number }[] }[];
};
type RecordRow = { planId: string; kind: string; id: string; value: string };

/**
 * One measure per ticked step that has focus minutes, as input for `factorOf`: the step's
 * estimate against what the tagged focuses actually spent on it. Unticked steps, cleared ticks
 * and steps without measured minutes count for nothing, as in `stepTicks`.
 */
export function measuredSteps({
  source,
  records,
  minutes,
  defaultMinutes,
}: {
  source: readonly SourceDay[];
  records: readonly RecordRow[];
  minutes: Record<string, number>;
  defaultMinutes: number;
}) {
  return source.flatMap((day) => {
    const steps = day.blocks.flatMap((block) => block.steps);
    return day.blocks.flatMap((block) =>
      block.steps.flatMap((step) => {
        const ticked = records.some(
          (item) => item.planId === day.planId && item.kind === 'stepAt' && item.id === step.id && item.value,
        );
        const measured = minutes[`study/${day.planId}/${day.id}/${block.id}/${step.id}`] ?? 0;
        if (!ticked || !(measured > 0)) return [];
        return [
          {
            subject: `${day.planId}:${day.subject}`,
            estimate: stepEstimate({ day, steps, step, defaultMinutes }),
            measured,
          },
        ];
      }),
    );
  });
}
