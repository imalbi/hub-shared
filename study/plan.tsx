import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { ComputedBlockRow } from './computed-block.tsx';
import { m } from './copy.ts';
import { minutesLabel } from './format-minutes.ts';
import { studySubjects, subjectShade, useStudyTRPC, type StudyDay, type StudySubject } from './use-study.ts';

export function StudyPlan() {
  const trpc = useStudyTRPC();
  const [subject, setSubject] = useState('');
  const [unfinished, setUnfinished] = useState(false);
  const placement = useQuery(trpc.placement.queryOptions());
  const active = useQuery(trpc.active.queryOptions());
  const index = useQuery(trpc.index.queryOptions());
  const progress = useQuery(trpc.progress.queryOptions());
  if (placement.isError || active.isError || index.isError || progress.isError)
    return <p role="alert">{m.study_error()}</p>;
  if (!placement.data || !active.data || index.data === undefined || !progress.data)
    return (
      <Panel title={m.study_plan()}>
        <LoadingSkeleton rows={3} label={m.tile_loading()} />
      </Panel>
    );
  if (!index.data || !active.data.length) return <EmptyState title={m.study_no_plan()} />;
  const data = placement.data;
  const currentIndex = index.data;
  const subjects = studySubjects(active.data);
  const visible = (block: (typeof data.blocks)[number]) =>
    (!subject || block.subject === subject) && (!unfinished || block.openSteps > 0);
  const strip = currentIndex.days.filter((day) => (!subject || day.subject === subject) && (!unfinished || !day.done));
  return (
    <div className="flex flex-col gap-lg">
      <Panel title={`${m.study_plan()} · ${active.data.map((header) => header.title).join(', ')}`}>
        <div className="flex flex-wrap items-center gap-sm">
          <fieldset className="flex flex-wrap items-center gap-sm">
            <legend className="sr-only">{m.study_subjects()}</legend>
            {[{ key: '', label: m.study_all() }, ...subjects].map((item) => (
              <Toggle
                key={item.key}
                label={item.label}
                pressed={subject === item.key}
                onChange={() => setSubject(item.key)}
              />
            ))}
          </fieldset>
          <Toggle label={m.study_unfinished()} pressed={unfinished} onChange={setUnfinished} />
        </div>
        {strip.length > 0 && (
          <div data-plan-strip>
            <DayStrip days={strip} subjects={subjects} currentId={currentIndex.current ?? undefined} />
          </div>
        )}
        {data.incomplete && <p>{m.study_availability_missing()}</p>}
        {data.partial && <p>{m.study_estimate_missing()}</p>}
        {data.incompatible.map((block) => (
          <p key={block.key}>
            {block.title} · {m.study_split()}
          </p>
        ))}
      </Panel>
      <Panel title={m.study_computed_days()}>
        {data.days.map((day) => (
          <section key={day.date} className="border-t border-dashed border-border py-md">
            <h3 className="text-title">
              {new Date(`${day.date}T12:00:00`).toLocaleDateString('it-IT', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              })}
            </h3>
            <p className="text-caption text-muted-foreground">
              {minutesLabel(day.used)} · {m.study_free({ minutes: day.free })}
            </p>
            <ul>
              {day.blocks.filter(visible).map((block) => (
                <ComputedBlockRow
                  key={block.key}
                  block={block}
                  headers={active.data}
                  index={currentIndex}
                  records={progress.data}
                />
              ))}
            </ul>
          </section>
        ))}
      </Panel>
      {data.blocks.some(
        (block) => block.openSteps === 0 && !data.days.some((day) => day.blocks.some((item) => item.key === block.key)),
      ) && (
        <Panel title={m.study_backlog_done()}>
          <ul>
            {data.blocks
              .filter(
                (block) =>
                  visible(block) &&
                  block.openSteps === 0 &&
                  !data.days.some((day) => day.blocks.some((item) => item.key === block.key)),
              )
              .map((block) => (
                <ComputedBlockRow
                  key={block.key}
                  block={block}
                  headers={active.data}
                  index={currentIndex}
                  records={progress.data}
                />
              ))}
          </ul>
        </Panel>
      )}
    </div>
  );
}

function Toggle({ label, pressed, onChange }: { label: string; pressed: boolean; onChange: (value: boolean) => void }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={() => onChange(!pressed)}
      className="h-touch cursor-pointer rounded-full border border-border px-md text-label text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none aria-pressed:border-accent aria-pressed:bg-accent/15 aria-pressed:text-accent"
    >
      {label}
    </button>
  );
}

/** Every visible day as one cell in study order: subject shade, done in the accent, the current day ringed. */
function DayStrip({ days, subjects, currentId }: { days: StudyDay[]; subjects: StudySubject[]; currentId?: string }) {
  const first = days[0]?.g;
  const last = days.at(-1)?.g;
  return (
    <div className="flex flex-col gap-xs">
      <div aria-hidden="true" className="flex h-2xl gap-px">
        {days.map((day) => (
          <span
            key={day.key}
            className={`min-w-0 flex-1 rounded-sm ${day.done ? 'bg-accent' : subjectShade(subjects, day.subject)} ${day.key === currentId ? 'ring-2 ring-accent ring-inset' : ''}`}
          />
        ))}
      </div>
      <div className="flex items-center justify-between gap-md text-caption text-muted-foreground tabular-nums">
        <span>{first ? `G${first}` : ''}</span>
        <span className="flex flex-wrap items-center gap-lg">
          {subjects.map((item) => (
            <span key={item.key} className="flex items-center gap-xs">
              <span aria-hidden="true" className={`size-icon-sm rounded-sm ${subjectShade(subjects, item.key)}`} />
              {item.label}
            </span>
          ))}
          <span className="flex items-center gap-xs">
            <span aria-hidden="true" className="size-icon-sm rounded-sm bg-accent" />
            {m.study_done()}
          </span>
        </span>
        <span>{last ? `G${last}` : ''}</span>
      </div>
    </div>
  );
}
