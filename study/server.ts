import { randomUUID } from 'node:crypto';
import { lstat, mkdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, eq } from '../../apps/server/src/core/module-db.ts';
import { localDay } from '../../apps/server/src/core/day.ts';
import { defineModule, TRPCError, z } from '../../apps/server/src/core/module.ts';
import { createLiveHub } from '../../apps/server/src/core/live.ts';
import { loopbackProcedure, ownerProcedure, protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import { createStudyBriefSource } from './brief-source.ts';
import { createExam } from './exam-session.ts';
import { errorInput, readErrors, readReview, serializeError } from './errors.ts';
import { createInbox, readPlan } from './inbox.ts';
import { listMaterials, createMaterialOpener, createPageReader, readMaterialPage } from './library.ts';
import { isIsoDate, toggleDayOff } from './placement.ts';
import { planShape } from './plan.ts';
import { readAvailability, readPlacement, saveAvailability } from './placement-read.ts';
import {
  applyRedo,
  applyTomorrow,
  clearTomorrow,
  MAX_DAY_MINUTES,
  previewRedo,
  previewTomorrow,
  undoRedo,
} from './redo.ts';
import { activeHeaders, GLOBAL, readDays, readDaysById, readIndex, searchDays, subjectKey } from './read.ts';
import { plans, preferences, progress } from './schema.ts';
import { savePlan } from './store.ts';
import { createStateWriter } from './state.ts';
import {
  resourceInput,
  resourceScope,
  resourceRevision,
  resourceSubjects,
  readResources,
  saveResource,
  setResourcePinned,
  deleteResource,
} from './resources.ts';
import { backlogInput, backlogStatus, deleteBacklog, readBacklog, saveBacklog, setBacklogStatus } from './backlog.ts';
import { buildStudySpecialistContext, STUDY_CONTEXT_CHARS, STUDY_SPECIALIST_PROMPT } from './specialist.ts';
import { createStudySearchSource } from './search-source.ts';

const redoInput = z.object({
  minutes: z
    .int()
    .min(0)
    .max(MAX_DAY_MINUTES)
    .describe('Minutes left for study today, breaks included: "tre ore" is 180, no study at all is 0'),
});

const tomorrowDate = z.object({ date: z.string().refine(isIsoDate, 'Invalid date') });
const tomorrowInput = tomorrowDate.extend(redoInput.shape);

export const studyModule = defineModule({
  name: 'study',
  benefit: 'piani, materiali e sessioni di studio',
  personalData: { label: 'Studio', holds: 'Piani, scadenze e materiale delle materie' },
  tools: ['pdftotext'],
  specialist: {
    description: 'Domande sul materiale delle materie di oggi',
    label: 'Studio',
    prompt: STUDY_SPECIALIST_PROMPT,
    maxContextChars: STUDY_CONTEXT_CHARS,
    handoff:
      'any question about a school or university subject, its theory, formulas or exercises (chemistry, physics, algorithms and so on), not about the study schedule.',
    context: ({ db, capabilities, config, run }) =>
      buildStudySpecialistContext({ db, capabilities, materialDirs: config.materialDirs, run }),
  },
  optional: {
    llm: 'Prepara le domande e valuta le risposte delle interrogazioni.',
    'pomodoro-durations': 'Usa le durate Pomodoro nella previsione di studio.',
    calendar: 'Esclude dallo studio i giorni con un evento giornaliero in Calendario.',
  },
  zones: ['studio'],
  migrations: fileURLToPath(new URL('./drizzle', import.meta.url)),
  config: z
    .object({
      plansDir: z.string().default('').meta({
        manual: true,
        title: 'Cartella piani',
        description: 'Cartella dei piani; lascia vuoto per disattivare la ricerca.',
      }),
      materialDirs: z
        .array(z.string())
        .default([])
        .meta({ manual: true, title: 'Cartelle materiali', description: 'Cartelle dei materiali di studio.' }),
    })
    .default({ plansDir: '', materialDirs: [] }),
  create({ db, config, log, run, focusHistory, capabilities }) {
    capabilities.register(
      'brief:study',
      createStudyBriefSource(() => readPlacement(db, capabilities)),
    );
    const openMaterial = createMaterialOpener(config.materialDirs);
    const pageReader = createPageReader(run);
    const inboxDir = join(config.plansDir, 'in-arrivo');
    const archiveDir = join(config.plansDir, 'archivio');
    let activating = false;
    const inbox = createInbox(config.plansDir, () => void live.notify());
    const live = createLiveHub(() => inbox.read(), 5000);
    const state = createStateWriter(
      db,
      config.plansDir,
      (error) => log.warn({ err: error }, 'Study state export failed'),
      focusHistory,
      undefined,
      () => readPlacement(db, capabilities),
    );
    // The database reconstructs pending exports after a restart, including paused plans.
    for (const row of db.select({ id: plans.id }).from(plans).all()) state.schedule(row.id);
    const unsubscribeFocus = focusHistory.subscribe((tag) => {
      const [prefix, planId] = tag.split('/');
      if (prefix === 'study' && planId) state.schedule(planId);
    });
    function save(planId: string, kind: string, id: string, value: string) {
      db.insert(progress)
        .values({ planId, kind, id, value })
        .onConflictDoUpdate({
          target: [progress.planId, progress.kind, progress.id],
          set: { value },
        })
        .run();
    }
    function rememberCurrent() {
      const current = readIndex(db)?.current;
      if (current) save(GLOBAL, 'current', 'current', current);
    }
    function exportAll() {
      for (const header of activeHeaders(db)) state.schedule(header.id);
    }
    const unsubscribeDurations = capabilities.get('pomodoro-durations')?.subscribe(exportAll);
    const exam = createExam({
      db,
      materialDirs: config.materialDirs,
      run,
      // Looked up per call: built-in `ia` registers `llm` after discovered modules are created.
      llm: () => capabilities.get('llm'),
      onErrorSaved: (planId) => state.schedule(planId),
    });
    return {
      router: router({
        exam: exam.router,
        exportStatus: loopbackProcedure.query(() => state.status()),
        retryExport: loopbackProcedure
          .meta({ label: 'Riprova esportazione', assistant: false, description: 'Retry pending Study state exports' })
          .mutation(async () => {
            const status = await state.retry();
            // Which plans are pending stays readable in `exportStatus`.
            if (status.error)
              throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: `Study export failed: ${status.error}` });
            return status;
          }),
        focusMinutes: protectedProcedure.query(() => focusHistory.minutesByTag('study/')),
        resourceSubjects: protectedProcedure.query(() => resourceSubjects(db)),
        resources: protectedProcedure.input(resourceScope).query(({ input }) => readResources(db, input)),
        saveResource: protectedProcedure
          .meta({
            label: 'Salva materiale',
            assistant: false,
            description: 'Create or update a subject reference using its observed revision',
          })
          .input(resourceInput)
          .mutation(({ input }) => saveResource(db, config.materialDirs, input)),
        setResourcePinned: protectedProcedure
          .meta({
            label: 'Fissa materiale',
            assistant: false,
            description: 'Pin or unpin a subject reference using its observed revision',
          })
          .input(resourceRevision.extend({ pinned: z.boolean() }))
          .mutation(({ input }) => setResourcePinned(db, input)),
        deleteResource: protectedProcedure
          .meta({
            label: 'Elimina materiale',
            assistant: false,
            description: 'Delete only the reference record after confirmation',
            danger: true,
          })
          .input(resourceRevision.extend({ confirmed: z.literal(true) }))
          .mutation(({ input }) => deleteResource(db, input)),
        library: protectedProcedure.query(() => listMaterials(config.materialDirs)),
        materialPage: ownerProcedure
          .meta({ pageOnly: true })
          .input(z.object({ folder: z.int().min(0), path: z.string().min(1), page: z.int().min(1) }))
          .query(({ input }) => readMaterialPage(config.materialDirs, pageReader, input)),
        openMaterial: protectedProcedure
          .meta({ label: 'Apri materiale', description: 'Open a PDF from the configured study material folders' })
          .input(z.object({ path: z.string().min(1), folder: z.int().min(0).optional() }))
          .mutation(({ input, ctx }) => openMaterial(ctx.files, input.path, input.folder)),
        inbox: protectedProcedure.query(() => inbox.read()),
        rereadInbox: protectedProcedure
          .meta({
            label: 'Rileggi e riconnetti',
            description: 'Reread the configured study inbox and reconnect its watcher',
          })
          .mutation(async () => {
            const result = await inbox.read(true);
            void live.notify();
            return result;
          }),
        onInbox: protectedProcedure.subscription(({ signal }) => live.subscribe(signal)),
        active: protectedProcedure.query(() => activeHeaders(db)),
        paused: protectedProcedure.query(() =>
          db
            .select()
            .from(plans)
            .where(eq(plans.active, false))
            .orderBy(plans.id)
            .all()
            .map((row) => {
              const header = planShape.omit({ days: true }).parse(JSON.parse(row.header));
              return { id: header.id, title: header.title, version: header.version };
            }),
        ),
        index: protectedProcedure.query(() => readIndex(db)),
        placement: protectedProcedure.query(() =>
          readPlacement(db, capabilities, new Date(), focusHistory.minutesByTag('study/')),
        ),
        today: protectedProcedure
          .meta({
            label: 'Studio di oggi',
            description:
              'Read today planned study blocks, subjects, titles and minutes. Use this to answer what to study today; never use study.setCurrent to answer a question.',
            pageOnly: true,
            assistantRead: true,
          })
          .query(() => {
            const placement = readPlacement(db, capabilities);
            const headers = activeHeaders(db);
            const plansById = new Map(headers.map((header) => [header.id, header.title]));
            const subjectsByKey = new Map(
              headers.flatMap((header) =>
                header.subjects.map((subject) => [subjectKey(header.id, subject.id), subject.name]),
              ),
            );
            const entry = placement.days.find((day) => day.date === placement.today);
            return {
              today: placement.today,
              started: placement.started,
              incomplete: placement.incomplete,
              dayOff: placement.settings.daysOff.includes(placement.today),
              budgetMinutes: Math.round(
                placement.dayMinutes ??
                  Math.max(0, placement.budget - (placement.timedReductions[placement.today]?.minutes ?? 0)),
              ),
              usedMinutes: Math.round(entry?.used ?? 0),
              blocks: (entry?.blocks ?? []).map((block) => ({
                plan: plansById.get(block.planId) ?? block.planId,
                subject: subjectsByKey.get(block.subject) ?? block.subject,
                dayTitle: block.dayTitle,
                title: block.title,
                minutes: Math.round(block.allocatedMinutes),
                openSteps: block.openSteps,
                totalSteps: block.totalSteps,
              })),
            };
          }),
        setAvailability: protectedProcedure
          .meta({
            label: 'Disponibilità di studio',
            assistant: false,
            description: 'Set study weekdays and the maximum subjects per day',
          })
          .input(
            z.object({
              weekdays: z
                .array(z.int().min(0).max(6))
                .max(7)
                .refine((items) => new Set(items).size === items.length),
              maxSubjects: z.int().min(1).max(100),
            }),
          )
          .mutation(({ input }) => {
            saveAvailability(db, { ...readAvailability(db, localDay(new Date())), ...input });
            exportAll();
          }),
        setDayOff: protectedProcedure
          .meta({
            label: 'Giorno senza studio',
            description: 'Mark or unmark an upcoming date as a study day off',
          })
          .input(z.object({ date: z.string().refine(isIsoDate, 'Invalid date'), off: z.boolean() }))
          .mutation(({ input }) => {
            const today = localDay(new Date());
            const current = readAvailability(db, today);
            const isBusy = (capabilities.get('calendar')?.ownerAllDayEvents(input.date, input.date).length ?? 0) > 0;
            const daysOn = toggleDayOff(current.daysOn, input.date, !input.off && isBusy, today);
            const daysOff = toggleDayOff(current.daysOff, input.date, input.off && !isBusy, today);
            saveAvailability(db, { ...current, daysOff, daysOn });
            exportAll();
          }),
        redoPreview: protectedProcedure
          .input(redoInput)
          .query(({ input }) => previewRedo(db, capabilities, input.minutes)),
        redoDay: protectedProcedure
          .meta({
            label: 'Rifai la giornata',
            propose: true,
            description:
              'Today only: when the user says how much time is left today ("mi sono svegliato tardi, ho tre ore", "oggi niente studio"), fit the study of today into those minutes and move the other blocks to the next study days',
          })
          .input(redoInput)
          .mutation(({ input }) => {
            applyRedo(db, capabilities, input.minutes);
            exportAll();
          }),
        undoRedoDay: protectedProcedure
          .meta({
            label: 'Annulla la giornata rifatta',
            assistant: false,
            description: 'Put today study list back as it was before the last redo; steps done stay done',
          })
          .mutation(() => {
            undoRedo(db);
            exportAll();
          }),
        tomorrowPreview: protectedProcedure
          .input(tomorrowInput)
          .query(({ input }) => previewTomorrow(db, capabilities, input.date, input.minutes)),
        setTomorrow: protectedProcedure
          .meta({
            label: 'Studio di domani',
            assistant: false,
            description: 'Set the minutes of study for tomorrow, breaks included',
          })
          .input(tomorrowInput)
          .mutation(({ input }) => {
            applyTomorrow(db, capabilities, input.date, input.minutes);
            exportAll();
          }),
        clearTomorrow: protectedProcedure
          .meta({
            label: 'Domani come al solito',
            assistant: false,
            description: 'Give tomorrow its usual study time again',
          })
          .input(tomorrowDate)
          .mutation(({ input }) => {
            clearTomorrow(db, input.date);
            exportAll();
          }),
        progress: protectedProcedure.query(() =>
          activeHeaders(db).flatMap((header) => db.select().from(progress).where(eq(progress.planId, header.id)).all()),
        ),
        setCurrent: protectedProcedure
          .meta({
            label: 'Giorno corrente',
            description:
              'Change the active current study day by key (only when asked to switch day, never to answer what to study today)',
          })
          .input(z.object({ key: z.string() }))
          .mutation(({ input }) => {
            if (!readIndex(db)?.days.some((day) => day.key === input.key && !day.done))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            save(GLOBAL, 'current', 'current', input.key);
            exportAll();
          }),
        openToday: protectedProcedure
          .meta({ label: 'Apri Oggi', description: 'Advance a completed current day' })
          .mutation(() => {
            const index = readIndex(db);
            const current = index?.days.find((day) => day.key === index.current);
            const next = current?.done ? index?.days.find((day) => !day.done) : current;
            if (next) save(GLOBAL, 'current', 'current', next.key);
            exportAll();
          }),
        setStep: protectedProcedure
          .meta({ label: 'Passo di studio', description: 'Mark a study step complete or open' })
          .input(z.object({ key: z.string(), id: z.string(), done: z.boolean() }))
          .mutation(({ input }) => {
            const body = readDaysById(db, [input.key])[0];
            if (!body || !body.blocks.some((block) => block.steps.some((step) => step.id === input.id)))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            db.transaction(() => {
              rememberCurrent();
              if (input.done) {
                const placement = readPlacement(db, capabilities);
                const today = placement.days.find((day) => day.date === placement.today);
                const block = body.blocks.find((item) => item.steps.some((step) => step.id === input.id));
                if (
                  !placement.started &&
                  today &&
                  block &&
                  today.blocks.some((item) => item.planId === body.planId && item.id === block.id)
                ) {
                  save(
                    GLOBAL,
                    'session',
                    'session',
                    JSON.stringify({
                      date: today.date,
                      keys: today.blocks.map((item) => item.key),
                      allocations: Object.fromEntries(today.blocks.map((item) => [item.key, item.allocatedMinutes])),
                      used: today.used,
                      free: today.free,
                      budget: placement.budget,
                    }),
                  );
                }
              }
              save(body.planId, 'step', input.id, input.done ? 'done' : 'open');
              save(body.planId, 'stepAt', input.id, input.done ? new Date().toISOString() : '');
              const records = db.select().from(progress).where(eq(progress.planId, body.planId)).all();
              const values = new Map(records.map((item) => [`${item.kind}\0${item.id}`, item.value]));
              const steps = body.blocks.flatMap((block) => block.steps);
              const done = steps.length > 0 && steps.every((step) => values.get(`step\0${step.id}`) === 'done');
              const wasDone = values.get(`day\0${body.id}`) === 'done';
              if (done && !wasDone) save(body.planId, 'doneAt', body.id, new Date().toISOString());
              if (!done && wasDone) save(body.planId, 'doneAt', body.id, '');
              save(body.planId, 'day', body.id, done ? 'done' : 'open');
            });
            state.schedule(body.planId);
          }),
        setNote: protectedProcedure
          .meta({ label: 'Nota di studio', description: 'Save notes for a study day' })
          .input(z.object({ key: z.string(), text: z.string().max(20000) }))
          .mutation(({ input }) => {
            const body = readDaysById(db, [input.key])[0];
            if (!body) throw new TRPCError({ code: 'BAD_REQUEST' });
            save(body.planId, 'note', body.id, input.text);
            state.schedule(body.planId);
          }),
        setAutonomy: protectedProcedure
          .meta({ label: 'Autonomia', description: 'Set autonomy for a study thread' })
          .input(z.object({ plan: z.string(), id: z.string(), value: z.enum(['unset', 'red', 'yellow', 'green']) }))
          .mutation(({ input }) => {
            const header = activeHeaders(db).find((item) => item.id === input.plan);
            if (!header?.threads.some((thread) => thread.id === input.id)) throw new TRPCError({ code: 'BAD_REQUEST' });
            save(input.plan, 'autonomy', input.id, input.value);
            state.schedule(input.plan);
          }),
        backlog: protectedProcedure.query(() => readBacklog(db)),
        saveBacklog: protectedProcedure
          .meta({
            label: 'Salva nel backlog',
            assistant: false,
            description: 'Create or edit an independent learning backlog entry',
          })
          .input(backlogInput)
          .mutation(({ input }) => saveBacklog(db, input)),
        setBacklogStatus: protectedProcedure
          .meta({
            label: 'Stato backlog',
            assistant: false,
            description: 'Complete or reopen a learning backlog entry',
          })
          .input(z.object({ id: z.string().min(1), status: backlogStatus }))
          .mutation(({ input }) => setBacklogStatus(db, input.id, input.status)),
        deleteBacklog: protectedProcedure
          .meta({
            label: 'Elimina dal backlog',
            assistant: false,
            danger: true,
            description: 'Delete a learning backlog entry after confirmation',
          })
          .input(z.object({ id: z.string().min(1), confirmed: z.literal(true) }))
          .mutation(({ input }) => deleteBacklog(db, input.id)),
        errors: protectedProcedure.query(() => readErrors(db)),
        review: protectedProcedure.query(() => readReview(db)),
        setError: protectedProcedure
          .meta({ label: 'Errore di studio', description: 'Save or edit an entry of the study error log' })
          .input(errorInput)
          .mutation(({ input }) => {
            const [body] = readDaysById(db, [input.key]);
            if (!body || (input.retry !== null && !readDaysById(db, [input.retry]).length))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            if (input.id && !readErrors(db, [body.planId]).some((entry) => entry.id === input.id))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            const id = input.id ?? randomUUID();
            save(body.planId, 'error', id, serializeError(input, body.id));
            state.schedule(body.planId);
            return { id };
          }),
        days: protectedProcedure
          .input(z.object({ offset: z.int().min(0), limit: z.int().min(1).max(100) }))
          .query(({ input }) => readDays(db, input.offset, input.limit)),
        // The palette's records (step 64): PC only, like every search that returns titles.
        searchRecords: loopbackProcedure
          .input(z.object({ query: z.string().trim().min(1).max(100) }))
          // The headers ride along so one request is enough to name each day's subject.
          .query(({ input }) => ({ ...searchDays(db, input.query), headers: activeHeaders(db) })),
        daysById: protectedProcedure
          .input(z.object({ keys: z.array(z.string()).max(100) }))
          .query(({ input }) => readDaysById(db, input.keys)),
        setPlan: protectedProcedure
          .meta({
            label: 'Stato piano',
            assistant: false,
            description: 'Pause or resume a study plan; paused plans keep their progress',
          })
          .input(z.object({ id: z.string(), active: z.boolean() }))
          .mutation(({ input }) => {
            const row = db.select().from(plans).where(eq(plans.id, input.id)).get();
            if (!row) throw new TRPCError({ code: 'NOT_FOUND' });
            rememberCurrent();
            db.update(plans).set({ active: input.active }).where(eq(plans.id, input.id)).run();
            rememberCurrent();
            state.schedule(input.id);
            exportAll();
          }),
        setDeadline: protectedProcedure
          .meta({
            label: 'Scadenza piano',
            assistant: false,
            description: 'Set or clear the desired end date of a study plan',
          })
          .input(
            z.object({
              plan: z.string().min(1),
              date: z.string().refine(isIsoDate, 'Invalid date').nullable(),
            }),
          )
          .mutation(({ input }) => {
            const row = db.select().from(plans).where(eq(plans.id, input.plan)).get();
            if (!row) throw new TRPCError({ code: 'NOT_FOUND' });
            if (input.date === null) {
              db.delete(progress)
                .where(and(eq(progress.planId, input.plan), eq(progress.kind, 'deadline'), eq(progress.id, 'deadline')))
                .run();
            } else {
              save(input.plan, 'deadline', 'deadline', input.date);
            }
            state.schedule(input.plan);
          }),
        setSubject: protectedProcedure
          .meta({ label: 'Stato materia', assistant: false, description: 'Pause or resume a study subject' })
          .input(z.object({ plan: z.string(), id: z.string(), state: z.enum(['active', 'paused', 'passed']) }))
          .mutation(({ input }) => {
            const header = activeHeaders(db).find((item) => item.id === input.plan);
            if (!header?.subjects.some((subject) => subject.id === input.id))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            rememberCurrent();
            db.insert(progress)
              .values({ planId: header.id, kind: 'subject', id: input.id, value: input.state })
              .onConflictDoUpdate({
                target: [progress.planId, progress.kind, progress.id],
                set: { value: input.state },
              })
              .run();
            rememberCurrent();
            exportAll();
          }),
        setFactor: protectedProcedure
          .meta({
            label: 'Applica fattore ai passi',
            assistant: false,
            description: 'Set or clear the time factor applied to the open steps of one subject',
          })
          .input(
            z.object({
              plan: z.string().min(1),
              subject: z.string().min(1),
              factor: z.number().positive().max(10).nullable(),
            }),
          )
          .mutation(({ input }) => {
            const header = activeHeaders(db).find((item) => item.id === input.plan);
            if (!header?.subjects.some((subject) => subject.id === input.subject))
              throw new TRPCError({ code: 'BAD_REQUEST' });
            if (input.factor === null) {
              db.delete(progress)
                .where(and(eq(progress.planId, header.id), eq(progress.kind, 'factor'), eq(progress.id, input.subject)))
                .run();
            } else {
              save(header.id, 'factor', input.subject, String(input.factor));
            }
            exportAll();
          }),
        setMix: protectedProcedure
          .meta({
            label: 'Mix di studio',
            assistant: false,
            description: 'Set weekly hours and the share of each subject of the active study plans',
          })
          .input(
            z.object({ hours: z.number().positive().max(168), mix: z.record(z.string(), z.number().min(0).max(100)) }),
          )
          .mutation(({ input }) => {
            const headers = activeHeaders(db);
            if (!headers.length) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
            const keys = new Set(
              headers.flatMap((header) => header.subjects.map((subject) => subjectKey(header.id, subject.id))),
            );
            const entries = Object.entries(input.mix);
            const states = readIndex(db)?.states ?? {};
            if (
              entries.length !== keys.size ||
              entries.some(([key]) => !keys.has(key)) ||
              entries.some(([key, share]) => (states[key] === 'paused' || states[key] === 'passed') && share !== 0) ||
              Math.abs(entries.reduce((sum, [, share]) => sum + share, 0) - 100) > 0.000001
            )
              throw new TRPCError({ code: 'BAD_REQUEST' });
            const weeklyHours = Math.round(input.hours * 60);
            rememberCurrent();
            db.insert(preferences)
              .values({ planId: GLOBAL, weeklyHours, mix: JSON.stringify(input.mix) })
              .onConflictDoUpdate({ target: preferences.planId, set: { weeklyHours, mix: JSON.stringify(input.mix) } })
              .run();
            exportAll();
          }),
        activate: protectedProcedure
          .meta({ label: 'Attiva piano', description: 'Activate a valid study plan from the inbox' })
          .input(
            z.object({
              name: z
                .string()
                .min(1)
                .regex(/^[^/\\]+$/)
                .refine((name) => name !== '.' && name !== '..'),
            }),
          )
          .mutation(async ({ input }) => {
            if (!config.plansDir) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
            if (activating) throw new TRPCError({ code: 'CONFLICT' });
            activating = true;
            try {
              if (!(await inbox.read()).available) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
              const source = join(inboxDir, input.name);
              let plan;
              try {
                plan = await readPlan(source);
              } catch {
                throw new TRPCError({ code: 'BAD_REQUEST', message: 'Invalid plan' });
              }
              await mkdir(archiveDir, { recursive: true });
              let target = join(archiveDir, input.name);
              try {
                await lstat(target);
                target = join(archiveDir, `${randomUUID()}-${input.name}`);
              } catch (error) {
                if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
              }
              await rename(source, target);
              try {
                savePlan(db, plan);
              } catch (error) {
                await rename(target, source);
                throw error;
              }
              void live.notify();
              exportAll();
            } finally {
              activating = false;
            }
          }),
      }),
      close: async () => {
        await exam.close();
        await inbox.close();
        unsubscribeFocus();
        unsubscribeDurations?.();
        await state.close();
      },
      search: createStudySearchSource({ db, materialDirs: config.materialDirs, run, reader: pageReader }),
    };
  },
});

export default studyModule;
