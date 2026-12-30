import { notifyManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createTRPCOptionsProxy, type ofFeatureFlags } from '@trpc/tanstack-react-query';
import type { AnyRouter, inferRouterOutputs } from '../../apps/web/src/lib/module-client.ts';
import { useEffect, useState } from 'react';
import type { studyModule } from './server.ts';
import { createModuleClient } from '../../apps/web/src/lib/module-client.ts';

type StudyRouter = Extract<ReturnType<typeof studyModule.create>['router'], AnyRouter>;
export type StudyIndex = NonNullable<inferRouterOutputs<StudyRouter>['index']>;
export type StudyHeader = inferRouterOutputs<StudyRouter>['active'][number];
export type StudyDayBody = inferRouterOutputs<StudyRouter>['daysById'][number];
export type StudyProgressRow = inferRouterOutputs<StudyRouter>['progress'][number];
export type StudyError = inferRouterOutputs<StudyRouter>['errors'][number];
export type StudyResource = inferRouterOutputs<StudyRouter>['resources'][number];
export type StudyBacklogEntry = inferRouterOutputs<StudyRouter>['backlog'][number];
export type StudyReview = inferRouterOutputs<StudyRouter>['review'];
export type StudyPlacement = inferRouterOutputs<StudyRouter>['placement'];
export type StudyRedoPreview = inferRouterOutputs<StudyRouter>['redoPreview'];
export type StudyExamView = NonNullable<inferRouterOutputs<StudyRouter>['exam']['current']>;
export type StudyExamTurn = StudyExamView['turns'][number];
export type StudyPlanDeadline = StudyPlacement['deadlines'][number];
export type StudyDay = StudyIndex['days'][number] | StudyIndex['hiddenDays'][number];
export const studyClient = createModuleClient<typeof studyModule>('study');

/** Every subject of the active plans, keyed `<planId>:<subjectId>` like the server's index (decision 15). */
export type StudySubject = { key: string; planId: string; id: string; name: string; label: string };
export function studySubjects(headers: StudyHeader[]): StudySubject[] {
  return headers.flatMap((header) =>
    header.subjects.map((subject) => ({
      key: `${header.id}:${subject.id}`,
      planId: header.id,
      id: subject.id,
      name: subject.name,
      // One plan: the subject's name. Several: the plan names its course, plus the subject when it has more than one.
      label:
        headers.length === 1
          ? subject.name
          : header.subjects.length === 1
            ? header.title
            : `${header.title} · ${subject.name}`,
    })),
  );
}

/** Subject shades for the day strip and the row marks, by subject position: greys only (AGENTS.md aesthetic). */
const shades = ['bg-foreground/30', 'bg-foreground/10', 'bg-foreground/50', 'bg-foreground/20'];
export function subjectShade(subjects: StudySubject[], key: string) {
  return shades[
    Math.max(
      0,
      subjects.findIndex((item) => item.key === key),
    ) % shades.length
  ];
}

/** The web build can be served before the backend restarts: settings from an older server have no `daysOff`. */
export function placementOptions(trpc: ReturnType<typeof useStudyTRPC>) {
  return trpc.placement.queryOptions(undefined, {
    select: (placement: StudyPlacement): StudyPlacement => {
      const daysOff: string[] | undefined = placement.settings.daysOff;
      const deadlines: StudyPlanDeadline[] | undefined = placement.deadlines;
      const pace: StudyPlacement['pace'] | undefined = placement.pace;
      const dayMinutes: StudyPlacement['dayMinutes'] | undefined = placement.dayMinutes;
      const redo: StudyPlacement['redo'] | undefined = placement.redo;
      const tomorrow: StudyPlacement['tomorrow'] | undefined = placement.tomorrow;
      return {
        ...placement,
        dayMinutes: dayMinutes ?? null,
        redo: redo ?? null,
        tomorrow: tomorrow ?? { date: '', minutes: null, studies: false },
        deadlines: deadlines ?? [],
        pace: pace ?? { status: 'few-data', doneMinutes: 0, plannedMinutes: 0, perWeek: 0, days: 0, plans: [] },
        settings: { ...placement.settings, daysOff: daysOff ?? [] },
      };
    },
  });
}

export function useStudyTRPC() {
  const queryClient = useQueryClient();
  return createTRPCOptionsProxy<StudyRouter, ofFeatureFlags<{ keyPrefix: true }>>({
    client: studyClient,
    queryClient,
    keyPrefix: 'study',
  });
}

type StepDraft = {
  values: Record<string, boolean>;
  failed: Record<string, boolean>;
  /** Replaced, never changed in place: the React Compiler would keep showing the old one. */
  pending: ReadonlySet<string>;
  listeners: Set<() => void>;
};
const stepDrafts = new Map<string, StepDraft>();
function getStepDraft(key: string) {
  const value = stepDrafts.get(key) ?? {
    values: {},
    failed: {},
    pending: new Set<string>(),
    listeners: new Set<() => void>(),
  };
  stepDrafts.set(key, value);
  return value;
}
function notifyDraft(draft: StepDraft) {
  for (const listener of draft.listeners) listener();
}
function startStep(draft: StepDraft, id: string, done: boolean) {
  draft.pending = new Set(draft.pending).add(id);
  draft.values = { ...draft.values, [id]: done };
  notifyDraft(draft);
}
function failStep(draft: StepDraft, id: string, done: boolean) {
  draft.failed = { ...draft.failed, [id]: done };
  notifyDraft(draft);
}
function clearFailedStep(draft: StepDraft, id: string) {
  const next = { ...draft.failed };
  delete next[id];
  draft.failed = next;
  notifyDraft(draft);
}
function clearStep(draft: StepDraft, id: string, done: boolean) {
  if (draft.values[id] === done) {
    const next = { ...draft.values };
    delete next[id];
    draft.values = next;
    notifyDraft(draft);
  }
}

export function useCurrentStudyDay() {
  const trpc = useStudyTRPC();
  const headers = useQuery(trpc.active.queryOptions(undefined, { meta: { inlineError: true } }));
  const index = useQuery(trpc.index.queryOptions(undefined, { meta: { inlineError: true } }));
  const progress = useQuery(trpc.progress.queryOptions(undefined, { meta: { inlineError: true } }));
  const placement = useQuery({ ...placementOptions(trpc), meta: { inlineError: true } });
  const block = placement.data?.days
    .find((item) => item.date === placement.data?.today)
    ?.blocks.find((item) => item.openSteps > 0);
  const key = block ? `${block.planId}/${block.dayId}` : undefined;
  const body = useQuery(
    trpc.daysById.queryOptions({ keys: key ? [key] : [] }, { enabled: !!key, meta: { inlineError: true } }),
  );
  const isError = headers.isError || index.isError || progress.isError || placement.isError || body.isError;
  const isPending =
    headers.isPending || index.isPending || progress.isPending || placement.isPending || Boolean(key && body.isPending);
  const source = body.data?.[0];
  const day =
    source && block
      ? { ...source, title: block.title, blocks: source.blocks.filter((item) => item.id === block.id) }
      : undefined;
  const header = headers.data?.find((item) => item.id === day?.planId);
  const current = index.data?.days.find((item) => item.key === day?.key);
  const subjects = headers.data ? studySubjects(headers.data) : [];
  const subjectInfo = subjects.find((item) => item.key === current?.subject);
  return {
    isPending,
    isError,
    headers: headers.data,
    index: index.data,
    records: progress.data,
    day,
    header,
    current,
    subjects,
    subjectInfo,
    block,
  };
}

export function useStudySteps(day: StudyDayBody, records: StudyProgressRow[]) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const draft = getStepDraft(day.key);
  const [, refresh] = useState(0);
  useEffect(() => {
    const bump = () => refresh((value) => value + 1);
    draft.listeners.add(bump);
    return () => {
      draft.listeners.delete(bump);
    };
  }, [draft]);
  const step = useMutation(trpc.setStep.mutationOptions({ meta: { inlineError: true } }));
  const own = records.filter((item) => item.planId === day.planId);
  const allSteps = day.blocks.flatMap((block) => block.steps);
  const checked = new Set(
    allSteps
      .filter(
        (item) =>
          draft.values[item.id] ?? own.some((row) => row.kind === 'step' && row.id === item.id && row.value === 'done'),
      )
      .map((item) => item.id),
  );
  return {
    allSteps,
    checked,
    pending: draft.pending,
    failed: draft.failed,
    saveStep: (id: string, done: boolean) => {
      if (draft.pending.has(id)) return;
      startStep(draft, id, done);
      void step
        .mutateAsync({ key: day.key, id, done })
        .then(
          async () => {
            clearFailedStep(draft, id);
            await queries.invalidateQueries();
            // Queued behind the news of the fresh data: dropped earlier, the old step is back for an instant and takes
            // the next click.
            notifyManager.schedule(() => clearStep(draft, id, done));
          },
          () => {
            failStep(draft, id, done);
          },
        )
        .finally(() => {
          draft.pending = new Set([...draft.pending].filter((item) => item !== id));
          notifyDraft(draft);
        });
    },
  };
}
