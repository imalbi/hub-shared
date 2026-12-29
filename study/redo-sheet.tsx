import { useState, type ReactNode } from 'react';
import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ArrowRightIcon, CalendarBlankIcon, CheckIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Bone } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Sheet } from '../../apps/web/src/components/ui/sheet.tsx';
import { StepperInput } from '../../apps/web/src/components/ui/stepper-input.tsx';
import { TogglePills } from '../../apps/web/src/components/ui/toggle-pills.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { useDebouncedValue } from '../../apps/web/src/lib/use-debounced-value.ts';
import { m } from './copy.ts';
import { minutesLabel, minutesOf } from './format-minutes.ts';
import { deadlineFacts, rowTitle, weekdayDate } from './redo-labels.ts';
import { useStudyTRPC, type StudyRedoPreview, type StudySubject } from './use-study.ts';

type Pick = 'none' | 'one' | 'two' | 'other';
type Appointment = { id: string; title: string; start: string | null };
const MINUTES = { none: 0, one: 60, two: 120 };
const STEP = 15;
const MAX = 720;

type RedoDay = 'today' | 'tomorrow';

/**
 * "Rifai la giornata" (plan 272), also asked the evening before (plan 293): the question and its answer in one sheet;
 * nothing changes before the last button.
 */
export function RedoSheet({
  open,
  onClose,
  onSaved,
  subjects,
  appointments,
  day = 'today',
  date = '',
}: {
  day?: RedoDay;
  /** Tomorrow's date, for `day="tomorrow"`. */
  date?: string;
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
  subjects: StudySubject[];
  appointments: Appointment[];
}) {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const [pick, setPick] = useState<Pick | null>(null);
  const [custom, setCustom] = useState(90);
  // Holding the stepper runs through many values: only the one it rests on is worth a calculation.
  const asked = useDebouncedValue(custom, 250);
  const minutes = pick === null ? null : pick === 'other' ? asked : MINUTES[pick];
  const settled = pick !== 'other' || asked === custom;
  // The date he answered about: a sheet left open past midnight is refused, not moved to the next day.
  const [answered, setAnswered] = useState('');
  const target = answered || date;
  const tomorrow = day === 'tomorrow';
  const question = tomorrow ? m.study_tomorrow_question() : m.study_redo_question();
  const query = {
    placeholderData: keepPreviousData,
    staleTime: 0,
    gcTime: 0,
    meta: { inlineError: true },
  };
  const todayPreview = useQuery(
    trpc.redoPreview.queryOptions(
      { minutes: minutes ?? 0 },
      { ...query, enabled: !tomorrow && open && minutes !== null },
    ),
  );
  const tomorrowPreview = useQuery(
    trpc.tomorrowPreview.queryOptions(
      { date: target, minutes: minutes ?? 0 },
      { ...query, enabled: tomorrow && open && minutes !== null },
    ),
  );
  const preview = tomorrow ? tomorrowPreview : todayPreview;
  const saveToday = useMutation(trpc.redoDay.mutationOptions({ meta: { inlineError: true } }));
  const saveTomorrow = useMutation(trpc.setTomorrow.mutationOptions({ meta: { inlineError: true } }));
  const save = tomorrow ? saveTomorrow : saveToday;
  const close = () => {
    setPick(null);
    setAnswered('');
    save.reset();
    onClose();
  };
  const ready = preview.data && settled && !preview.isPlaceholderData && !preview.isError ? preview.data : null;
  const moved = ready?.moved.reduce((sum, day) => sum + day.blocks.length, 0) ?? 0;
  const added = ready?.stay.filter((block) => block.from !== null).length ?? 0;
  const confirm = () => {
    if (minutes === null) return;
    const options = {
      onSuccess: () => {
        onSaved();
        close();
      },
    };
    if (tomorrow) saveTomorrow.mutate({ date: target, minutes }, options);
    else saveToday.mutate({ minutes }, options);
  };
  const refused = save.isError && (
    <p role="alert" className="flex items-start gap-xs text-caption text-danger">
      <WarningCircleIcon className="size-icon-sm shrink-0" aria-hidden="true" />
      <span>{m.study_redo_refused()}</span>
    </p>
  );
  const confirmButton = (
    <ActionButton
      onClick={confirm}
      disabled={!ready || (!moved && !added)}
      status={save.isPending ? 'pending' : 'idle'}
    >
      {!ready
        ? m.study_redo_confirm()
        : moved
          ? m.study_redo_move({ count: moved })
          : added
            ? m.study_redo_add({ count: added })
            : m.study_redo_nothing()}
    </ActionButton>
  );
  const leaveButton = (
    <ActionButton variant="outline" onClick={close}>
      {m.study_redo_leave()}
    </ActionButton>
  );
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      side={narrow ? 'bottom' : 'right'}
      title={question}
      className={narrow && pick ? 'study-redo-sheet' : ''}
      footer={
        narrow && pick ? (
          <div className="flex w-full flex-col gap-xs">
            {refused}
            {confirmButton}
            {leaveButton}
          </div>
        ) : undefined
      }
    >
      <div className="flex flex-col gap-md">
        <TogglePills<Pick>
          fill
          label={question}
          options={[
            { id: 'none', label: m.study_redo_pick_none() },
            { id: 'one', label: m.study_redo_pick_one() },
            { id: 'two', label: m.study_redo_pick_two() },
            { id: 'other', label: m.study_redo_pick_other() },
          ]}
          value={pick ? [pick] : []}
          // One answer at a time: the pill just pressed replaces the other, and pressing it again keeps it.
          onValueChange={(next) => {
            save.reset();
            setAnswered(target);
            setPick(next.find((id) => id !== pick) ?? pick);
          }}
        />
        {pick === 'other' && (
          <div className="flex items-center justify-between gap-md">
            <p className="shrink-0 text-label">
              {minutesLabel(custom)}
              <span className="block text-caption text-muted-foreground">{m.study_redo_with_breaks()}</span>
            </p>
            <StepperInput
              value={custom}
              onValueChange={(value) => {
                save.reset();
                setCustom(value);
              }}
              step={STEP}
              largeStep={60}
              min={STEP}
              max={MAX}
              unit="min"
              label={m.study_redo_minutes()}
              decreaseLabel={m.study_redo_less()}
              increaseLabel={m.study_redo_more()}
            />
          </div>
        )}
        {pick === null ? (
          <p className="text-caption text-muted-foreground">{m.study_redo_hint()}</p>
        ) : (
          <div className="study-redo-result flex flex-col gap-md">
            {preview.isError ? (
              <div role="alert" className="flex flex-col items-start gap-sm">
                <p>{m.study_redo_unavailable()}</p>
                <ActionButton variant="outline" onClick={() => void preview.refetch()}>
                  {m.study_retry()}
                </ActionButton>
              </div>
            ) : preview.data ? (
              <RedoResult day={day} preview={preview.data} subjects={subjects} appointments={appointments} />
            ) : (
              <RedoWaiting />
            )}
            {!narrow && refused && <div className="mt-auto">{refused}</div>}
          </div>
        )}
        {!narrow && pick && (
          <div className="flex shrink-0 justify-end gap-xs">
            {leaveButton}
            {confirmButton}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function Row({ icon, title, sub, value }: { icon: ReactNode; title: string; sub: string; value: string }) {
  return (
    <li className="study-redo-row flex items-center gap-xs text-label">
      <span aria-hidden="true" className="flex size-icon-sm shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {title} <span className="text-muted-foreground">· {sub}</span>
      </span>
      <span className="shrink-0 text-caption text-muted-foreground tabular-nums">{value}</span>
    </li>
  );
}

function Group({ title, value = '', children }: { title: string; value?: string; children: ReactNode }) {
  return (
    <section className="study-redo-fade">
      <div className="flex items-baseline justify-between gap-sm pb-2xs">
        <h3 className="text-label font-semibold">{title}</h3>
        <span className="text-caption text-muted-foreground tabular-nums">{value}</span>
      </div>
      {children}
    </section>
  );
}

export function RedoResult({
  preview,
  subjects,
  appointments,
  day = 'today',
}: {
  day?: RedoDay;
  preview: StudyRedoPreview;
  subjects: StudySubject[];
  appointments: Appointment[];
}) {
  const name = (key: string) => subjects.find((subject) => subject.key === key)?.label ?? '';
  const time = (block: { minutes: number; missing: number }) =>
    block.minutes === 0 && block.missing > 0 ? m.study_block_to_estimate() : minutesLabel(block.minutes);
  const { count, only } = preview.later;
  const tomorrow = day === 'tomorrow';
  return (
    <>
      <Group
        title={
          preview.stay.length
            ? tomorrow
              ? m.study_tomorrow_stay()
              : m.study_redo_stay()
            : tomorrow
              ? m.study_tomorrow_stay_none()
              : m.study_redo_stay_none()
        }
        value={preview.stay.length ? m.study_redo_total({ time: minutesLabel(preview.used) }) : ''}
      >
        <ul>
          {preview.done.map((block) => (
            <Row
              key={`done-${block.key}`}
              icon={<CheckIcon className="size-icon-sm" />}
              title={rowTitle(block, 'done')}
              sub={name(block.subject)}
              value={m.study_redo_done()}
            />
          ))}
          {preview.stay.map((block) => (
            <Row
              key={block.key}
              icon={<span className="size-icon-sm rounded-full border border-border" />}
              title={rowTitle(block, 'open')}
              sub={
                block.from
                  ? m.study_redo_from({ subject: name(block.subject), date: weekdayDate(block.from) })
                  : name(block.subject)
              }
              value={time(block)}
            />
          ))}
          {appointments.map((event) => (
            <Row
              key={event.id}
              icon={<CalendarBlankIcon className="size-icon-sm" />}
              title={event.title}
              sub={m.study_redo_appointment()}
              value={event.start ?? ''}
            />
          ))}
        </ul>
      </Group>
      {preview.moved.map((day) => (
        <Group
          key={day.date ?? 'none'}
          title={day.date ? m.study_redo_to({ date: weekdayDate(day.date) }) : m.study_redo_no_date()}
          value={day.date ? minutesOf(day.used, day.total) : ''}
        >
          <ul>
            {day.blocks.map((block) => (
              <Row
                key={block.key}
                icon={<ArrowRightIcon className="size-icon-sm" />}
                title={rowTitle(block, 'open')}
                sub={name(block.subject)}
                value={time(block)}
              />
            ))}
          </ul>
        </Group>
      ))}
      {count > 0 && (
        <p className="text-caption text-muted-foreground">
          {only
            ? m.study_redo_later_one({ title: only.title, from: weekdayDate(only.from), to: weekdayDate(only.to) })
            : m.study_redo_later({ count })}
        </p>
      )}
      {deadlineFacts(preview.plans).map((fact) => (
        <p key={fact.key} className="rounded-md bg-muted px-sm py-xs">
          <span className="block text-label font-semibold">{fact.title}</span>
          <span className="block text-caption text-muted-foreground tabular-nums">{fact.text}</span>
        </p>
      ))}
    </>
  );
}

export function RedoWaiting() {
  return (
    <output aria-label={m.study_redo_waiting()} className="flex flex-col gap-md motion-safe:animate-loading-in">
      {[4, 2].map((rows) => (
        <span key={rows} aria-hidden="true" className="flex flex-col">
          <span className="flex items-center justify-between pb-2xs">
            <Bone className="h-md w-3xl rounded-sm" />
            <Bone className="h-sm w-2xl rounded-sm" />
          </span>
          {Array.from({ length: rows }, (_, index) => (
            <span key={index} className="study-redo-row flex items-center gap-xs">
              <Bone className="size-icon-sm rounded-full" />
              <Bone className="h-sm w-1/2 rounded-sm" />
              <Bone className="ml-auto h-sm w-xl rounded-sm" />
            </span>
          ))}
        </span>
      ))}
    </output>
  );
}
