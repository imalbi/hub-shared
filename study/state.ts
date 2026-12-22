import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { eq } from '../../apps/server/src/core/module-db.ts';
import type { FocusHistory } from '../../apps/server/src/core/focus-history.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { planShape } from './plan.ts';
import { readErrors } from './errors.ts';
import { blockMinutes } from './focus-tags.ts';
import { readIndex } from './read.ts';
import { days, plans, progress } from './schema.ts';

export function createStateWriter(
  db: Db,
  root: string,
  onError: (error: unknown) => void,
  focusHistory: FocusHistory,
  io = { writeFile, rename },
  placement?: () => unknown,
) {
  const dirty = new Set<string>();
  let timer: NodeJS.Timeout | undefined;
  let pending: Promise<void> = Promise.resolve();
  const attempts = new Map<string, number>();
  const failures = new Set<string>();
  const writing = new Set<string>();
  let lastSuccess: string | null = null;
  let lastWrite = 0;
  let closed = false;
  let closing: Promise<ReturnType<typeof status>> | undefined;

  async function write(planId: string) {
    const row = db.select().from(plans).where(eq(plans.id, planId)).get();
    if (!row) return;
    const header = planShape.omit({ days: true }).parse(JSON.parse(row.header));
    const entries = db
      .select()
      .from(days)
      .where(eq(days.planId, planId))
      .all()
      .map((item) => planShape.shape.days.element.parse(JSON.parse(item.data)));
    const records = db.select().from(progress).where(eq(progress.planId, planId)).all();
    const get = (kind: string, id: string) => records.find((record) => record.kind === kind && record.id === id)?.value;
    const known: Record<string, Set<string>> = {
      step: new Set(entries.flatMap((day) => day.blocks.flatMap((block) => block.steps.map((step) => step.id)))),
      day: new Set(entries.map((day) => day.id)),
      thread: new Set(header.threads.map((thread) => thread.id)),
      subject: new Set(header.subjects.map((subject) => subject.id)),
    };
    const current = readIndex(db)?.current;
    const minutes = focusHistory.minutesByTag(`study/${planId}/`);
    const state = {
      planId,
      version: header.version,
      placement: placement?.() ?? null,
      currentDay: current?.startsWith(`${planId}/`) ? current.slice(planId.length + 1) : null,
      days: entries.map((day) => ({
        id: day.id,
        minutes: blockMinutes(minutes, `study/${planId}/${day.id}`),
        done: get('day', day.id) === 'done',
        doneAt: get('day', day.id) === 'done' ? get('doneAt', day.id) || null : null,
        note: get('note', day.id) ?? '',
        openSteps: day.blocks.flatMap((block) =>
          block.steps.filter((step) => get('step', step.id) !== 'done').map((step) => step.id),
        ),
      })),
      autonomy: Object.fromEntries(header.threads.map((thread) => [thread.id, get('autonomy', thread.id) ?? 'unset'])),
      subjects: Object.fromEntries(
        header.subjects.map((subject) => [subject.id, get('subject', subject.id) ?? 'active']),
      ),
      errors: readErrors(db, [planId]).map(({ id, planId: _plan, key, ...entry }) => ({
        id,
        day: key.slice(planId.length + 1),
        ...entry,
      })),
      removed: records.filter((record) => {
        const kind =
          record.kind === 'note' || record.kind === 'doneAt'
            ? 'day'
            : record.kind === 'autonomy'
              ? 'thread'
              : record.kind === 'stepAt'
                ? 'step'
                : record.kind;
        return known[kind] && !known[kind].has(record.id);
      }),
    };
    const dir = join(root, 'stato');
    await mkdir(dir, { recursive: true });
    const target = join(dir, `${header.id}.json`);
    const text = `${JSON.stringify(state, null, 2)}\n`;
    // A restart schedules every plan: an export that already holds this state is not rewritten.
    if ((await readFile(target, 'utf8').catch(() => null)) === text) return;
    const temp = join(dir, `.${randomUUID()}.tmp`);
    try {
      await io.writeFile(temp, text, { flush: true });
      await io.rename(temp, target);
    } catch (error) {
      await unlink(temp).catch(() => {});
      throw error;
    }
  }

  function status() {
    return { pending: [...new Set([...dirty, ...writing])], error: failures.size ? 'write' : null, lastSuccess };
  }

  function stopTimer() {
    if (timer) clearTimeout(timer);
    timer = undefined;
  }

  function arm() {
    if (closed || timer || !root) return;
    const eligible = [...dirty].filter((id) => (attempts.get(id) ?? 0) < 3);
    if (!eligible.length) return;
    const count = Math.min(...eligible.map((id) => attempts.get(id) ?? 0));
    const delay = count ? 1000 * 2 ** (count - 1) : Math.max(0, 1000 - (Date.now() - lastWrite));
    timer = setTimeout(() => {
      timer = undefined;
      void run(false);
    }, delay);
  }

  function run(force: boolean) {
    stopTimer();
    pending = pending.then(async () => {
      stopTimer();
      const ids = [...dirty].filter((id) => force || (attempts.get(id) ?? 0) < 3);
      for (const id of ids) {
        dirty.delete(id);
        writing.add(id);
        try {
          await write(id);
          failures.delete(id);
          attempts.delete(id);
          lastSuccess = new Date().toISOString();
        } catch (error) {
          dirty.add(id);
          failures.add(id);
          attempts.set(id, (attempts.get(id) ?? 0) + 1);
          onError(error);
        } finally {
          writing.delete(id);
        }
      }
      lastWrite = Date.now();
      arm();
    });
    return pending.then(status);
  }

  return {
    status,
    schedule(id: string) {
      if (!root || closed) return;
      dirty.add(id);
      attempts.delete(id);
      arm();
    },
    flush() {
      return closed ? (closing ?? Promise.resolve(status())) : run(true);
    },
    retry() {
      if (closed) return closing ?? Promise.resolve(status());
      attempts.clear();
      return run(true);
    },
    close() {
      if (!closing) {
        closed = true;
        stopTimer();
        closing = run(true);
      }
      return closing;
    },
  };
}
