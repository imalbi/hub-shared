import { ButtonGroup } from '../../apps/web/src/components/ui/button-group.tsx';
import { TogglePills } from '../../apps/web/src/components/ui/toggle-pills.tsx';
import { ArrowCounterClockwiseIcon, PauseIcon } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { ComputedBlockRow } from './computed-block.tsx';
import { m } from './copy.ts';
import { FactorCard } from './factor-card.tsx';
import { PaceCard } from './pace-card.tsx';
import { DeadlineForm, DeadlinePill, DeadlineStatusCard } from './deadline-card.tsx';
import { minutesLabel } from './format-minutes.ts';
import {
  studySubjects,
  subjectShade,
  useStudyTRPC,
  type StudyDay,
  type StudySubject,
  placementOptions,
} from './use-study.ts';

const WEEKDAY_SHORT = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

function formatWeekdays(weekdays: number[]) {
  const chosen = new Set(weekdays);
  return WEEKDAY_ORDER.filter((day) => chosen.has(day))
    .map((day) => WEEKDAY_SHORT[day])
    .join(', ');
}

export function StudyPlan() {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const [subject, setSubject] = useState('');
  const [unfinished, setUnfinished] = useState(false);
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const placement = useQuery({ ...placementOptions(trpc), meta: { inlineError: true } });
  const active = useQuery(trpc.active.queryOptions(undefined, { meta: { inlineError: true } }));
  const index = useQuery(trpc.index.queryOptions(undefined, { meta: { inlineError: true } }));
  const progress = useQuery(trpc.progress.queryOptions(undefined, { meta: { inlineError: true } }));
  const setDayOff = useMutation(
    trpc.setDayOff.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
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
  const subjectOptions = [{ key: '', label: m.study_all() }, ...subjects];
  const selectedSubject = subjects.find((item) => item.key === subject);
  const focusedPlanId = selectedSubject?.planId ?? (active.data.length === 1 ? active.data[0].id : null);
  const focusedPlan = focusedPlanId ? active.data.find((header) => header.id === focusedPlanId) : null;
  const focusedDeadline = focusedPlanId ? data.deadlines.find((item) => item.planId === focusedPlanId) : undefined;
  const defaultEditorPlan =
    focusedDeadline ??
    data.deadlines.find((item) => item.planId === selectedPlanId) ??
    data.deadlines.find((item) => item.deadline !== null) ??
    data.deadlines[0];
  const visibleCards = data.incomplete
    ? focusedDeadline
      ? [focusedDeadline]
      : data.deadlines.slice(0, 1)
    : focusedDeadline
      ? focusedDeadline.status === 'none'
        ? []
        : [focusedDeadline]
      : data.deadlines.filter((item) => item.status !== 'none');
  const hasPartialCard = visibleCards.some((item) => item.status === 'partial');
  const hasUnreachableCard = visibleCards.some((item) => item.status === 'unreachable');
  const panelTitle = focusedPlan
    ? `${m.study_plan()} · ${focusedPlan.title}`
    : `${m.study_plan()} · ${active.data.map((header) => header.title).join(', ')}`;
  const otherTitles = focusedPlan
    ? active.data.filter((header) => header.id !== focusedPlan.id).map((header) => header.title)
    : [];
  const subtitleParts = [
    focusedDeadline && !focusedDeadline.deadline && otherTitles.length > 0 && m.study_deadline_none_sub(),
    otherTitles.length > 0 && m.study_deadline_shared_budget({ others: otherTitles.join(', ') }),
  ].filter(Boolean);
  const panelSubtitle = subtitleParts.length ? subtitleParts.join(' · ') : null;
  const visible = (block: (typeof data.blocks)[number]) =>
    (!subject || block.subject === subject) && (!unfinished || block.openSteps > 0);
  const strip = currentIndex.days.filter((day) => (!subject || day.subject === subject) && (!unfinished || !day.done));
  const daysOffCount = data.settings.daysOff.length;
  const paceParts =
    !data.incomplete && data.settings.hours !== null && data.settings.weekdays.length > 0
      ? [
          m.study_computed_days_pace({
            hours: minutesLabel(data.settings.hours * 60),
            days: formatWeekdays(data.settings.weekdays),
            daysOff: daysOffCount > 0 ? m.study_days_off_count({ count: daysOffCount }) : null,
            daily: minutesLabel((data.settings.hours * 60) / data.settings.weekdays.length),
          }),
          data.deadlines.length > 1 &&
            data.deadlines.map((entry) => `${entry.planTitle} ${entry.planShare}%`).join(', '),
        ].filter(Boolean)
      : [];
  type TimelineEntry = { kind: 'study'; date: string; day: (typeof data.days)[number] } | { kind: 'off'; date: string };
  const studyDates = new Set(data.days.map((day) => day.date));
  const timeline: TimelineEntry[] = [
    ...data.days.map((day): TimelineEntry => ({ kind: 'study', date: day.date, day })),
    ...data.settings.daysOff
      .filter((date) => !studyDates.has(date))
      .map((date): TimelineEntry => ({ kind: 'off', date })),
  ].toSorted((a, b) => a.date.localeCompare(b.date));
  const openBlocks = data.blocks.filter((block) => block.openSteps > 0 && visible(block));

  const deadlinePill = defaultEditorPlan && (
    <DeadlinePill
      target={defaultEditorPlan}
      showPlanName={!focusedPlan && active.data.length > 1}
      expanded={deadlineOpen}
      onToggle={() => {
        setSelectedPlanId(defaultEditorPlan.planId);
        setDeadlineOpen((open) => !open);
      }}
    />
  );

  return (
    <div className="flex flex-col gap-lg">
      <Panel
        title={panelTitle}
        subtitle={panelSubtitle ? <span className="text-caption">{panelSubtitle}</span> : undefined}
        className={hasUnreachableCard ? 'gap-md' : ''}
        action={narrow ? undefined : deadlinePill}
      >
        {/* The phone has no room for it beside the title. */}
        {narrow && deadlinePill && <div className="self-start">{deadlinePill}</div>}
        {defaultEditorPlan && (
          <DeadlineForm
            open={deadlineOpen}
            deadlines={data.deadlines}
            selectedPlanId={focusedPlanId ?? defaultEditorPlan.planId}
            allowPlanSwitch={!focusedPlanId && data.deadlines.length > 1}
            onSelectPlan={setSelectedPlanId}
            onClose={() => setDeadlineOpen(false)}
          />
        )}
        {visibleCards.map((card) => (
          <DeadlineStatusCard
            key={card.planId}
            item={card}
            allDeadlines={data.deadlines}
            placement={data}
            onOpenEditor={(planId) => {
              setSelectedPlanId(planId);
              setDeadlineOpen(true);
            }}
          />
        ))}
        <PaceCard pace={data.pace} deadlines={data.deadlines} planId={focusedPlanId} />
        <FactorCard factors={data.factors} planId={focusedPlanId} />
        <div className="flex flex-wrap items-center gap-sm">
          {narrow ? (
            <PillSelect
              size="md"
              label={m.study_subjects()}
              options={subjectOptions.map((item) => ({ value: item.key, label: item.label }))}
              value={subject}
              onValueChange={setSubject}
            />
          ) : (
            <ButtonGroup
              label={m.study_subjects()}
              collapseLabels={false}
              items={subjectOptions.map((item) => ({
                id: item.key,
                label: item.label,
                active: subject === item.key,
                onClick: () => setSubject(item.key),
              }))}
            />
          )}
          <TogglePills
            label={m.study_unfinished()}
            options={[{ id: 'unfinished', label: m.study_unfinished() }]}
            value={unfinished ? ['unfinished'] : []}
            onValueChange={(next) => setUnfinished(next.length > 0)}
          />
        </div>
        {!data.incomplete && strip.length > 0 && (
          <div data-plan-strip>
            <DayStrip days={strip} subjects={subjects} currentId={currentIndex.current ?? undefined} />
          </div>
        )}
        {!data.incomplete && data.partial && !hasPartialCard && <p>{m.study_estimate_missing()}</p>}
        {!data.incomplete &&
          !hasPartialCard &&
          data.incompatible.map((block) => (
            <p key={block.key}>
              {block.title} · {m.study_split()}
            </p>
          ))}
      </Panel>
      <div id="passi-da-stimare">
        {data.incomplete ? (
          <Panel
            title={m.study_next_blocks()}
            subtitle={
              <span className="text-caption">
                {data.settings.weekdays.length === 0
                  ? m.study_next_blocks_empty_weekdays()
                  : m.study_next_blocks_empty_hours()}
              </span>
            }
          >
            <ul>
              {openBlocks.map((block) => (
                <ComputedBlockRow key={block.key} block={block} headers={active.data} records={progress.data} />
              ))}
            </ul>
            <p className="text-caption text-muted-foreground">{m.study_next_blocks_hint()}</p>
          </Panel>
        ) : (
          <Panel
            title={m.study_computed_days()}
            subtitle={paceParts.length ? <span className="text-caption">{paceParts.join(' · ')}</span> : undefined}
          >
            {timeline.map((entry) => {
              const label = new Date(`${entry.date}T12:00:00`).toLocaleDateString('it-IT', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              });
              const capLabel = label.charAt(0).toUpperCase() + label.slice(1);
              if (entry.kind === 'off') {
                const busyTitle = data.busyDays[entry.date];
                return (
                  <section
                    key={entry.date}
                    aria-label={m.study_day_off_region({ date: capLabel })}
                    className="border-t border-dashed border-border py-md"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-md rounded-lg border border-border bg-surface px-md py-xs">
                      <div className="flex flex-wrap items-center gap-sm">
                        <h3 className="text-label text-muted-foreground">{capLabel}</h3>
                        <Badge tone="warning" dot>
                          {busyTitle ? m.study_day_busy_badge({ title: busyTitle }) : m.study_day_off_badge()}
                        </Badge>
                        <span className="text-caption text-muted-foreground">{m.study_day_off_moved()}</span>
                      </div>
                      <RegistryButton
                        secondary
                        icon={<ArrowCounterClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
                        label={m.study_day_off_restore()}
                        name={m.study_day_off_restore_named({ date: label })}
                        action={() => setDayOff.mutateAsync({ date: entry.date, off: false })}
                      />
                    </div>
                  </section>
                );
              }
              const day = entry.day;
              const dayBlocks = day.blocks.filter(visible);
              const isUpcoming = day.date > data.today;
              return (
                <section key={day.date} className="border-t border-dashed border-border py-md">
                  <div className="flex flex-wrap items-center justify-between gap-md">
                    <h3 className="text-title">{label}</h3>
                    <div className="flex items-center gap-md">
                      <p className="text-caption text-muted-foreground tabular-nums">
                        {minutesLabel(day.used)} · {m.study_free({ minutes: day.free })}
                      </p>
                      {isUpcoming && (
                        <RegistryButton
                          ghost
                          icon={<PauseIcon className="size-icon-sm" aria-hidden="true" />}
                          label={m.study_day_off_mark()}
                          name={m.study_day_off_mark_named({ date: label })}
                          action={() => setDayOff.mutateAsync({ date: day.date, off: true })}
                        />
                      )}
                    </div>
                  </div>
                  <ul>
                    {dayBlocks.map((block) => (
                      <ComputedBlockRow key={block.key} block={block} headers={active.data} records={progress.data} />
                    ))}
                  </ul>
                </section>
              );
            })}
            <p className="text-caption text-muted-foreground">{m.study_computed_days_note()}</p>
          </Panel>
        )}
      </div>
      {data.blocks.some(
        (block) =>
          visible(block) &&
          block.openSteps === 0 &&
          !data.days.some((day) => day.blocks.some((item) => item.key === block.key)),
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
                <ComputedBlockRow key={block.key} block={block} headers={active.data} records={progress.data} />
              ))}
          </ul>
        </Panel>
      )}
    </div>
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
      <div className="flex items-center justify-between gap-x-md gap-y-xs text-caption text-muted-foreground tabular-nums max-md:flex-wrap">
        <span>{first ? `G${first}` : ''}</span>
        <span className="flex flex-wrap items-center gap-x-lg gap-y-xs max-md:order-last max-md:basis-full">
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
