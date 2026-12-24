import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCapabilityRegistry, type OwnerTimedEvent } from '../../apps/server/src/core/capabilities.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { readPlacement } from './placement-read.ts';
import { planSchema } from './plan.ts';
import { applyRedo, previewRedo, undoRedo } from './redo.ts';
import { savePlan } from './store.ts';

const NOW = new Date(2027, 0, 14, 11);
const TODAY = '2027-01-14';
const FRIDAY = '2027-01-15';

/** Two subjects, 2 hours a day, Thursday and Friday and Monday: today holds leaf, sum, root and product. */
function setup(t: TestContext, events: OwnerTimedEvent[] = []) {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  const source = planSchema.parse(
    JSON.parse(readFileSync(new URL('./fixtures/example.json', import.meta.url), 'utf8')),
  );
  const [a, b] = source.days;
  assert.ok(a && b);
  const block = (id: string, ...minutes: number[]) => ({
    id,
    title: id,
    steps: minutes.map((value, index) => ({ id: `${id}-${index + 1}`, text: id, minutes: value })),
  });
  source.days = [
    {
      ...a,
      id: 'A1',
      recall: [],
      blocks: [block('leaf', 10, 20), block('root', 25), block('stem', 25), block('seed', 30)],
    },
    { ...b, id: 'B1', recall: [], blocks: [block('sum', 25), block('product', 25), block('limit', 25)] },
  ];
  savePlan(db, source);
  const put = (planId: string, kind: string, id: string, value: string) =>
    db.$client
      .prepare('INSERT INTO progress VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET value = excluded.value')
      .run(planId, kind, id, value);
  put('*', 'availability', 'availability', JSON.stringify({ weekdays: [1, 4, 5], maxSubjects: 2 }));
  db.$client
    .prepare('INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES (?, ?, ?)')
    .run('*', 360, JSON.stringify({ 'example:a': 50, 'example:b': 50 }));
  // Only the calendar matters here; the Pomodoro falls back to its defaults, 25 + 5.
  const capabilities = createCapabilityRegistry();
  capabilities.register('calendar', {
    onLinkedChange: () => () => {},
    upsertLinked: () => {},
    ensureLinked: () => {},
    removeLinked: () => {},
    ownerAllDayEvents: () => [],
    ownerTimedEvents: () => events,
  });
  const read = (now = NOW) => readPlacement(db, capabilities, now);
  const list = (now = NOW) =>
    read(now)
      .days.find((day) => day.date === read(now).today)
      ?.blocks.map((item) => item.id) ?? [];
  const rows = () => JSON.stringify(db.$client.prepare('SELECT * FROM progress ORDER BY plan_id, kind, id').all());
  /** Ticks a step the way setStep does, locking the day at the first one. */
  const tick = (id: string) => {
    const placement = read();
    const day = placement.days.find((item) => item.date === placement.today);
    if (!placement.started && day)
      put(
        '*',
        'session',
        'session',
        JSON.stringify({
          date: day.date,
          keys: day.blocks.map((item) => item.key),
          allocations: Object.fromEntries(day.blocks.map((item) => [item.key, item.allocatedMinutes])),
          used: day.used,
          free: day.free,
          budget: placement.budget,
        }),
      );
    put('example', 'step', id, 'done');
    put('example', 'stepAt', id, NOW.toISOString());
  };
  return { db, capabilities, read, list, rows, tick, put };
}

void test('the day of the example holds four blocks', (t) => {
  assert.deepEqual(setup(t).list().toSorted(), ['leaf', 'product', 'root', 'sum']);
});

void test('A1: the preview writes nothing', (t) => {
  const { db, capabilities, rows, tick } = setup(t);
  tick('leaf-1');
  const before = rows();
  previewRedo(db, capabilities, 60, NOW);
  assert.equal(rows(), before);
});

void test('A2: on a locked day the done step stays, the rest fits the time given and moves in plan order', (t) => {
  const { db, capabilities, read, list, tick } = setup(t);
  tick('leaf-1');
  const preview = previewRedo(db, capabilities, 60, NOW);
  assert.deepEqual(
    preview.done.map((item) => [item.title, item.openNumbers, item.totalSteps]),
    [['leaf', [2], 2]],
  );
  assert.deepEqual(
    preview.stay.map((item) => [item.title, item.minutes]),
    [
      ['leaf', 20],
      ['sum', 25],
    ],
  );
  assert.equal(preview.used, 50);
  assert.deepEqual(
    preview.moved.map((day) => [day.date, day.blocks.map((item) => item.title).toSorted()]),
    [[FRIDAY, ['product', 'root']]],
  );

  applyRedo(db, capabilities, 60, NOW);
  assert.deepEqual(list().toSorted(), ['leaf', 'sum']);
  const after = read();
  assert.equal(after.dayMinutes, 60);
  assert.equal(after.days[0]?.free, 10);
  // The block begun keeps the width it had in the day.
  assert.equal(after.days[0]?.blocks.find((item) => item.id === 'leaf')?.allocatedMinutes, 30);
  assert.deepEqual(after.redo?.dates, [FRIDAY]);
  assert.deepEqual(after.redo?.moved.toSorted(), ['example/product', 'example/root']);
  // Nothing is lost and no later day gets more than its budget.
  assert.equal(new Set(after.days.flatMap((day) => day.blocks.map((item) => item.key))).size, 7);
  assert.ok(after.days.slice(1).every((day) => day.used <= after.budget));
});

void test('A2: before the first tick too, and an appointment is not subtracted twice', (t) => {
  const { db, capabilities, read, list } = setup(t, [{ day: TODAY, start: '17:00', end: '17:30', title: 'Dentista' }]);
  assert.equal(read().timedReductions[TODAY]?.minutes, 60);
  applyRedo(db, capabilities, 90, NOW);
  assert.equal(list().length, 3);
  assert.equal(read().timedReductions[TODAY], undefined);
});

void test('Niente: only finished blocks stay, a block begun moves with what it has left', (t) => {
  const { db, capabilities, list, tick } = setup(t);
  tick('leaf-1');
  tick('sum-1');
  const preview = previewRedo(db, capabilities, 0, NOW);
  assert.deepEqual(preview.stay, []);
  assert.equal(preview.moved.flatMap((day) => day.blocks).find((item) => item.title === 'leaf')?.minutes, 20);
  applyRedo(db, capabilities, 0, NOW);
  assert.deepEqual(list(), ['sum']);
});

void test('more time than planned brings the next blocks forward and moves nothing', (t) => {
  const { db, capabilities } = setup(t);
  const preview = previewRedo(db, capabilities, 180, NOW);
  assert.deepEqual(preview.moved, []);
  assert.ok(preview.used <= 180);
  const forward = preview.stay.filter((item) => item.from !== null);
  assert.ok(forward.length > 0);
  assert.ok(forward.every((item) => item.from === FRIDAY));
});

void test('A3: undo gives back list, time and lock exactly', async (t) => {
  await t.test('a day nobody started', (inner) => {
    const { db, capabilities, read, rows } = setup(inner);
    const before = rows();
    const placed = read();
    applyRedo(db, capabilities, 60, NOW);
    undoRedo(db, NOW);
    assert.equal(rows(), before);
    assert.deepEqual(read(), placed);
  });
  await t.test('a started day', (inner) => {
    const { db, capabilities, read, tick } = setup(inner);
    tick('leaf-1');
    const placed = read();
    applyRedo(db, capabilities, 60, NOW);
    undoRedo(db, NOW);
    assert.deepEqual(read(), placed);
  });
  await t.test('a second redo goes back to the first one, and a step done meanwhile stays done', (inner) => {
    const { db, capabilities, read, list, tick } = setup(inner);
    applyRedo(db, capabilities, 60, NOW);
    const first = list();
    tick('leaf-1');
    applyRedo(db, capabilities, 0, NOW);
    undoRedo(db, NOW);
    assert.deepEqual(list(), first);
    assert.equal(read().dayMinutes, 60);
    assert.equal(read().blocks.find((item) => item.id === 'leaf')?.openSteps, 1);
  });
  await t.test('nothing to undo is refused', (inner) => {
    assert.throws(() => undoRedo(setup(inner).db, NOW), { code: 'PRECONDITION_FAILED' });
  });
});

void test('A4: the deadline in the preview is the one of the plan after saving', (t) => {
  const { db, capabilities, read, put } = setup(t);
  put('example', 'deadline', 'deadline', FRIDAY);
  const [plan] = previewRedo(db, capabilities, 0, NOW).plans;
  assert.ok(plan);
  assert.equal(plan.lateBefore, 0);
  assert.ok(plan.lateAfter > 0);
  applyRedo(db, capabilities, 0, NOW);
  const [saved] = read().deadlines;
  assert.equal(plan.endAfter, saved?.estimatedEnd);
  assert.equal(plan.lateAfter, saved?.unreachable?.gapMinutes);
  assert.equal(read().redo?.ends.example, plan.endBefore);
});

void test('the redone day ends at midnight', (t) => {
  const { db, capabilities, read } = setup(t);
  applyRedo(db, capabilities, 0, NOW);
  const tomorrow = read(new Date(2027, 0, 15, 9));
  assert.equal(tomorrow.dayMinutes, null);
  assert.equal(tomorrow.redo, null);
  assert.equal(tomorrow.days[0]?.date, FRIDAY);
});
