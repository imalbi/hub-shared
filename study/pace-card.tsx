import { ProgressBar } from '../../apps/web/src/components/progress-bar.tsx';
import { Readout } from '../../apps/web/src/components/readout.tsx';
import { m } from './copy.ts';
import { formatWeekdayShortDate } from './deadline-card.tsx';
import { minutesLabel } from './format-minutes.ts';
import type { StudyPlacement } from './use-study.ts';

type Pace = StudyPlacement['pace'];
type PacePlan = Pace['plans'][number];

const endLabel = (iso: string | null) => (iso ? formatWeekdayShortDate(iso) : m.study_pace_no_date());

/** "Fatto" figure, bar and note; the bar is left out when no weekly hours are set, so it never divides by zero. */
function DoneColumn({ pace, note, className }: { pace: Pace; note: boolean; className: string }) {
  const planned = pace.plannedMinutes > 0;
  return (
    <div className={`flex min-w-0 flex-col ${className}`}>
      {note && <span className="text-caps text-muted-foreground">{m.study_pace_done()}</span>}
      <Readout
        unit={
          planned
            ? note
              ? m.study_pace_of_planned({ hours: minutesLabel(pace.plannedMinutes) })
              : m.study_pace_of_planned_short({ hours: minutesLabel(pace.plannedMinutes) })
            : undefined
        }
      >
        {minutesLabel(pace.doneMinutes)}
      </Readout>
      {planned && (
        <ProgressBar value={pace.doneMinutes / pace.plannedMinutes} tone="muted" label={m.study_pace_bar()} />
      )}
      {note && <span className="text-caption text-muted-foreground">{m.study_pace_note()}</span>}
    </div>
  );
}

function EndColumn({ plan, named }: { plan: PacePlan; named: boolean }) {
  return (
    <div className="flex flex-col gap-3xs">
      <span className="text-caps text-muted-foreground">{m.study_pace_at_this_pace()}</span>
      <span className="text-title tabular-nums">{endLabel(plan.realisticEnd)}</span>
      <span className="text-caption text-muted-foreground">
        {named
          ? m.study_pace_plan_end_named({ plan: plan.planTitle, date: endLabel(plan.estimatedEnd) })
          : m.study_pace_plan_end({ date: endLabel(plan.estimatedEnd) })}
      </span>
    </div>
  );
}

/** The pace card of the Piano: what was done over 14 days, when the work ends at that pace, one line for an unreachable deadline. */
export function PaceCard({
  pace,
  deadlines,
  planId,
}: {
  pace: Pace;
  deadlines: StudyPlacement['deadlines'];
  planId: string | null;
}) {
  const plans = pace.plans.filter((plan) => !planId || plan.planId === planId);
  const lines = deadlines
    .filter((item) => !planId || item.planId === planId)
    .flatMap((item) =>
      item.unreachable?.hours.possible
        ? [
            (plans.length > 1 ? m.study_pace_deadline_named : m.study_pace_deadline)({
              plan: item.planTitle,
              needed: minutesLabel(item.unreachable.hours.neededHours * 60),
              done: minutesLabel(pace.perWeek),
            }),
          ]
        : [],
    );
  return (
    <section
      aria-label={m.study_pace_title()}
      // No data: plain lines, a box around one sentence is nesting for nothing.
      className={`flex flex-col gap-sm ${pace.status === 'ok' ? 'rounded-lg border border-border bg-surface p-md' : ''}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-md">
        <h3 className="text-title">{m.study_pace_title()}</h3>
        <span className="text-caption text-muted-foreground tabular-nums">{m.study_pace_window()}</span>
      </div>
      {pace.status === 'ok' ? (
        <>
          <div className="flex flex-wrap items-start gap-xl border-t border-dashed border-border pt-sm">
            <DoneColumn pace={pace} note className="w-1/3 min-w-number-field gap-xs" />
            {plans.map((plan) => (
              <EndColumn key={plan.planId} plan={plan} named={plans.length > 1} />
            ))}
          </div>
          {pace.perWeek > 0 &&
            lines.map((line) => (
              <p key={line} className="border-t border-dashed border-border pt-sm text-body">
                {line}
              </p>
            ))}
        </>
      ) : (
        <p className="text-body text-muted-foreground">{m.study_pace_few()}</p>
      )}
    </section>
  );
}

/** The widget's compact version: figure, bar and the two dates of one plan, or the one-line empty state. */
export function PaceCompact({ pace, planId }: { pace: Pace; planId: string }) {
  if (pace.status !== 'ok') return <p className="text-body text-muted-foreground">{m.study_pace_few()}</p>;
  const plan = pace.plans.find((item) => item.planId === planId) ?? pace.plans[0];
  return (
    <div className="flex min-w-0 flex-col gap-3xs">
      <DoneColumn pace={pace} note={false} className="w-full gap-3xs" />
      {plan && (
        <div className="flex flex-col gap-3xs">
          <span className="text-caption text-muted-foreground">
            {m.study_pace_at_this_pace()}: {endLabel(plan.realisticEnd)}
          </span>
          <span className="text-caption text-muted-foreground">
            {m.study_pace_plan_end({ date: endLabel(plan.estimatedEnd) })}
          </span>
        </div>
      )}
    </div>
  );
}
