// The oral exam on the server: the session survives a closed page and a restart. Owner only, reads included.
import { randomInt, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { desc, eq } from '../../apps/server/src/core/module-db.ts';
import { PQueue, TRPCError, z, type LlmCapability } from '../../apps/server/src/core/module.ts';
import type { Run } from '../../apps/server/src/core/exec.ts';
import { pdfText } from '../../apps/server/src/core/pdf-text.ts';
import { ownerProcedure, router } from '../../apps/server/src/core/trpc.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { m } from './copy.ts';
import { askQuestion, judgeAnswer, judgmentSchema } from './exam-model.ts';
import {
  EXAM_FOLDER,
  MAX_FOLDER_FILES,
  examFolders,
  isDontKnow,
  orderGroups,
  pageGroups,
  pageKey,
  sessionStep,
  type ExamFile,
  type PageGroup,
} from './exam.ts';
import { serializeError } from './errors.ts';
import { listMaterials, resolveMaterial } from './library.ts';
import { planShape } from './plan.ts';
import { activeHeaders } from './read.ts';
import { readResources, resourceScope } from './resources.ts';
import { days, examSessions, examTurns, progress } from './schema.ts';

const RECENT_STUDY_MS = 14 * 24 * 60 * 60 * 1000;
/** Questions dropped in a row before the session stops asking until the next call. */
const MAX_DROPS = 3;

const groupSchema = z.object({
  folder: z.number(),
  path: z.string(),
  file: z.string(),
  pages: z.array(z.object({ page: z.number(), text: z.string() })),
});
const storedJudgment = z.discriminatedUnion('available', [
  judgmentSchema.extend({ available: z.literal(true) }),
  // `skipped`: a follow-up he passed over. It counts as dealt with and is never an outcome.
  z.object({ available: z.literal(false), reason: z.enum(['model', 'quote', 'skipped']) }),
]);
type StoredJudgment = z.infer<typeof storedJudgment>;

type Session = typeof examSessions.$inferSelect;
type Turn = typeof examTurns.$inferSelect;

/** Fisher-Yates on a copy. */
function shuffled<T>(items: readonly T[]) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

const parseJudgment = (value: string | null) => (value === null ? null : storedJudgment.parse(JSON.parse(value)));
const parseGroup = (value: string) => groupSchema.parse(JSON.parse(value));
const parsePoints = (value: string) => z.array(z.string()).parse(JSON.parse(value));

export function createExam({
  db,
  materialDirs,
  run,
  llm,
  onErrorSaved,
}: {
  db: Db;
  materialDirs: string[];
  run: Run;
  llm: () => LlmCapability | undefined;
  onErrorSaved: (planId: string) => void;
}) {
  // One model step at a time: two taps can never ask or judge the same thing side by side.
  const queue = new PQueue({ concurrency: 1 });
  const answering = new Map<string, Promise<ReturnType<typeof view>>>();
  const closing = new AbortController();

  const latest = () => db.select().from(examSessions).orderBy(desc(examSessions.position)).limit(1).get();
  const sessionById = (id: string) => db.select().from(examSessions).where(eq(examSessions.id, id)).get();
  const turnsOf = (sessionId: string) =>
    db.select().from(examTurns).where(eq(examTurns.sessionId, sessionId)).orderBy(examTurns.position).all();
  const turnById = (id: string) => {
    const turn = db.select().from(examTurns).where(eq(examTurns.id, id)).get();
    if (!turn) throw new TRPCError({ code: 'NOT_FOUND' });
    return turn;
  };
  const stepOf = (session: Session, turns: readonly Turn[]) =>
    sessionStep(
      session.questions,
      turns.map((turn) => ({ followUp: turn.followUp, judged: turn.judgment !== null })),
    );

  /** What the page sees: never the expected points or the quote of a question still to be answered. */
  function view(session: Session | undefined) {
    if (!session) return null;
    const turns = turnsOf(session.id);
    const step = stepOf(session, turns);
    return {
      id: session.id,
      planId: session.planId,
      subjectId: session.subjectId,
      subject: session.subjectName,
      status: session.status,
      questions: session.questions,
      problem: session.problem,
      step,
      turns: turns.map((turn) => {
        const group = parseGroup(turn.pages);
        const judgment = parseJudgment(turn.judgment);
        return {
          id: turn.id,
          number: turn.number,
          followUp: turn.followUp,
          question: turn.question,
          folder: group.folder,
          path: group.path,
          file: group.file,
          page: turn.page,
          answer: turn.answer,
          judgment:
            judgment?.available === true
              ? {
                  available: true as const,
                  outcome: judgment.outcome,
                  right: judgment.right,
                  missing: judgment.missing,
                  unsettled: judgment.unsettled,
                  quote: judgment.quote,
                  page: judgment.page,
                }
              : judgment,
          errorId: turn.errorId,
        };
      }),
    };
  }

  function subjectDays(planId: string, subjectId: string) {
    return db
      .select()
      .from(days)
      .where(eq(days.planId, planId))
      .orderBy(days.position)
      .all()
      .map((row) => planShape.shape.days.element.parse(JSON.parse(row.data)))
      .filter((day) => day.subject === subjectId);
  }

  function recentPages(planId: string, subjectId: string) {
    const ticked = new Map(
      db
        .select()
        .from(progress)
        .where(eq(progress.planId, planId))
        .all()
        .filter((row) => row.kind === 'stepAt' && row.value)
        .map((row) => [row.id, Date.parse(row.value)]),
    );
    const since = Date.now() - RECENT_STUDY_MS;
    return new Set(
      subjectDays(planId, subjectId)
        .flatMap((day) => day.blocks.flatMap((block) => block.steps))
        .flatMap((step) =>
          step.file && (ticked.get(step.id) ?? 0) >= since
            ? [step.file.page ? pageKey(step.file.path, step.file.page) : step.file.path]
            : [],
        ),
    );
  }

  function askedPages(planId: string, subjectId: string) {
    const asked = new Map<string, number>();
    const rows = db
      .select({ pages: examTurns.pages, askedAt: examTurns.askedAt, session: examSessions })
      .from(examTurns)
      .innerJoin(examSessions, eq(examSessions.id, examTurns.sessionId))
      .orderBy(examTurns.position)
      .all();
    for (const row of rows) {
      if (row.session.planId !== planId || row.session.subjectId !== subjectId) continue;
      const group = parseGroup(row.pages);
      for (const { page } of group.pages) asked.set(pageKey(group.path, page), row.askedAt);
    }
    return asked;
  }

  /** What the exam is about: a subject of an active plan with its linked PDFs, or a folder with the ones inside it. */
  async function topicOf(scope: z.infer<typeof resourceScope>) {
    if (scope.planId === EXAM_FOLDER) {
      const folder = examFolders(await listMaterials(materialDirs)).find((item) => item.id === scope.subjectId);
      // Other files each time, so a long folder is covered over the exams.
      return folder && { name: folder.name, files: shuffled(folder.files).slice(0, MAX_FOLDER_FILES) };
    }
    const subject = activeHeaders(db)
      .find((header) => header.id === scope.planId)
      ?.subjects.find((item) => item.id === scope.subjectId);
    if (!subject) return undefined;
    const files = readResources(db, scope).flatMap(({ kind, folder, path }) =>
      kind === 'pdf' && folder !== null ? [{ folder, path }] : [],
    );
    return { name: subject.name, files };
  }

  async function readFiles(material: readonly { folder: number; path: string }[]) {
    const files = new Map<string, ExamFile>();
    for (const row of material) {
      if (files.has(`${row.folder}:${row.path}`)) continue;
      try {
        const resolved = await resolveMaterial(materialDirs, row.path, row.folder);
        const extracted = await pdfText(resolved.path, run);
        if (extracted.ok)
          files.set(`${row.folder}:${row.path}`, {
            folder: row.folder,
            path: row.path,
            file: basename(row.path),
            pages: extracted.pages,
          });
      } catch {
        // A missing or unreadable file leaves the others to be asked about.
      }
    }
    return [...files.values()];
  }

  /** Asks the next main question when one is due; closes the session when none is left. Safe to call again. */
  async function advance(sessionId: string) {
    for (let drops = 0; drops < MAX_DROPS;) {
      const session = sessionById(sessionId);
      if (!session || session.status !== 'open') return;
      const turns = turnsOf(sessionId);
      const step = stepOf(session, turns);
      const update = (values: Partial<Session>) =>
        db.update(examSessions).set(values).where(eq(examSessions.id, sessionId)).run();
      if (step === 'done') {
        update({ status: 'closed', problem: null });
        return;
      }
      if (step === 'answer') return;
      const model = llm();
      if (!model) {
        update({ problem: 'model' });
        return;
      }
      const queued = z.array(groupSchema).parse(JSON.parse(session.queue));
      const group: PageGroup = queued[session.cursor % queued.length];
      const result = await askQuestion(model, group.pages, closing.signal);
      // Stopped or shutting down while the model was thinking: nothing to add.
      if (closing.signal.aborted || sessionById(sessionId)?.status !== 'open') return;
      if (!result.ok) {
        if (result.reason === 'model') {
          update({ problem: 'model' });
          return;
        }
        drops++;
        update({ cursor: session.cursor + 1, problem: 'quote' });
        continue;
      }
      db.transaction((tx) => {
        tx.insert(examTurns)
          .values({
            id: randomUUID(),
            sessionId,
            number: turns.filter((turn) => !turn.followUp).length + 1,
            followUp: false,
            pages: JSON.stringify(group),
            question: result.value.question,
            points: JSON.stringify(result.value.points),
            quote: result.value.quote,
            page: result.value.page,
            askedAt: Date.now(),
          })
          .run();
        tx.update(examSessions)
          .set({ cursor: session.cursor + 1, problem: null })
          .where(eq(examSessions.id, sessionId))
          .run();
      });
      return;
    }
  }

  async function start({ questions, ...scope }: z.infer<typeof resourceScope> & { questions: number }) {
    const open = latest();
    if (open?.status === 'open') {
      if (open.planId !== scope.planId || open.subjectId !== scope.subjectId)
        throw new TRPCError({ code: 'CONFLICT', message: 'Another exam is open' });
      await advance(open.id);
      return view(sessionById(open.id));
    }
    const topic = await topicOf(scope);
    if (!topic) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown subject' });
    const lanes = llm()?.lanes();
    if (!lanes?.cloud && !lanes?.local)
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'IA non impostata' });
    const ordered = orderGroups(pageGroups(await readFiles(topic.files)), {
      recent: recentPages(scope.planId, scope.subjectId),
      lastAsked: askedPages(scope.planId, scope.subjectId),
    });
    if (!ordered.length) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'No readable material' });
    const id = randomUUID();
    db.insert(examSessions)
      .values({
        id,
        planId: scope.planId,
        subjectId: scope.subjectId,
        subjectName: topic.name,
        questions,
        // Room for dropped questions; a shorter list is walked again from the top once it ends.
        queue: JSON.stringify(ordered.slice(0, questions * 4)),
        createdAt: Date.now(),
      })
      .run();
    await advance(id);
    return view(sessionById(id));
  }

  async function judge(turnId: string, text: string) {
    const turn = turnById(turnId);
    const session = sessionById(turn.sessionId)!;
    const previous = parseJudgment(turn.judgment);
    // Already judged or skipped: a repeated answer changes nothing.
    if (!previous || (!previous.available && previous.reason !== 'skipped')) {
      if (previous === null && session.status !== 'open')
        throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The exam is closed' });
      // Stored before the model is asked, so a restart or a silent model loses nothing.
      db.update(examTurns).set({ answer: text }).where(eq(examTurns.id, turnId)).run();
      const judgment = await judgmentOf(turn, text);
      if (closing.signal.aborted) return view(session);
      const turns = turnsOf(session.id);
      const followUp =
        judgment.available &&
        !turn.followUp &&
        turns.at(-1)?.id === turnId &&
        sessionById(session.id)?.status === 'open'
          ? judgment.followUp
          : null;
      db.transaction((tx) => {
        tx.update(examTurns)
          .set({ judgment: JSON.stringify(judgment) })
          .where(eq(examTurns.id, turnId))
          .run();
        if (followUp && judgment.available)
          tx.insert(examTurns)
            .values({
              ...turn,
              position: undefined,
              id: randomUUID(),
              followUp: true,
              question: followUp,
              quote: judgment.quote,
              page: judgment.page,
              answer: null,
              judgment: null,
              errorId: null,
              askedAt: Date.now(),
            })
            .run();
      });
    }
    await advance(session.id);
    return view(sessionById(session.id));
  }

  async function judgmentOf(turn: Turn, answer: string): Promise<StoredJudgment> {
    const points = parsePoints(turn.points);
    if (isDontKnow(answer))
      return {
        available: true,
        outcome: 'non-so',
        right: '',
        missing: m.study_exam_dont_know({ points: points.slice(0, 2).join('; ') }),
        unsettled: '',
        quote: turn.quote,
        page: turn.page,
        followUp: null,
      };
    const model = llm();
    if (!model) return { available: false, reason: 'model' };
    const main = turn.followUp
      ? turnsOf(turn.sessionId).find((item) => item.number === turn.number && !item.followUp)
      : undefined;
    const result = await judgeAnswer(
      model,
      {
        question: turn.question,
        points,
        pages: parseGroup(turn.pages).pages,
        answer,
        quote: turn.quote,
        page: turn.page,
        followUpOf: main?.question,
      },
      closing.signal,
    );
    return result.ok ? { available: true, ...result.value } : { available: false, reason: result.reason };
  }

  async function skip(turnId: string) {
    const turn = turnById(turnId);
    const session = sessionById(turn.sessionId)!;
    const previous = parseJudgment(turn.judgment);
    if (previous && !previous.available && previous.reason === 'skipped') return view(session);
    if (!turn.followUp || previous || session.status !== 'open')
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Only a pending follow-up can be skipped' });
    db.update(examTurns)
      .set({ judgment: JSON.stringify({ available: false, reason: 'skipped' } satisfies StoredJudgment) })
      .where(eq(examTurns.id, turnId))
      .run();
    await advance(session.id);
    return view(sessionById(session.id));
  }

  function saveError(turnId: string) {
    const turn = turnById(turnId);
    if (turn.errorId) return { id: turn.errorId };
    const judgment = parseJudgment(turn.judgment);
    if (!judgment?.available || judgment.outcome === 'centrata')
      throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Nothing was missed here' });
    const session = sessionById(turn.sessionId)!;
    const group = parseGroup(turn.pages);
    // The error log is kept by day: the one whose step opens this file, else the subject's first.
    const candidates = subjectDays(session.planId, session.subjectId);
    const day =
      candidates.find((item) =>
        item.blocks.some((block) => block.steps.some((step) => step.file?.path === group.path)),
      ) ?? candidates[0];
    if (!day) throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'The subject has no study day' });
    const id = randomUUID();
    const value = serializeError(
      {
        key: `${session.planId}/${day.id}`,
        reference: `${group.file}, pagina ${judgment.page}: ${turn.question}`.slice(0, 500),
        tried: turn.answer ?? '',
        cause: judgment.outcome === 'non-so' ? 'memory' : 'concept',
        method: `${judgment.missing}\n"${judgment.quote}"`.trim(),
        retry: null,
        result: null,
      },
      day.id,
    );
    db.transaction((tx) => {
      tx.insert(progress).values({ planId: session.planId, kind: 'error', id, value }).run();
      tx.update(examTurns).set({ errorId: id }).where(eq(examTurns.id, turnId)).run();
    });
    onErrorSaved(session.planId);
    return { id };
  }

  // `pageOnly`: not in the palette, the assistant or MCP. `ownerProcedure`: PC and owner browsers only, reads too.
  const action = (label: string, description: string) =>
    ownerProcedure.meta({ label, description, assistant: false, pageOnly: true });
  return {
    router: router({
      start: action('Inizia interrogazione', 'Start or resume an oral exam on one subject')
        .input(resourceScope.extend({ questions: z.int().min(1).max(20).default(5) }))
        .mutation(({ input }) => queue.add(() => start(input))),
      current: ownerProcedure.meta({ pageOnly: true }).query(() => view(latest())),
      answer: action('Rispondi', 'Answer the pending question of the oral exam')
        .input(z.object({ turnId: z.string().min(1), text: z.string().trim().min(1).max(4000) }))
        .mutation(({ input }) => {
          // A double tap joins the judgment already running instead of asking for a second one.
          let running = answering.get(input.turnId);
          if (!running) {
            running = queue.add(() => judge(input.turnId, input.text)).finally(() => answering.delete(input.turnId));
            answering.set(input.turnId, running);
          }
          return running;
        }),
      skip: action('Salta', 'Skip the pending follow-up question of the oral exam')
        .input(z.object({ turnId: z.string().min(1) }))
        .mutation(({ input }) => queue.add(() => skip(input.turnId))),
      // Not queued: stopping never waits for the model.
      stop: action('Chiudi interrogazione', 'Close the open oral exam').mutation(() => {
        db.update(examSessions).set({ status: 'closed' }).where(eq(examSessions.status, 'open')).run();
        return view(latest());
      }),
      saveError: action('Segna tra gli errori', 'Save what was missed in an exam answer to the study error log')
        .input(z.object({ turnId: z.string().min(1) }))
        .mutation(({ input }) => saveError(input.turnId)),
    }),
    close: async () => {
      closing.abort();
      await queue.onIdle();
    },
  };
}
