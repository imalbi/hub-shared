// The oral exam's page (plan 279 B): the card on top of Ripasso, then one screen at a time in place of the tab.
// The server holds the session; the only page state is whether it is shown and which judgment he has not left yet.
import { useEffect, useId, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SpeakerHighIcon, XIcon } from '@phosphor-icons/react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Bone } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { MODAL_ROOT, useModal } from '../../apps/web/src/components/ui/modal.ts';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { Textarea } from '../../apps/web/src/components/ui/textarea.tsx';
import { TogglePills } from '../../apps/web/src/components/ui/toggle-pills.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { PhoneVoiceBar, PhoneVoiceButton, usePhoneVoice } from '../../apps/web/src/shell/phone-voice.tsx';
import { m } from './copy.ts';
import { EXAM_FOLDER, examFolders } from './exam.ts';
import { MaterialAction } from './material.tsx';
import { useStudyTRPC, type StudyExamTurn, type StudyExamView, type StudySubject } from './use-study.ts';
import { IconButton } from '../../apps/web/src/components/ui/button.tsx';

const COUNTS = [3, 5, 10];
const ANSWER_MAX = 4000;
type Request = { planId: string; subjectId: string; questions: number };
type Choice = { subject: string; questions: number };
type Failure = { code: string | undefined; message: string; subjectId: string } | null;
type Judged = Extract<NonNullable<StudyExamTurn['judgment']>, { available: true }>;

const draftKey = (turnId: string) => `study.exam.draft.${turnId}`;
/** A new question, judgment or summary takes the focus as it appears. */
const focusHere = (element: HTMLElement | null) => element?.focus();

export function StudyExam({ subjects, children }: { subjects: StudySubject[]; children: ReactNode }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const current = useQuery(trpc.exam.current.queryOptions(undefined, { meta: { inlineError: true } }));
  const [live, setLive] = useState(false);
  // Held here: the card is gone while a start runs and comes back if it fails.
  const choice = useState({ subject: '', questions: 5 });
  const start = useMutation(
    trpc.exam.start.mutationOptions({
      onSuccess: (view) => queries.setQueryData(trpc.exam.current.queryKey(), view),
      onError: () => {
        setLive(false);
        void queries.invalidateQueries({ queryKey: trpc.exam.current.queryKey() });
      },
    }),
  );
  const begin = (request: Request) => {
    setLive(true);
    start.mutate(request);
  };
  if (live)
    return (
      <ExamSession session={current.data} starting={start.isPending} onStart={begin} onLeave={() => setLive(false)} />
    );
  return (
    <div className="flex flex-col gap-lg">
      {/* Who may not read the session (a paired deck) gets the tab without the card. */}
      {!current.isError && (
        <ExamCard
          subjects={subjects}
          choice={choice}
          session={current.data}
          failure={
            start.error
              ? {
                  code: start.error.data?.code,
                  message: start.error.message,
                  subjectId: start.variables.subjectId,
                }
              : null
          }
          onStart={begin}
        />
      )}
      {children}
    </div>
  );
}

function failureText(failure: NonNullable<Failure>, subjects: StudySubject[]) {
  if (failure.code === 'CONFLICT') return m.study_exam_other_open();
  if (failure.message === 'IA non impostata') return m.study_exam_no_ai();
  if (failure.code === 'PRECONDITION_FAILED')
    return m.study_exam_no_material({
      subject: subjects.find((item) => item.id === failure.subjectId)?.label ?? '',
    });
  return m.study_exam_start_failed();
}

/** Without `subjects` it keeps its place while Ripasso loads. */
export function ExamCard({
  subjects,
  choice,
  session,
  failure = null,
  onStart,
}: {
  subjects?: StudySubject[];
  choice?: [Choice, (next: Choice) => void];
  session?: StudyExamView | null | undefined;
  failure?: Failure;
  onStart?: (request: Request) => void;
}) {
  const titleId = useId();
  const [{ subject: picked, questions }, choose] = choice ?? [{ subject: '', questions: 5 }, () => {}];
  const trpc = useStudyTRPC();
  const library = useQuery(
    trpc.library.queryOptions(undefined, { enabled: subjects !== undefined, meta: { inlineError: true } }),
  );
  const folders = examFolders(library.data ?? []).map(({ id, name, files }) => ({
    key: `${EXAM_FOLDER}:${id}`,
    planId: EXAM_FOLDER,
    id,
    label: m.study_exam_folder_files({ name, count: files.length }),
  }));
  const folder = folders.find((item) => item.key === picked);
  const subject = folder ?? subjects?.find((item) => item.key === picked) ?? subjects?.[0];
  const open = session?.status === 'open' ? session : null;
  return (
    <section aria-labelledby={titleId} className="flex flex-col rounded-lg bg-muted p-lg">
      <div className="flex w-full max-w-dialog-md flex-col gap-sm">
        <h2 id={titleId} className="text-title">
          {m.study_exam_title()}
        </h2>
        {failure && (
          <p role="alert" className="text-body text-danger">
            {failureText(failure, subjects ?? [])}
          </p>
        )}
        {open ? (
          <>
            <p className="text-body">{m.study_exam_open({ subject: open.subject })}</p>
            <ActionButton
              className="h-2xl"
              onClick={() => onStart?.({ planId: open.planId, subjectId: open.subjectId, questions: open.questions })}
            >
              {m.study_exam_continue()}
            </ActionButton>
          </>
        ) : (
          <>
            <p className="text-body">{m.study_exam_intro()}</p>
            <p aria-hidden="true" className="text-caps text-muted-foreground">
              {m.study_exam_subject()}
            </p>
            {subjects ? (
              <TogglePills
                className="study-exam-subjects"
                label={m.study_exam_subject()}
                options={subjects.map((item) => ({ id: item.key, label: item.label }))}
                value={subject && !folder ? [subject.key] : []}
                onValueChange={(next) =>
                  choose({ questions, subject: next.find((key) => key !== subject?.key) ?? subject?.key ?? '' })
                }
              />
            ) : (
              <Bone className="h-touch w-full rounded-full" />
            )}
            <p aria-hidden="true" className="text-caps text-muted-foreground">
              {m.study_exam_folder()}
            </p>
            {/* Always one row: folders arrive after the page and must not push the review down. */}
            <div className="flex min-h-touch flex-col justify-center">
              {folders.length > 0 ? (
                <Select
                  hideLabel
                  label={m.study_exam_folder()}
                  placeholder={m.study_exam_folder_pick()}
                  options={folders.map((item) => ({ value: item.key, label: item.label }))}
                  value={folder?.key ?? null}
                  onValueChange={(key) => choose({ questions, subject: key })}
                />
              ) : library.isPending ? (
                <Bone className="h-touch w-full rounded-full" />
              ) : (
                <p className="text-body text-muted-foreground">{m.study_exam_folder_none()}</p>
              )}
            </div>
            <p aria-hidden="true" className="text-caps text-muted-foreground">
              {m.study_exam_count()}
            </p>
            <TogglePills<number>
              fill
              label={m.study_exam_count()}
              options={COUNTS.map((count) => ({ id: count, label: String(count) }))}
              value={[questions]}
              onValueChange={(next) =>
                choose({ subject: picked, questions: next.find((count) => count !== questions) ?? questions })
              }
            />
            <ActionButton
              className="h-2xl"
              disabled={!subject}
              onClick={() => {
                if (subject) onStart?.({ planId: subject.planId, subjectId: subject.id, questions });
              }}
            >
              {m.study_exam_begin()}
            </ActionButton>
            <p className="text-label text-muted-foreground">{m.study_exam_privacy()}</p>
          </>
        )}
      </div>
    </section>
  );
}

function ExamSession({
  session,
  starting,
  onStart,
  onLeave,
}: {
  session: StudyExamView | null | undefined;
  starting: boolean;
  onStart: (request: Request) => void;
  onLeave: () => void;
}) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const set = (view: StudyExamView | null) => queries.setQueryData(trpc.exam.current.queryKey(), view);
  /** The turn whose judgment stays on screen until he taps on: the server has the next question ready before that. */
  const [held, setHeld] = useState<string | null>(null);
  const answer = useMutation(
    trpc.exam.answer.mutationOptions({
      onSuccess: (view, { turnId }) => {
        localStorage.removeItem(draftKey(turnId));
        set(view);
      },
      onError: () => queries.invalidateQueries({ queryKey: trpc.exam.current.queryKey() }),
    }),
  );
  const skip = useMutation(trpc.exam.skip.mutationOptions({ meta: { inlineError: true }, onSuccess: set }));
  const stop = useMutation(trpc.exam.stop.mutationOptions({ meta: { inlineError: true } }));

  // While "Altre domande" starts, the closed session still in the cache is not this one.
  const own = session && !(starting && session.status !== 'open') ? session : null;
  const close = () =>
    stop.mutate(undefined, {
      onSuccess: (view) => {
        setHeld(null);
        set(view);
        const answered = view?.turns.some((turn) => !turn.followUp && turn.answer !== null);
        if (!own || view?.id !== own.id || !answered) onLeave();
      },
    });
  const send = (turnId: string, text: string) => {
    setHeld(turnId);
    answer.mutate({ turnId, text });
  };

  const heldTurn = own?.turns.find((turn) => turn.id === held);
  const judgment = heldTurn?.judgment;
  const last = own?.turns.at(-1);
  const pending = own?.status === 'open' && last && last.judgment === null ? last : undefined;
  const failed = stop.isError || skip.isError;

  function screen(): { announce: string; content: ReactNode } {
    if (own && heldTurn && judgment && (judgment.available || judgment.reason !== 'skipped')) {
      const followUp = pending?.followUp && pending.number === heldTurn.number ? pending : undefined;
      return {
        announce: judgment.available
          ? m.study_exam_outcome({ outcome: judgment.outcome })
          : judgment.reason === 'model'
            ? m.study_exam_model_silent()
            : m.study_exam_unjudged_quote(),
        content: (
          <JudgmentScreen
            key={heldTurn.id}
            session={own}
            turn={heldTurn}
            followUp={followUp}
            retrying={answer.isPending && !judgment.available}
            retryFailed={answer.isError}
            onClose={close}
            onRetry={() => send(heldTurn.id, heldTurn.answer ?? '')}
            onNext={() => setHeld(null)}
            onSkip={(turnId) => {
              setHeld(null);
              skip.mutate({ turnId });
            }}
          />
        ),
      };
    }
    if (own && pending && !skip.isPending) {
      const judging = answer.isPending && answer.variables.turnId === pending.id;
      return {
        announce: judging ? m.study_exam_judging() : '',
        content: (
          <QuestionScreen
            key={pending.id}
            session={own}
            turn={pending}
            judging={judging}
            sendFailed={answer.isError && answer.variables.turnId === pending.id}
            actionFailed={failed}
            onClose={close}
            onSend={(text) => send(pending.id, text)}
            onSkip={() => skip.mutate({ turnId: pending.id })}
          />
        ),
      };
    }
    if (own?.status === 'closed')
      return {
        announce: '',
        content: (
          <SummaryScreen
            session={own}
            onLeave={onLeave}
            onMore={() => {
              setHeld(null);
              onStart({ planId: own.planId, subjectId: own.subjectId, questions: own.questions });
            }}
          />
        ),
      };
    const waiting = !own || starting || answer.isPending || skip.isPending;
    const message = waiting
      ? m.study_exam_asking()
      : own.problem === 'quote'
        ? m.study_exam_no_question()
        : m.study_exam_model_silent();
    return {
      announce: message,
      content: (
        <>
          <TopBar label={m.study_exam_close()} onClose={close}>
            <span />
          </TopBar>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-sm text-center">
            {waiting && (
              <span
                aria-hidden="true"
                className="size-md rounded-full border-2 border-muted-foreground border-t-transparent motion-safe:animate-spin"
              />
            )}
            <p className="text-title">{message}</p>
            {!waiting && <p className="text-body text-muted-foreground">{m.study_exam_nothing_lost()}</p>}
            {failed && <Alert>{m.study_exam_action_failed()}</Alert>}
          </div>
          {!waiting && (
            <ActionButton
              className="h-2xl shrink-0"
              onClick={() => onStart({ planId: own.planId, subjectId: own.subjectId, questions: own.questions })}
            >
              {m.study_retry()}
            </ActionButton>
          )}
        </>
      ),
    };
  }

  const { announce, content } = screen();
  return (
    <Shell onLeave={onLeave}>
      {content}
      <output aria-live="polite" className="sr-only">
        {announce}
      </output>
    </Shell>
  );
}

function Shell({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  if (useNarrow()) return <PhoneShell onLeave={onLeave}>{children}</PhoneShell>;
  return (
    <section aria-label={m.study_exam_title()} className="study-exam-desk flex flex-1 flex-col gap-lg">
      {children}
    </section>
  );
}

/** Over the tabs and the phone's bar. Escape leaves the session open: only the cross closes it. */
function PhoneShell({ onLeave, children }: { onLeave: () => void; children: ReactNode }) {
  const { dialog } = useModal(true, onLeave);
  return (
    <dialog ref={dialog} aria-label={m.study_exam_title()} className={MODAL_ROOT}>
      <div
        data-modal-panel=""
        tabIndex={-1}
        className="study-exam-phone flex h-full flex-col gap-md bg-background px-md outline-none"
      >
        {children}
      </div>
    </dialog>
  );
}

function TopBar({ label, onClose, children }: { label: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="flex min-h-touch shrink-0 items-center justify-between gap-md">
      {children}
      <IconButton variant="outline" label={label} onClick={onClose}>
        <XIcon className="size-icon-sm" aria-hidden="true" />
      </IconButton>
    </div>
  );
}

function Progress({ session, turn, onClose }: { session: StudyExamView; turn: StudyExamTurn; onClose: () => void }) {
  const narrow = useNarrow();
  return (
    <TopBar label={m.study_exam_close()} onClose={onClose}>
      <div className="flex min-w-0 items-center gap-md">
        {!narrow && <span className="text-caps text-muted-foreground">{session.subject}</span>}
        <span className="sr-only">{m.study_exam_progress({ number: turn.number, total: session.questions })}</span>
        <span aria-hidden="true" className="flex gap-2xs">
          {Array.from({ length: session.questions }, (_, index) => (
            <span
              key={index}
              className={`h-2xs w-lg rounded-full ${index < turn.number ? 'bg-foreground' : 'bg-muted'}`}
            />
          ))}
        </span>
      </div>
    </TopBar>
  );
}

/** The scrolling part of a screen, with its actions held at the bottom. On the desk, a second column beside it. */
function Body({ footer, aside, children }: { footer?: ReactNode; aside?: ReactNode; children: ReactNode }) {
  const narrow = useNarrow();
  const column = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-md">
      <div className="flex min-h-0 flex-1 flex-col gap-md overflow-y-auto">{children}</div>
      {footer && <div className="flex shrink-0 flex-col gap-xs">{footer}</div>}
    </div>
  );
  if (narrow) return column;
  return (
    <div className="study-exam-columns min-h-0 flex-1">
      {column}
      {aside}
    </div>
  );
}

function Alert({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-label text-danger">
      {children}
    </p>
  );
}

function subscribeVoices(onChange: () => void) {
  window.speechSynthesis?.addEventListener('voiceschanged', onChange);
  return () => window.speechSynthesis?.removeEventListener('voiceschanged', onChange);
}
/** An Italian voice of the device itself: the others send the text to whoever makes the browser. */
const italianVoice = () =>
  window.speechSynthesis?.getVoices().find((voice) => voice.localService && voice.lang.startsWith('it')) ?? null;

/** Reads the question aloud; absent where the device has no Italian voice. */
function ListenButton({ text }: { text: string }) {
  const voice = useSyncExternalStore(subscribeVoices, italianVoice);
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  if (!voice) return null;
  return (
    <IconButton
      label={m.study_exam_listen()}
      title={m.study_exam_listen()}
      onClick={() => {
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.voice = voice;
        utterance.lang = voice.lang;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(utterance);
      }}
    >
      <SpeakerHighIcon className="size-icon" aria-hidden="true" />
    </IconButton>
  );
}

function QuestionScreen({
  session,
  turn,
  judging,
  sendFailed,
  actionFailed,
  onClose,
  onSend,
  onSkip,
}: {
  session: StudyExamView;
  turn: StudyExamTurn;
  judging: boolean;
  sendFailed: boolean;
  actionFailed: boolean;
  onClose: () => void;
  onSend: (text: string) => void;
  onSkip: () => void;
}) {
  const narrow = useNarrow();
  const [text, setText] = useState(() => localStorage.getItem(draftKey(turn.id)) ?? turn.answer ?? '');
  const write = (value: string) => {
    setText(value);
    localStorage.setItem(draftKey(turn.id), value);
  };
  const voice = usePhoneVoice({
    // The draft, not `text`: he may have typed while the recording was being transcribed.
    onTranscript: (said) => {
      const written = localStorage.getItem(draftKey(turn.id)) ?? turn.answer ?? '';
      write([written.trim(), said].filter(Boolean).join(' ').slice(0, ANSWER_MAX));
    },
  });
  return (
    <>
      <Progress session={session} turn={turn} onClose={onClose} />
      <Body
        footer={
          <>
            {sendFailed && <Alert>{m.study_exam_send_failed()}</Alert>}
            {actionFailed && <Alert>{m.study_exam_action_failed()}</Alert>}
            <div className="flex gap-xs">
              <ActionButton
                variant="outline"
                className="h-2xl flex-1"
                disabled={judging}
                onClick={() => (turn.followUp ? onSkip() : onSend('non lo so'))}
              >
                {turn.followUp ? m.study_exam_skip() : m.study_exam_pass()}
              </ActionButton>
              <ActionButton
                className="h-2xl flex-1"
                disabled={!judging && !text.trim()}
                status={judging ? 'pending' : 'idle'}
                labels={{ pending: m.study_exam_judging() }}
                onClick={() => onSend(text.trim())}
              >
                {m.study_exam_reply()}
              </ActionButton>
            </div>
          </>
        }
      >
        {(narrow || turn.followUp) && (
          <p className="text-caps text-muted-foreground">
            {[narrow && session.subject, turn.followUp && m.study_exam_extra()].filter(Boolean).join(' · ')}
          </p>
        )}
        <h2
          ref={focusHere}
          tabIndex={-1}
          data-initial-focus=""
          className={`font-medium outline-none ${narrow ? 'text-title' : 'text-heading'}`}
        >
          {turn.question}
        </h2>
        <Textarea
          className="study-exam-answer shrink-0"
          aria-label={m.study_exam_answer_label()}
          hint={m.study_exam_hint()}
          minRows={narrow ? 7 : 5}
          maxLength={ANSWER_MAX}
          showCount={false}
          readOnly={judging}
          value={text}
          onValueChange={write}
        />
        <div className="relative h-touch shrink-0">
          <div inert={voice.active} className={`flex items-center gap-xs ${voice.active ? 'invisible' : ''}`}>
            <PhoneVoiceButton voice={voice} pcOffline={false} disabled={judging} />
            <ListenButton text={turn.question} />
          </div>
          <PhoneVoiceBar voice={voice} />
        </div>
      </Body>
    </>
  );
}

function SaveButton({ turn }: { turn: StudyExamTurn }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const save = useMutation(
    trpc.exam.saveError.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
  return (
    <>
      <ActionButton
        variant="outline"
        className="h-2xl w-full"
        disabled={turn.errorId !== null}
        status={save.isPending ? 'pending' : 'idle'}
        labels={{ pending: m.study_exam_saving() }}
        onClick={() => save.mutate({ turnId: turn.id })}
      >
        {turn.errorId ? m.study_exam_saved() : m.study_exam_save()}
      </ActionButton>
      {save.isError && <Alert>{m.study_exam_save_failed()}</Alert>}
    </>
  );
}

function Said({ label, children }: { label: string; children: string }) {
  if (!children) return null;
  return (
    <div className="min-w-0">
      <h3 className="text-label text-muted-foreground">{label}</h3>
      <p className="text-body">{children}</p>
    </div>
  );
}

function Verdict({ judgment }: { judgment: Judged }) {
  const narrow = useNarrow();
  return (
    <>
      <h2 ref={focusHere} tabIndex={-1} data-initial-focus="" className="text-heading outline-none">
        {m.study_exam_outcome({ outcome: judgment.outcome })}
      </h2>
      <div className={`flex gap-md ${narrow ? 'flex-col' : '*:flex-1'}`}>
        <Said label={m.study_exam_right()}>{judgment.right}</Said>
        <Said label={m.study_exam_missing()}>{judgment.missing}</Said>
      </div>
      <Said label={m.study_exam_unsettled()}>{judgment.unsettled}</Said>
    </>
  );
}

function JudgmentScreen({
  session,
  turn,
  followUp,
  retrying,
  retryFailed,
  onClose,
  onRetry,
  onNext,
  onSkip,
}: {
  session: StudyExamView;
  turn: StudyExamTurn;
  followUp: StudyExamTurn | undefined;
  retrying: boolean;
  retryFailed: boolean;
  onClose: () => void;
  onRetry: () => void;
  onNext: () => void;
  onSkip: (turnId: string) => void;
}) {
  const narrow = useNarrow();
  const judgment = turn.judgment?.available ? turn.judgment : null;
  const missed = judgment && judgment.outcome !== 'centrata' && session.planId !== EXAM_FOLDER;
  const source = judgment && m.study_exam_source({ file: turn.file, page: judgment.page });
  const footer = followUp ? (
    <div className={`flex gap-sm rounded-lg bg-muted p-md ${narrow ? 'flex-col' : 'items-center'}`}>
      <div className="min-w-0 flex-1">
        <p className="text-label text-muted-foreground">{m.study_exam_extra()}</p>
        <p className="text-body">{followUp.question}</p>
      </div>
      <div className="flex gap-xs">
        <ActionButton variant="outline" className="h-2xl flex-1" onClick={() => onSkip(followUp.id)}>
          {m.study_exam_skip()}
        </ActionButton>
        <ActionButton className="h-2xl flex-1" onClick={onNext}>
          {m.study_exam_reply()}
        </ActionButton>
      </div>
    </div>
  ) : (
    <ActionButton className="h-2xl" variant={judgment ? 'primary' : 'outline'} onClick={onNext}>
      {session.status === 'closed' ? m.study_exam_to_summary() : m.study_exam_next()}
    </ActionButton>
  );
  const quote = judgment && (
    <blockquote className="border-l-2 border-accent pl-sm">
      <p className={narrow ? 'text-body' : 'text-title font-medium'}>{m.study_exam_quote({ quote: judgment.quote })}</p>
      {narrow && <footer className="text-label text-muted-foreground">{source}</footer>}
    </blockquote>
  );
  return (
    <>
      <Progress session={session} turn={turn} onClose={onClose} />
      <Body
        footer={footer}
        aside={
          judgment && (
            <div className="flex min-w-0 flex-col gap-lg rounded-lg bg-muted p-lg">
              <h3 className="text-caps text-muted-foreground">{source}</h3>
              <div className="flex min-h-0 flex-1 flex-col justify-center">{quote}</div>
              <div className="flex flex-wrap items-start gap-xs">
                {missed && (
                  <div className="flex min-w-0 flex-1 flex-col gap-xs">
                    <SaveButton turn={turn} />
                  </div>
                )}
                <div className="study-exam-pdf flex flex-1 flex-col gap-xs">
                  <MaterialAction
                    path={turn.path}
                    folder={turn.folder}
                    page={judgment.page}
                    label={m.study_exam_open_pdf()}
                  />
                </div>
              </div>
            </div>
          )
        }
      >
        {!narrow && (
          <>
            <p className="text-heading font-medium">{turn.question}</p>
            <p className="rounded-lg border border-border bg-background p-md text-body whitespace-pre-wrap">
              {turn.answer}
            </p>
          </>
        )}
        {judgment ? (
          <Verdict judgment={judgment} />
        ) : (
          <>
            <h2 ref={focusHere} tabIndex={-1} data-initial-focus="" className="text-heading outline-none">
              {turn.judgment && !turn.judgment.available && turn.judgment.reason === 'model'
                ? m.study_exam_model_silent()
                : m.study_exam_unjudged_quote()}
            </h2>
            {narrow && (
              <>
                <p className="text-body">{turn.question}</p>
                <Said label={m.study_exam_answer_label()}>{turn.answer ?? ''}</Said>
              </>
            )}
            {retryFailed && <Alert>{m.study_exam_send_failed()}</Alert>}
            <ActionButton
              className="h-2xl shrink-0"
              status={retrying ? 'pending' : 'idle'}
              labels={{ pending: m.study_exam_judging() }}
              onClick={onRetry}
            >
              {m.study_retry()}
            </ActionButton>
          </>
        )}
        {narrow && quote}
        {narrow && missed && <SaveButton turn={turn} />}
      </Body>
    </>
  );
}

const missedOutcome = (turn: StudyExamTurn) => turn.judgment?.available && turn.judgment.outcome !== 'centrata';

function Rows({ turns }: { turns: StudyExamTurn[] }) {
  return (
    <ul className="shrink-0 rounded-lg bg-muted px-md">
      {turns.map((turn) => (
        <li key={turn.id} className="flex gap-md border-border py-sm not-first:border-t">
          <div className="min-w-0 flex-1">
            <p className="text-body">{turn.question}</p>
            {missedOutcome(turn) && turn.judgment?.available && (
              <p className="text-label text-muted-foreground">
                {m.study_exam_source({ file: turn.file, page: turn.judgment.page })}
                {turn.errorId && ` · ${m.study_exam_saved()}`}
              </p>
            )}
          </div>
          <span className="shrink-0 text-label text-muted-foreground">
            {turn.judgment?.available
              ? m.study_exam_outcome({ outcome: turn.judgment.outcome })
              : m.study_exam_unjudged()}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SummaryScreen({
  session,
  onLeave,
  onMore,
}: {
  session: StudyExamView;
  onLeave: () => void;
  onMore: () => void;
}) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const save = useMutation(
    trpc.exam.saveError.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
  const [saving, setSaving] = useState(false);
  // Follow-ups only dig into an incomplete answer, so the main questions already name everything missed.
  const answered = session.turns.filter((turn) => !turn.followUp && turn.answer !== null);
  const missed = answered.filter(missedOutcome);
  const others = answered.filter((turn) => !missedOutcome(turn));
  const unsaved = missed.filter((turn) => !turn.errorId);
  async function saveAll() {
    setSaving(true);
    async function attempt() {
      for (const turn of unsaved) await save.mutateAsync({ turnId: turn.id });
    }
    await attempt()
      .catch(() => {
        // `save.isError` says so; the ones already saved stay marked.
      })
      .finally(() => {
        setSaving(false);
      });
  }
  return (
    <>
      <TopBar label={m.study_exam_leave()} onClose={onLeave}>
        <h2 ref={focusHere} tabIndex={-1} data-initial-focus="" className="text-heading outline-none">
          {missed.length ? m.study_exam_review() : m.study_exam_nothing_to_review()}
        </h2>
      </TopBar>
      <Body
        footer={
          <ActionButton className="h-2xl" onClick={onMore}>
            {m.study_exam_more({ count: session.questions })}
          </ActionButton>
        }
      >
        {missed.length > 0 && (
          <>
            <Rows turns={missed} />
            {/* The error log is kept by study day: a folder has none. */}
            {session.planId !== EXAM_FOLDER && (
              <ActionButton
                variant="outline"
                className="h-2xl shrink-0"
                disabled={!unsaved.length}
                status={saving ? 'pending' : 'idle'}
                labels={{ pending: m.study_exam_saving() }}
                onClick={() => void saveAll()}
              >
                {unsaved.length ? m.study_exam_save_all() : m.study_exam_saved_all()}
              </ActionButton>
            )}
            {save.isError && <Alert>{m.study_exam_save_failed()}</Alert>}
          </>
        )}
        {others.length > 0 && (
          <>
            {missed.length > 0 && <h3 className="text-caps text-muted-foreground">{m.study_exam_others()}</h3>}
            <Rows turns={others} />
          </>
        )}
      </Body>
    </>
  );
}
