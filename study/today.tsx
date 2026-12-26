import { advanceBlock } from './today-advance.ts';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { z } from '../../apps/web/src/lib/zod-csp.ts';
import { PinnedResources } from './resources.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { Bone } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CalendarBlankIcon,
  CheckIcon,
  PauseIcon,
} from '@phosphor-icons/react';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { TabBarActions } from '../../apps/web/src/shell/header-slot.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import { PomodoroPanel } from '../../apps/web/src/modules/pomodoro/desk-panel.tsx';
import { m } from './copy.ts';
import { minutesLabel, minutesOf, relativeDays } from './format-minutes.ts';
import { blockMinutes as studiedMinutes } from './focus-tags.ts';
import { DayBody } from './day-body.tsx';
import { useStepStart } from './step-start.ts';
import { TodayDeadlineLines } from './deadline-card.tsx';
import { causeLabel, ErrorForm } from './error-form.tsx';
import { formatTodayReduction } from './today-line.ts';
import { TodayNote } from './today-note.tsx';
import { dated, hoursLabel, redoReceipt } from './redo-labels.ts';
import { RedoSheet } from './redo-sheet.tsx';
import {
  studySubjects,
  useStudySteps,
  useStudyTRPC,
  type StudyDayBody,
  type StudyHeader,
  type StudyIndex,
  type StudyProgressRow,
  type StudySubject,
  placementOptions,
} from './use-study.ts';
import { setCurrentRecord } from '../../apps/web/src/lib/current-record.ts';
import { useTRPC } from '../../apps/web/src/lib/trpc.ts';
import { localDay } from '../../apps/web/src/lib/day.ts';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { useNow } from '../../apps/web/src/lib/use-now.ts';
import { subjectShade } from './use-study.ts';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';

/** A block whose steps carry no estimate has no duration yet: say so instead of "0 min". */
const blockMinutes = (block: { minutes: number; missing: number }) =>
  block.minutes === 0 && block.missing > 0 ? m.study_block_to_estimate() : minutesLabel(block.minutes);

const daysUntil = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

const shortDay = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' });

const daySearch = z.object({ day: z.literal('tomorrow').optional().catch(undefined) });

function useStudyPlacement() {
  const trpc = useStudyTRPC();
  return useQuery(placementOptions(trpc)).data;
}

export function StudyToday() {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const core = useTRPC();
  const queries = useQueryClient();
  const invalidateToday = useInvalidateToday();
  const search = useSearch({ strict: false });
  const { tab } = search;
  // `?day=tomorrow` opens the question for tomorrow; closing the sheet drops it from the URL.
  const asked = daySearch.parse(search).day;
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const placement = useQuery({ ...placementOptions(trpc), meta: { inlineError: true } });
  useSubscription({
    ...core.pomodoro.onState.subscriptionOptions(),
    onData: ({ settings }) => {
      const current = placement.data?.timer.durations;
      if (
        current &&
        (current.focusMinutes !== settings.focusMinutes ||
          current.shortBreakMinutes !== settings.shortBreakMinutes ||
          current.longBreakMinutes !== settings.longBreakMinutes ||
          current.longBreakEvery !== settings.longBreakEvery)
      )
        void queries.invalidateQueries({ queryKey: trpc.placement.queryKey() });
    },
  });
  const index = useQuery(trpc.index.queryOptions(undefined, { meta: { inlineError: true } }));
  const headers = useQuery(trpc.active.queryOptions(undefined, { meta: { inlineError: true } }));
  const progress = useQuery(trpc.progress.queryOptions(undefined, { meta: { inlineError: true } }));
  const date = localDay(new Date(useNow('clock')));
  const calendar = useQuery(core.calendar.range.queryOptions({ from: date, to: date, who: 'all' }));
  const next = placement.data?.tomorrow.date ?? '';
  // Only the sheet reads them, so they are asked for when it opens.
  const tomorrowEvents = useQuery(
    core.calendar.range.queryOptions(
      { from: next, to: next, who: 'all' },
      { enabled: !!next && (asking || asked === 'tomorrow') },
    ),
  );
  const [selected, setSelected] = useState('');
  const [redoing, setRedoing] = useState(false);
  const undoRedo = useMutation(trpc.undoRedoDay.mutationOptions({ onSuccess: invalidateToday }));
  const today = placement.data?.days.find((day) => day.date === date);
  const blocks = today?.blocks ?? [];
  const block =
    blocks.find((item) => item.key === selected) ??
    placement.data?.blocks.find((item) => item.key === selected) ??
    blocks.find((item) => item.openSteps > 0) ??
    blocks[0];
  const materialBlock = block ?? placement.data?.blocks.find((item) => item.openSteps > 0);
  const key = materialBlock ? `${materialBlock.planId}/${materialBlock.dayId}` : '';
  const body = useQuery(
    trpc.daysById.queryOptions({ keys: key ? [key] : [] }, { enabled: !!key, meta: { inlineError: true } }),
  );
  const setDayOff = useMutation(trpc.setDayOff.mutationOptions({ onSuccess: invalidateToday }));
  const clearTomorrow = useMutation(trpc.clearTomorrow.mutationOptions({ onSuccess: invalidateToday }));
  useEffect(() => {
    if (!tab || tab === 'study') void queries.invalidateQueries({ queryKey: trpc.progress.queryKey() });
  }, [tab, queries, trpc]);
  if (placement.isError || index.isError || headers.isError || progress.isError || body.isError)
    return <p role="alert">{m.study_error()}</p>;
  if (!placement.data || index.data === undefined || !headers.data || !progress.data)
    return (
      <>
        <div className="col-span-12 flex flex-col gap-sm md:min-h-touch md:justify-center">
          <h2 className="text-caps">
            <Bone className="inline-block h-md w-3xl rounded-sm" />
          </h2>
        </div>
        <div aria-hidden className="col-span-12">
          <Bone className="block h-xl rounded-sm" />
          <p className="pt-xs text-caption">&nbsp;</p>
        </div>
        <section
          data-study-day
          className="col-span-6 flex min-w-0 flex-col gap-lg pr-lg max-md:col-span-12 max-md:pr-0"
        >
          <h2 className="text-hero">
            <Bone className="inline-block h-xl w-3xl rounded-sm" />
          </h2>
          <p className="flex items-center gap-sm text-caps">
            <Bone className="h-md w-3xl rounded-sm" />
          </p>
          <output aria-label={m.tile_loading()} className="flex flex-col gap-md">
            {[0, 1, 2].map((item) => (
              <span key={item} aria-hidden className="flex items-center gap-sm">
                <Bone className="size-icon rounded-sm" />
                <Bone className="h-md w-3xl rounded-sm" />
              </span>
            ))}
          </output>
        </section>
      </>
    );
  if (!index.data || !headers.data.length)
    return (
      <>
        <EmptyState className="col-span-6" title={m.study_no_plan()} />
        <PomodoroPanel className="col-span-6" />
      </>
    );
  const subjects = studySubjects(headers.data);
  const day = body.data?.[0];
  // Without a block today the materials belong to a later study day, and their card names it.
  const materialDate = block
    ? undefined
    : placement.data.days.find(
        (item) => item.date > date && item.blocks.some((entry) => entry.key === materialBlock?.key),
      )?.date;
  const header = headers.data.find((item) => item.id === block?.planId);
  const tomorrow = placement.data.tomorrow;
  const askingTomorrow = (asking || asked === 'tomorrow') && tomorrow.studies;
  const tomorrowActions = {
    onAskTomorrow: () => setAsking(true),
    onUsualTomorrow: () => clearTomorrow.mutateAsync({ date: tomorrow.date }),
  };
  const closeTomorrow = () => {
    setAsking(false);
    if (asked) void navigate({ to: '.', search: { tab }, replace: true, resetScroll: false });
  };
  const todayBusyTitle = placement.data.busyDays[date];
  const todayReduction = placement.data.timedReductions[date];
  const todayReductionNote = formatTodayReduction(todayReduction);
  const { redo, dayMinutes } = placement.data;
  const effectiveBudget = dayMinutes ?? Math.max(0, placement.data.budget - (todayReduction?.minutes ?? 0));
  // No day in the placement, and today is outside the chosen weekdays or marked off.
  const offDay =
    !today &&
    (!placement.data.settings.weekdays.includes(new Date(`${date}T12:00:00`).getDay()) ||
      placement.data.settings.daysOff.includes(date));
  const redoButton = !placement.data.incomplete && !offDay && (
    <ActionButton
      variant="outline"
      className="min-h-touch"
      icon={<ArrowClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
      onClick={() => setRedoing(true)}
    >
      {m.study_redo()}
    </ActionButton>
  );
  // Under an empty state they are centred with it, under the busy box they stay at the left.
  const dayNotes = (className?: string) => (
    <>
      {placement.data.partial && <p className={className}>{m.study_estimate_missing()}</p>}
      {placement.data.incompatible.map((item) => (
        <p key={item.key} className={className}>
          {item.title} · {m.study_split()}
        </p>
      ))}
    </>
  );
  const longTodayLabel = new Date(`${date}T12:00:00`).toLocaleDateString('it-IT', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });
  // What shaped the day and the way to redo it: over the blocks on the desk, under the step to do on the phone.
  const dayContext = (
    <>
      {calendar.data?.length ? (
        <p className="flex flex-wrap items-center gap-sm text-caption text-muted-foreground">
          <CalendarBlankIcon aria-hidden="true" className="size-icon-sm" />
          {m.study_calendar_today()}
          {calendar.data.map((event) => {
            const title = event.person ? `${event.title} · ${event.person}` : event.title;
            return (
              <Badge key={event.id} outline truncate title={title}>
                {`${event.start ? `${event.start} ` : ''}${title}`}
              </Badge>
            );
          })}
        </p>
      ) : null}
      {todayReductionNote && <p className="text-caption text-muted-foreground">{todayReductionNote}</p>}
      {narrow && redoButton && <div>{redoButton}</div>}
      {redo && (
        <div className="flex">
          <div className="flex min-w-0 items-center gap-sm rounded-lg border border-dashed border-border p-sm max-md:w-full">
            <CheckIcon aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
            <output className="min-w-0 flex-1 text-label">{redoReceipt(dayMinutes ?? 0, redo)}</output>
            <RegistryButton
              secondary
              className="shrink-0"
              icon={<ArrowCounterClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
              label={m.study_redo_undo()}
              name={m.study_redo_undo_named()}
              action={() => undoRedo.mutateAsync()}
            />
          </div>
        </div>
      )}
    </>
  );
  const phoneContext = narrow && <div className="col-span-12 flex flex-col gap-sm empty:hidden">{dayContext}</div>;
  return (
    <>
      <div className="col-span-12 flex flex-col gap-sm">
        <div className="flex flex-wrap items-center justify-between gap-sm">
          <h2 className="text-caps text-muted-foreground">
            {m.study_today_date({
              date: new Date(`${date}T12:00:00`).toLocaleDateString('it-IT', {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
              }),
            })}
          </h2>
          {!placement.data.incomplete && (
            <div className="flex items-center gap-md">
              {!offDay && (
                <p className="text-caption text-muted-foreground tabular-nums">
                  {today
                    ? m.study_day_summary({
                        budget: minutesLabel(effectiveBudget),
                        used: minutesLabel(today.used),
                        focus: placement.data.timer.durations.focusMinutes,
                        short: placement.data.timer.durations.shortBreakMinutes,
                      })
                    : m.study_day_summary_empty({
                        budget: minutesLabel(effectiveBudget),
                        focus: placement.data.timer.durations.focusMinutes,
                        short: placement.data.timer.durations.shortBreakMinutes,
                      })}
                </p>
              )}
              {!narrow && redoButton}
            </div>
          )}
        </div>
        {!narrow && dayContext}
      </div>
      <RedoSheet
        day="tomorrow"
        date={tomorrow.date}
        open={askingTomorrow}
        onClose={closeTomorrow}
        onSaved={invalidateToday}
        subjects={subjects}
        appointments={(tomorrowEvents.data ?? []).filter((event) => event.start && event.whose === 'owner')}
      />
      <RedoSheet
        open={redoing}
        onClose={() => setRedoing(false)}
        onSaved={() => {
          // The open block may have moved away: Oggi goes back to the first one still to do.
          setSelected('');
          invalidateToday();
        }}
        subjects={subjects}
        appointments={(calendar.data ?? []).filter((event) => event.start && event.whose === 'owner')}
      />
      {placement.data.incomplete && <p className="col-span-12">{m.study_availability_missing()}</p>}
      <div data-study-strip className="col-span-12 flex max-md:hidden">
        {blocks.map((item, index) => (
          <Fragment key={item.key}>
            {index > 0 && (
              <span
                data-study-break
                style={{
                  flexGrow:
                    index % placement.data.timer.durations.longBreakEvery === 0
                      ? placement.data.timer.durations.longBreakMinutes
                      : placement.data.timer.durations.shortBreakMinutes,
                  flexBasis: 0,
                }}
              />
            )}
            <div className="min-w-0" style={{ flexGrow: Math.max(item.allocatedMinutes, 1), flexBasis: 0 }}>
              <button
                type="button"
                title={item.title}
                aria-label={item.title}
                onClick={() => setSelected(item.key)}
                className={`relative block h-xl w-full overflow-hidden rounded-sm ${subjectShade(subjects, item.subject)} ${item.key === block?.key ? 'ring-2 ring-accent' : ''}`}
              >
                <span
                  className="absolute inset-y-0 left-0 bg-foreground/20"
                  style={{ width: `${((item.totalSteps - item.openSteps) / Math.max(item.totalSteps, 1)) * 100}%` }}
                />
              </button>
              <p className="truncate pt-xs text-caption text-muted-foreground">
                {subjects.find((subject) => subject.key === item.subject)?.label} · {item.title}
                {item.openSteps === 0 && item.totalSteps > 0
                  ? ` · ${m.study_block_done()}`
                  : item.key === block?.key
                    ? ` · ${m.study_block_current()}`
                    : ''}
              </p>
            </div>
          </Fragment>
        ))}
        {today && today.free > 0 && (
          <div className="min-w-0" style={{ flexGrow: today.free, flexBasis: 0 }}>
            <div className="h-xl rounded-sm border border-dashed border-border" />
            <p className="truncate pt-xs text-caption text-muted-foreground">{m.study_free({ minutes: today.free })}</p>
          </div>
        )}
      </div>
      {block && day && header ? (
        <TodayDay
          key={block.key}
          day={{ ...day, title: block.title, blocks: day.blocks.filter((item) => item.id === block.id) }}
          header={header}
          index={index.data}
          records={progress.data}
          headers={headers.data}
          blockKey={block.id}
          placement={placement.data}
          {...tomorrowActions}
          context={phoneContext}
          onSelect={setSelected}
        />
      ) : (
        <div className="col-span-12 grid grid-cols-12 items-start gap-lg">
          <section className="col-span-6 flex flex-col gap-md pr-lg max-md:col-span-12 max-md:pr-0">
            {todayBusyTitle && !placement.data.incomplete ? (
              <div className="flex flex-col items-start gap-sm rounded-lg border border-dashed border-border p-md">
                <Badge tone="warning" dot>
                  {m.study_day_busy_badge({ title: todayBusyTitle })}
                </Badge>
                <p className="text-body text-muted-foreground">{m.study_day_off_moved()}</p>
                <RegistryButton
                  secondary
                  icon={<ArrowCounterClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
                  label={m.study_day_off_restore()}
                  name={m.study_day_off_restore_named({ date: longTodayLabel })}
                  action={() => setDayOff.mutateAsync({ date, off: false })}
                />
              </div>
            ) : (
              <EmptyState
                title={
                  placement.data.incomplete
                    ? m.study_availability_missing()
                    : redo
                      ? m.study_redo_stay_none()
                      : offDay
                        ? m.study_empty_off_day()
                        : m.study_empty_today()
                }
              >
                {/* Off-plan day: studying the next open block counts as progress, and the rolling plan moves forward. */}
                {!placement.data.incomplete && materialBlock && (
                  <ActionButton variant="outline" onClick={() => setSelected(materialBlock.key)}>
                    {m.study_today_anyway()}
                  </ActionButton>
                )}
                {placement.data.incomplete && (
                  <Link to="/desk/studio" search={{ tab: 'materie' }} className="underline">
                    {m.study_open_subjects()}
                  </Link>
                )}
                {dayNotes('w-full')}
              </EmptyState>
            )}
            {todayBusyTitle && !placement.data.incomplete && dayNotes()}
          </section>
          {phoneContext}
          <section
            data-study-dial
            className="col-span-6 flex min-w-0 flex-col gap-xl px-lg max-md:col-span-12 max-md:px-0 2xl:col-span-3"
          >
            {/* Narrow: the compact Pomodoro card of the phone board, not the dial instrument (plan 247). */}
            <PomodoroPanel instrument={!narrow} />
            {day && materialBlock && (
              <PinnedResources
                scope={{ planId: day.planId, subjectId: day.subject }}
                day={{
                  ...day,
                  title: materialDate ? `${materialBlock.title} · ${shortDay(materialDate)}` : materialBlock.title,
                  blocks: day.blocks.filter((item) => item.id === materialBlock.id),
                }}
              />
            )}
          </section>
          <section data-study-next className="col-span-12 flex flex-col gap-lg pl-lg max-md:pl-0 2xl:col-span-3">
            {placement.data.incomplete ? (
              <>
                <h3 className="text-title">{m.study_next_days()}</h3>
                <ul>
                  {placement.data.blocks
                    .filter((item) => item.openSteps > 0)
                    .slice(0, 5)
                    .map((item) => (
                      <li key={item.key}>{item.title}</li>
                    ))}
                </ul>
              </>
            ) : (
              <UpcomingDaysList
                placement={placement.data}
                subjects={subjects}
                onToggleDayOff={(dayDate, off) => setDayOff.mutateAsync({ date: dayDate, off })}
                {...tomorrowActions}
              />
            )}
          </section>
        </div>
      )}
    </>
  );
}

type TomorrowActions = { onAskTomorrow: () => void; onUsualTomorrow: () => Promise<unknown> };

function TodayDay({
  day,
  header,
  index,
  records,
  headers,
  blockKey,
  placement,
  context,
  onSelect,
  onAskTomorrow,
  onUsualTomorrow,
}: TomorrowActions & {
  day: StudyDayBody;
  header: StudyHeader;
  index: StudyIndex;
  records: StudyProgressRow[];
  headers: StudyHeader[];
  blockKey: string;
  placement: NonNullable<ReturnType<typeof useStudyPlacement>>;
  /** Phone only: sits right under the blocks. */
  context: ReactNode;
  onSelect: (key: string) => void;
}) {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const invalidateToday = useInvalidateToday();
  const { allSteps, checked, pending, failed, saveStep } = useStudySteps(day, records);
  // shortcut: polls while Oggi is open because a focus ends on the server; a study push would replace it.
  const minutes = useQuery(trpc.focusMinutes.queryOptions(undefined, { refetchInterval: 3000 }));
  const errors = useQuery(trpc.errors.queryOptions());
  const focus = useStepStart();
  const [errorDraft, setErrorDraft] = useState<{ reference: string } | null>(null);
  const onError = () => toast.error(m.study_change_failed());
  const autonomy = useMutation(
    trpc.setAutonomy.mutationOptions({
      onSuccess: () => queries.invalidateQueries({ queryKey: trpc.progress.queryKey() }),
      onError,
    }),
  );
  const subject = useMutation(trpc.setSubject.mutationOptions({ onSuccess: invalidateToday, onError }));
  const open = useMutation(trpc.openToday.mutationOptions({ onSuccess: invalidateToday }));
  const setDayOff = useMutation(trpc.setDayOff.mutationOptions({ onSuccess: invalidateToday }));
  const own = records.filter((item) => item.planId === day.planId);
  const subjects = studySubjects(headers);
  const current = index.days.find((item) => item.key === day.key);
  const currentNumber = current?.g;
  useEffect(() => {
    setCurrentRecord({
      source: 'study-days',
      id: day.key,
      title:
        currentNumber === undefined
          ? (current?.title ?? day.title)
          : m.study_today_line({ g: currentNumber, title: current?.title ?? day.title }),
    });
    return () => setCurrentRecord(null);
  }, [day.key, day.title, current?.title, currentNumber]);
  const subjectInfo = subjects.find((item) => item.key === current?.subject);
  const todayBlocks = placement.days.find((item) => item.date === placement.today)?.blocks ?? [];
  const selectedBlock = placement.blocks.find((item) => item.key === `${day.planId}/${blockKey}`);
  const shownBlocks =
    selectedBlock && !todayBlocks.some((item) => item.key === selectedBlock.key)
      ? [...todayBlocks, selectedBlock]
      : todayBlocks;
  const nextBlock = advanceBlock(
    todayBlocks,
    placement.days.filter((item) => item.date !== placement.today).flatMap((item) => item.blocks),
    selectedBlock?.subject,
  );
  const forecastDate = placement.days.at(-1)?.date;
  return (
    <div className="col-span-12 grid grid-cols-12 items-start gap-lg">
      <TabBarActions>
        <div className="study-header-actions ml-auto flex min-w-0 items-center gap-md text-caps whitespace-nowrap text-muted-foreground max-md:w-full">
          {subjectInfo && (
            <span className="min-w-0 truncate max-md:flex-1">
              {m.study_subject_header({
                subject: subjectInfo.label,
                block: selectedBlock?.title ?? day.title,
              })}
            </span>
          )}
          {subjectInfo && (
            <div className="shrink-0">
              <Select
                label={m.study_select_status()}
                hideLabel
                block={false}
                size={narrow ? 'md' : 'sm'}
                // The Select shows its label above, not beside the value: the pill itself says what it is the state of.
                display={(option) => `${m.study_select_status()}: ${option?.label ?? ''}`}
                value={index.states[subjectInfo.key] ?? 'active'}
                onValueChange={(value) => {
                  if (value === 'active' || value === 'paused' || value === 'passed')
                    subject.mutate({ plan: day.planId, id: subjectInfo.id, state: value });
                }}
                options={[
                  { value: 'active', label: m.study_active() },
                  { value: 'paused', label: m.study_paused() },
                  { value: 'passed', label: m.study_passed() },
                ]}
              />
            </div>
          )}
        </div>
      </TabBarActions>
      <section data-study-day className="col-span-6 flex min-w-0 flex-col gap-lg pr-lg max-md:col-span-12 max-md:pr-0">
        <ul className="flex flex-col gap-xs">
          {shownBlocks.map((item) => {
            const selected = item.key === `${day.planId}/${blockKey}`;
            const finished = item.openSteps === 0 && item.totalSteps > 0;
            return (
              <li key={item.key} className={selected ? 'flex flex-col gap-md rounded-lg bg-muted p-lg' : ''}>
                <button
                  type="button"
                  onClick={() => onSelect(item.key)}
                  aria-pressed={selected}
                  className={`flex min-h-touch w-full cursor-pointer items-center gap-md text-left focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none max-md:flex-wrap ${selected ? '' : 'rounded-lg px-md'}`}
                >
                  {finished ? (
                    <CheckIcon aria-hidden="true" className="size-icon-sm shrink-0 text-accent" />
                  ) : (
                    <span aria-hidden="true" className="size-icon-sm shrink-0 rounded-full border border-border" />
                  )}
                  <Badge outline>{subjects.find((entry) => entry.key === item.subject)?.label ?? ''}</Badge>
                  <span
                    className={`min-w-0 flex-1 truncate ${selected ? 'text-title' : 'text-body'} ${finished ? 'text-muted-foreground' : ''}`}
                  >
                    {item.title}
                  </span>
                  <span
                    className={`text-caption text-muted-foreground tabular-nums ${selected ? 'max-md:basis-full' : ''}`}
                  >
                    {selected
                      ? m.study_block_progress({
                          minutes: blockMinutes(item),
                          done: checked.size,
                          total: allSteps.length,
                        })
                      : blockMinutes(item)}
                  </span>
                </button>
                {selected && (
                  <div className="flex flex-col gap-md">
                    <DayBody
                      body={day}
                      instrument
                      header={header}
                      checked={checked}
                      pending={pending}
                      onStep={(id, done) => {
                        onSelect(`${day.planId}/${blockKey}`);
                        saveStep(id, done);
                      }}
                      onStart={focus.start}
                      startDisabled={focus.disabled}
                      onError={(item) =>
                        setErrorDraft({
                          reference: item.file
                            ? `${item.file.path}${item.file.page ? `, p. ${item.file.page}` : ''}`
                            : '',
                        })
                      }
                    />
                    {errorDraft ? (
                      <ErrorForm
                        key={errorDraft.reference}
                        dayKey={day.key}
                        reference={errorDraft.reference}
                        retryDays={index.days.filter((item) => !item.done).slice(0, 60)}
                        onDone={() => setErrorDraft(null)}
                      />
                    ) : (
                      <div>
                        <ActionButton variant="outline" onClick={() => setErrorDraft({ reference: '' })}>
                          {m.study_error_add()}
                        </ActionButton>
                      </div>
                    )}
                    {(errors.data ?? [])
                      .filter((entry) => entry.key === day.key)
                      .map((entry) => (
                        <p key={entry.id} className="text-caption text-muted-foreground">
                          {m.study_errors()}: {entry.reference} · {causeLabel(entry.cause)}
                        </p>
                      ))}
                    {Object.entries(failed).map(([id, done]) => (
                      <div role="alert" key={id}>
                        {m.study_save_failed()}{' '}
                        <button type="button" className="underline" onClick={() => saveStep(id, done)}>
                          {m.study_retry()}
                        </button>
                      </div>
                    ))}
                    <TodayNote
                      key={day.key}
                      dayKey={day.key}
                      initial={own.find((row) => row.kind === 'note' && row.id === day.id)?.value ?? ''}
                    />
                    {day.done &&
                      !todayBlocks.some((block) => block.key !== item.key && block.openSteps > 0) &&
                      shownBlocks.at(-1)?.key === item.key && (
                        <RegistryButton label={m.study_next()} action={() => open.mutateAsync()} />
                      )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {nextBlock && (
          <button
            type="button"
            className="min-h-touch cursor-pointer underline"
            onClick={() => onSelect(nextBlock.key)}
          >
            {m.study_advance({ title: nextBlock.title })}
          </button>
        )}
      </section>
      {context}
      {/* Narrow: the section dissolves so Pomodoro, the forecast column and the materials stack in the board's order. */}
      <section data-study-dial className="col-span-6 flex min-w-0 flex-col gap-xl px-lg max-md:contents 2xl:col-span-3">
        <div className="max-md:order-1 max-md:min-w-0">
          <PomodoroPanel
            instrument={!narrow}
            tag={`study/${day.key}/${blockKey}`}
            footer={m.study_focus_minutes({
              minutes: studiedMinutes(minutes.data ?? {}, `study/${day.key}/${blockKey}`).toLocaleString('it'),
            })}
          />
        </div>
        <div className="max-md:order-3 max-md:min-w-0">
          <PinnedResources scope={{ planId: day.planId, subjectId: day.subject }} day={day} />
        </div>
      </section>
      <section
        data-study-next
        className="col-span-12 flex min-w-0 flex-col gap-lg pl-lg max-md:order-2 max-md:pl-0 2xl:col-span-3"
      >
        <section
          aria-label={m.study_forecast()}
          data-panel=""
          className="flex flex-col gap-sm rounded-lg bg-muted p-lg"
        >
          <p className="text-caps text-muted-foreground">{m.study_forecast()}</p>
          <p className="text-display">{forecastDate ? relativeDays(daysUntil(placement.today, forecastDate)) : '—'}</p>
          <p className="text-caption text-muted-foreground">
            {[
              forecastDate &&
                m.study_forecast_meta({
                  date: new Date(`${forecastDate}T12:00:00`).toLocaleDateString('it-IT', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                  }),
                }),
              m.study_forecast_open({
                minutes: minutesLabel(
                  placement.blocks.filter((item) => item.openSteps > 0).reduce((sum, item) => sum + item.minutes, 0),
                ),
              }),
              placement.settings.hours !== null &&
                m.study_forecast_pace({ hours: minutesLabel(placement.settings.hours * 60) }),
              placement.settings.daysOff.length > 0 &&
                m.study_days_off_count({ count: placement.settings.daysOff.length }),
              placement.timer.defaulted && m.study_timer_default(),
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <TodayDeadlineLines deadlines={placement.deadlines} />
          <RedoDeadlineLines placement={placement} />
        </section>
        {placement.partial && <p>{m.study_estimate_missing()}</p>}
        {placement.incompatible.map((item) => (
          <p key={item.key}>
            {item.title} · {m.study_split()}
          </p>
        ))}
        <UpcomingDaysList
          placement={placement}
          subjects={subjects}
          onToggleDayOff={(dayDate, off) => setDayOff.mutateAsync({ date: dayDate, off })}
          onAskTomorrow={onAskTomorrow}
          onUsualTomorrow={onUsualTomorrow}
        />
        {day.threads.length > 0 && (
          <fieldset className="flex flex-col gap-sm">
            <legend className="text-title">{m.study_autonomy()}</legend>
            {header.threads
              .filter((thread) => day.threads.includes(thread.id))
              .map((thread) => (
                <div className="flex items-center justify-between gap-md" key={thread.id}>
                  <span>{thread.title}</span>
                  <div>
                    <Select
                      label={thread.title}
                      hideLabel
                      block={false}
                      size={narrow ? 'md' : 'sm'}
                      value={own.find((row) => row.kind === 'autonomy' && row.id === thread.id)?.value ?? 'unset'}
                      onValueChange={(value) => {
                        if (value === 'unset' || value === 'red' || value === 'yellow' || value === 'green')
                          autonomy.mutate({ plan: day.planId, id: thread.id, value });
                      }}
                      options={[
                        { value: 'unset', label: m.study_autonomy_unset() },
                        { value: 'red', label: m.study_autonomy_red() },
                        { value: 'yellow', label: m.study_autonomy_yellow() },
                        { value: 'green', label: m.study_autonomy_green() },
                      ]}
                    />
                  </div>
                </div>
              ))}
          </fieldset>
        )}
      </section>
    </div>
  );
}

/** After a redo: whether the estimated end passed a deadline because of it. */
function RedoDeadlineLines({ placement }: { placement: NonNullable<ReturnType<typeof useStudyPlacement>> }) {
  const { redo } = placement;
  const plans = placement.deadlines.filter((plan) => plan.deadline !== null);
  if (!redo || !plans.length) return null;
  const late = plans.flatMap((plan) => {
    const before = redo.ends[plan.planId];
    return before &&
      plan.estimatedEnd &&
      plan.deadline &&
      plan.estimatedEnd > plan.deadline &&
      before < plan.estimatedEnd
      ? [{ planId: plan.planId, before }]
      : [];
  });
  return late.length ? (
    late.map((plan) => (
      <p key={plan.planId} className="text-caption text-muted-foreground">
        {m.study_redo_end_was({ date: dated('il', plan.before) })}
      </p>
    ))
  ) : (
    <p className="text-caption text-muted-foreground">{m.study_redo_ends_same()}</p>
  );
}

function UpcomingDaysList({
  placement,
  subjects,
  onToggleDayOff,
  onAskTomorrow,
  onUsualTomorrow,
}: TomorrowActions & {
  placement: NonNullable<ReturnType<typeof useStudyPlacement>>;
  subjects: StudySubject[];
  onToggleDayOff: (date: string, off: boolean) => Promise<unknown>;
}) {
  type UpcomingEntry =
    { kind: 'study'; date: string; day: (typeof placement.days)[number] } | { kind: 'off'; date: string };
  const moved = new Set(placement.redo?.moved);
  const upcomingStudy = placement.days.filter((item) => item.date > placement.today);
  const studyDates = new Set(upcomingStudy.map((item) => item.date));
  const { tomorrow } = placement;
  // A tomorrow emptied by his own number stays listed, or he could not undo it.
  if (tomorrow.studies && tomorrow.minutes !== null && !studyDates.has(tomorrow.date)) {
    upcomingStudy.push({ date: tomorrow.date, blocks: [], used: 0, free: tomorrow.minutes });
    studyDates.add(tomorrow.date);
  }
  const entries: UpcomingEntry[] = [
    ...upcomingStudy.map((day): UpcomingEntry => ({ kind: 'study', date: day.date, day })),
    ...placement.settings.daysOff
      .filter((date) => date > placement.today && !studyDates.has(date))
      .map((date): UpcomingEntry => ({ kind: 'off', date })),
  ]
    .toSorted((a, b) => a.date.localeCompare(b.date))
    .slice(0, 5);
  if (!entries.length) return null;

  return (
    <div className="flex flex-col gap-md">
      <h3 className="text-title">{m.study_next_days()}</h3>
      <ol className="flex flex-col gap-md">
        {entries.map((entry) => {
          const shortLabel = shortDay(entry.date);
          const capShort = shortLabel.charAt(0).toUpperCase() + shortLabel.slice(1);
          const longLabel = new Date(`${entry.date}T12:00:00`).toLocaleDateString('it-IT', {
            weekday: 'long',
            day: 'numeric',
            month: 'long',
          });
          if (entry.kind === 'off') {
            const busyTitle = placement.busyDays[entry.date];
            const nextStudy = placement.days.find((day) => day.date > entry.date);
            const nextLabel = nextStudy ? shortDay(nextStudy.date) : null;
            return (
              <li key={entry.date} className="flex flex-col gap-xs rounded-lg border border-dashed border-border p-sm">
                <div className="flex flex-wrap items-center justify-between gap-xs">
                  <span className="flex items-center gap-xs">
                    <span className="text-body text-muted-foreground">{capShort}</span>
                    <Badge tone="warning" dot size="sm">
                      {busyTitle ? m.study_day_busy_badge({ title: busyTitle }) : m.study_day_off_badge()}
                    </Badge>
                  </span>
                  <RegistryButton
                    secondary
                    icon={<ArrowCounterClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
                    label={m.study_day_off_restore()}
                    name={m.study_day_off_restore_named({ date: longLabel })}
                    action={() => onToggleDayOff(entry.date, false)}
                  />
                </div>
                <span className="text-caption text-muted-foreground">
                  {nextLabel ? m.study_day_off_moved_to({ date: nextLabel }) : m.study_day_off_moved()}
                </span>
              </li>
            );
          }
          const item = entry.day;
          const total = item.used + item.free || 1;
          const arrived = item.blocks.some((block) => moved.has(block.key));
          return (
            <li key={item.date} className="flex flex-col gap-2xs">
              <div className="flex flex-wrap items-center justify-end gap-x-sm gap-y-2xs">
                <span className="mr-auto text-body">{capShort}</span>
                {item.used + item.free > 0 && (
                  <span
                    className={`text-caption whitespace-nowrap tabular-nums ${arrived ? '' : 'text-muted-foreground'}`}
                  >
                    {minutesOf(item.used, item.used + item.free)}
                  </span>
                )}
                <RegistryButton
                  ghost
                  icon={<PauseIcon className="size-icon-sm" aria-hidden="true" />}
                  label={m.study_day_off_mark()}
                  name={m.study_day_off_mark_named({ date: longLabel })}
                  action={() => onToggleDayOff(item.date, true)}
                />
              </div>
              <progress
                className="sr-only"
                aria-label={m.study_day_progress({ date: item.date })}
                value={item.used}
                max={total}
              />
              <span aria-hidden="true" className="flex h-xs gap-px overflow-hidden rounded-full bg-foreground/10">
                {item.blocks.map((block) => (
                  <span
                    key={block.key}
                    className={moved.has(block.key) ? 'bg-foreground' : subjectShade(subjects, block.subject)}
                    style={{ width: `${(100 * block.allocatedMinutes) / total}%` }}
                  />
                ))}
              </span>
              <span className="text-caption text-muted-foreground">
                {item.blocks.map((block, index) => (
                  <Fragment key={block.key}>
                    {index > 0 && ', '}
                    <span className={moved.has(block.key) ? 'text-foreground' : ''}>{block.title}</span>
                  </Fragment>
                ))}
              </span>
              {tomorrow.studies && item.date === tomorrow.date && (
                <div className="flex flex-wrap items-center justify-between gap-xs">
                  {tomorrow.minutes !== null && (
                    <span className="text-caption">
                      {m.study_tomorrow_chosen({ minutes: tomorrow.minutes, time: hoursLabel(tomorrow.minutes) })}
                    </span>
                  )}
                  <span className="ml-auto flex flex-wrap items-center gap-xs">
                    {tomorrow.minutes !== null && (
                      <RegistryButton
                        ghost
                        icon={<ArrowCounterClockwiseIcon className="size-icon-sm" aria-hidden="true" />}
                        label={m.study_tomorrow_usual()}
                        action={onUsualTomorrow}
                      />
                    )}
                    <ActionButton
                      size="sm"
                      variant="outline"
                      aria-label={m.study_tomorrow_question()}
                      onClick={onAskTomorrow}
                    >
                      {m.study_tomorrow_ask()}
                    </ActionButton>
                  </span>
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** What a day-off, subject or open-today change can move: Studio's day queries and the calendar, never the whole app. */
export function useInvalidateToday() {
  const trpc = useStudyTRPC();
  const core = useTRPC();
  const queries = useQueryClient();
  return () => {
    for (const queryKey of [
      trpc.progress.queryKey(),
      trpc.placement.queryKey(),
      trpc.index.queryKey(),
      trpc.active.queryKey(),
      trpc.daysById.queryKey(),
      core.calendar.range.queryKey(),
    ])
      void queries.invalidateQueries({ queryKey });
  };
}
