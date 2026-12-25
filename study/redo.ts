import { and, eq } from '../../apps/server/src/core/module-db.ts';
import { localDay } from '../../apps/server/src/core/day.ts';
import type { CapabilityRegistry } from '../../apps/server/src/core/module.ts';
import { TRPCError } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { distribute } from './distribute.ts';
import { followingDate, type PlacedBlock } from './placement.ts';
import { readAvailability, readPlacement, readSnapshot, saveAvailability, type DaySnapshot } from './placement-read.ts';
import { GLOBAL } from './read.ts';
import { progress } from './schema.ts';

export const MAX_DAY_MINUTES = 12 * 60;

type Placement = ReturnType<typeof readPlacement>;

const listOf = (placement: Placement, date = placement.today) => placement.days.find((day) => day.date === date);
const dateOf = (placement: Placement) =>
  new Map(placement.days.flatMap((day) => day.blocks.map((block) => [block.key, day.date] as const)));

/** Today's list again, inside `minutes` counted from now, breaks included. Steps already done keep their block. */
export function redoSnapshot(before: Placement, minutes: number): DaySnapshot {
  const { durations } = before.timer;
  const { mix, maxSubjects } = before.settings;
  const today = listOf(before)?.blocks ?? [];
  const open = today.filter((block) => block.openSteps > 0);
  // The block begun comes first: it is the one in his hands.
  const candidates = [
    ...open.filter((block) => block.openSteps < block.totalSteps),
    ...open.filter((block) => block.openSteps === block.totalSteps),
  ];
  const fill = (blocks: PlacedBlock[], budget: number, subjects: number) =>
    distribute(blocks, { budget, mix, maxSubjects: subjects, timer: durations }).days[0]?.blocks ?? [];
  const cost = (block: PlacedBlock) => block.minutes + block.missing * durations.focusMinutes;
  const usedBy = (blocks: PlacedBlock[]) =>
    blocks.reduce((sum, block, index) => {
      const long = durations.longBreakEvery > 0 && index % durations.longBreakEvery === 0;
      return sum + cost(block) + (index === 0 ? 0 : long ? durations.longBreakMinutes : durations.shortBreakMinutes);
    }, 0);
  const chosen = fill(candidates, minutes, maxSubjects);
  if (chosen.length === open.length) {
    // More time than the day needs: the next blocks of the plan come forward.
    const known = new Set(today.map((block) => block.key));
    const own = new Set(open.map((block) => block.subject));
    const full = own.size >= maxSubjects;
    const rest = before.blocks.filter(
      (block) => block.openSteps > 0 && !known.has(block.key) && (!full || own.has(block.subject)),
    );
    const left = minutes - usedBy(chosen) - (chosen.length ? durations.shortBreakMinutes : 0);
    chosen.push(...fill(rest, left, full ? maxSubjects : maxSubjects - own.size));
    while (chosen.length > open.length && usedBy(chosen) > minutes) chosen.pop();
  }
  const stays = new Set(chosen.map((block) => block.key));
  const kept = today.filter((block) => block.openSteps === 0 || stays.has(block.key));
  const list = [...kept, ...chosen.filter((block) => !kept.some((item) => item.key === block.key))];
  const used = usedBy(chosen);
  const entry = listOf(before);
  return {
    date: before.today,
    keys: list.map((block) => block.key),
    allocations: Object.fromEntries(list.map((block) => [block.key, block.allocatedMinutes])),
    used,
    free: minutes - used,
    budget: before.budget,
    minutes,
    redo: {
      keys: today.map((block) => block.key),
      allocations: Object.fromEntries(today.map((block) => [block.key, block.allocatedMinutes])),
      used: entry?.used ?? 0,
      free: entry?.free ?? 0,
      budget: before.budget,
      ...(before.dayMinutes === null ? {} : { minutes: before.dayMinutes }),
      locked: before.started,
      ends: Object.fromEntries(before.deadlines.map((plan) => [plan.planId, plan.estimatedEnd])),
    },
  };
}

/** Open minutes of a plan that find no place up to its deadline. */
function lateMinutes(placement: Placement, planId: string, deadline: string) {
  const dates = dateOf(placement);
  return placement.blocks
    .filter(
      (block) => block.planId === planId && block.openSteps > 0 && (placement.settings.mix[block.subject] ?? 0) > 0,
    )
    .filter((block) => (dates.get(block.key) ?? '9999') > deadline)
    .reduce((sum, block) => sum + block.minutes, 0);
}

/** What a new list for `date` (today, or tomorrow) changes. */
export function describeRedo(before: Placement, after: Placement, date = before.today) {
  const was = dateOf(before);
  const now = dateOf(after);
  const row = (block: PlacedBlock) => ({
    key: block.key,
    title: block.title,
    subject: block.subject,
    minutes: block.minutes,
    missing: block.missing,
    totalSteps: block.totalSteps,
    openNumbers: block.openNumbers,
  });
  const today = listOf(before, date)?.blocks ?? [];
  const kept = listOf(after, date);
  const keptKeys = new Set(kept?.blocks.map((block) => block.key));
  const moved = today.filter((block) => block.openSteps > 0 && !keptKeys.has(block.key));
  const movedKeys = new Set(moved.map((block) => block.key));
  const later = after.blocks.flatMap((block) => {
    const from = was.get(block.key);
    const to = now.get(block.key);
    return from && to && to > from && !movedKeys.has(block.key) ? [{ title: block.title, from, to }] : [];
  });
  const targets = after.days
    .filter((day) => day.date !== date)
    .flatMap((day) => {
      const blocks = moved.filter((block) => now.get(block.key) === day.date);
      return blocks.length
        ? [{ date: day.date, used: day.used, total: day.used + day.free, blocks: blocks.map(row) }]
        : [];
    });
  const unplaced = moved.filter((block) => !now.has(block.key));
  return {
    done: today.filter((block) => block.openSteps < block.totalSteps).map(row),
    stay: (kept?.blocks ?? [])
      .filter((block) => block.openSteps > 0)
      .map((block) => ({
        ...row(block),
        from: today.some((item) => item.key === block.key) ? null : (was.get(block.key) ?? null),
      })),
    used: kept?.used ?? 0,
    moved: [...targets, ...(unplaced.length ? [{ date: null, used: 0, total: 0, blocks: unplaced.map(row) }] : [])],
    later: { count: later.length, only: later.length === 1 ? (later[0] ?? null) : null },
    plans: after.deadlines.map((plan) => {
      const old = before.deadlines.find((item) => item.planId === plan.planId);
      return {
        planId: plan.planId,
        title: plan.planTitle,
        deadline: plan.deadline,
        endBefore: old?.estimatedEnd ?? null,
        endAfter: plan.estimatedEnd,
        lateBefore: plan.deadline ? lateMinutes(before, plan.planId, plan.deadline) : 0,
        lateAfter: plan.deadline ? lateMinutes(after, plan.planId, plan.deadline) : 0,
      };
    }),
  };
}

function readyPlacement(db: Db, capabilities: CapabilityRegistry, now: Date) {
  const placement = readPlacement(db, capabilities, now);
  if (placement.incomplete || !placement.blocks.length) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
  return placement;
}

export function previewRedo(db: Db, capabilities: CapabilityRegistry, minutes: number, now = new Date()) {
  const before = readyPlacement(db, capabilities, now);
  return describeRedo(before, readPlacement(db, capabilities, now, {}, redoSnapshot(before, minutes)));
}

function store(db: Db, snapshot: DaySnapshot) {
  const value = JSON.stringify(snapshot);
  db.insert(progress)
    .values({ planId: GLOBAL, kind: 'session', id: 'session', value })
    .onConflictDoUpdate({ target: [progress.planId, progress.kind, progress.id], set: { value } })
    .run();
}

export function applyRedo(db: Db, capabilities: CapabilityRegistry, minutes: number, now = new Date()) {
  store(db, redoSnapshot(readyPlacement(db, capabilities, now), minutes));
}

export function undoRedo(db: Db, now = new Date()) {
  const today = localDay(now);
  const snapshot = readSnapshot(db, today);
  if (!snapshot?.redo) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
  const { locked, ends: _ends, ...list } = snapshot.redo;
  const tickedToday = db
    .select()
    .from(progress)
    .where(eq(progress.kind, 'stepAt'))
    .all()
    .some((row) => row.value && localDay(new Date(row.value)) === today);
  // A day nobody had started goes back to being computed at every read, unless a step was ticked since.
  if (locked || tickedToday) store(db, { date: today, ...list });
  else
    db.delete(progress)
      .where(and(eq(progress.planId, GLOBAL), eq(progress.kind, 'session')))
      .run();
}

function readyTomorrow(db: Db, capabilities: CapabilityRegistry, date: string, now: Date) {
  const placement = readyPlacement(db, capabilities, now);
  // A sheet left open past midnight must not change another day.
  if (date !== placement.tomorrow.date || !placement.tomorrow.studies)
    throw new TRPCError({ code: 'PRECONDITION_FAILED' });
  return placement;
}

export function previewTomorrow(
  db: Db,
  capabilities: CapabilityRegistry,
  date: string,
  minutes: number,
  now = new Date(),
) {
  const before = readyTomorrow(db, capabilities, date, now);
  const after = readPlacement(db, capabilities, now, {}, undefined, { [date]: minutes });
  return describeRedo(before, after, date);
}

export function applyTomorrow(
  db: Db,
  capabilities: CapabilityRegistry,
  date: string,
  minutes: number,
  now = new Date(),
) {
  readyTomorrow(db, capabilities, date, now);
  const availability = readAvailability(db, localDay(now));
  saveAvailability(db, { ...availability, dayMinutes: { ...availability.dayMinutes, [date]: minutes } });
}

export function clearTomorrow(db: Db, date: string, now = new Date()) {
  const today = localDay(now);
  if (date !== followingDate(today)) throw new TRPCError({ code: 'PRECONDITION_FAILED' });
  const availability = readAvailability(db, today);
  const { [date]: _cleared, ...dayMinutes } = availability.dayMinutes;
  saveAvailability(db, { ...availability, dayMinutes });
}
