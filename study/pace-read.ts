type SourceStep = { id: string; minutes?: number };
type SourceDay = {
  planId: string;
  minutes?: number;
  blocks: { steps: SourceStep[] }[];
};
type RecordRow = { planId: string; kind: string; id: string; value: string };

/**
 * The estimate `place()` gives a step: the step's own minutes, else the day's minutes shared
 * across its steps when none has any, else the caller's default.
 */
export function stepEstimate({
  day,
  steps,
  step,
  defaultMinutes,
}: {
  day: { minutes?: number };
  steps: readonly { minutes?: number }[];
  step: { minutes?: number };
  defaultMinutes: number;
}) {
  const shared =
    day.minutes !== undefined && steps.every((item) => item.minutes === undefined) && steps.length
      ? day.minutes / steps.length
      : undefined;
  return step.minutes ?? shared ?? defaultMinutes;
}

/**
 * One tick per ticked step, on the local day it was ticked, worth the step's estimate.
 * A cleared tick (empty value) is skipped.
 */
export function stepTicks({
  source,
  records,
  defaultMinutes,
  dayOf,
}: {
  source: readonly SourceDay[];
  records: readonly RecordRow[];
  defaultMinutes: number;
  dayOf: (date: Date) => string;
}) {
  return source.flatMap((day) => {
    const steps = day.blocks.flatMap((block) => block.steps);
    return steps.flatMap((step) => {
      const tick = records.find(
        (item) => item.planId === day.planId && item.kind === 'stepAt' && item.id === step.id && item.value,
      );
      const at = tick ? new Date(tick.value) : null;
      if (!at || Number.isNaN(at.getTime())) return [];
      return [{ day: dayOf(at), minutes: stepEstimate({ day, steps, step, defaultMinutes }) }];
    });
  });
}
