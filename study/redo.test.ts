import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCapabilityRegistry, type OwnerTimedEvent } from '../../apps/server/src/core/capabilities.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { readPlacement } from './placement-read.ts';
import { planSchema } from './plan.ts';
import { applyRedo, applyTomorrow, clearTomorrow, previewRedo, previewTomorrow, undoRedo } from './redo.ts';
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

const usual = (hours: number) => (db: ReturnType<typeof setup>['db']) =>
  db.$client.prepare('UPDATE preferences SET weekly_hours = ?').run(hours * 60);
const on = (read: ReturnType<typeof setup>['read'], date: string, now = NOW) =>
  read(now).days.find((day) => day.date === date);

void test('tomorrow A1: the preview writes nothing and saving gives the days it showed', (t) => {
  const { db, capabilities, read, rows } = setup(t);
  const before = rows();
  const preview = previewTomorrow(db, capabilities, FRIDAY, 30, NOW);
  assert.equal(rows(), before);
  applyTomorrow(db, capabilities, FRIDAY, 30, NOW);
  assert.deepEqual(
    on(read, FRIDAY)?.blocks.map((block) => block.title),
    preview.stay.map((block) => block.title),
  );
  assert.equal(preview.used, on(read, FRIDAY)?.used);
  for (const target of preview.moved)
    assert.ok(
      target.blocks.every((block) => on(read, target.date ?? '')?.blocks.some((item) => item.key === block.key)),
    );
  assert.deepEqual(read().tomorrow, { date: FRIDAY, minutes: 30, studies: true });
});

void test('tomorrow A2: less, zero and more than usual', async (t) => {
  await t.test('less moves blocks on', (inner) => {
    const { db, capabilities } = setup(inner);
    const preview = previewTomorrow(db, capabilities, FRIDAY, 30, NOW);
    assert.equal(preview.stay.length, 1);
    assert.equal(preview.moved.flatMap((day) => day.blocks).length, 2);
  });
  await t.test('zero empties the day', (inner) => {
    const { db, capabilities, read } = setup(inner);
    applyTomorrow(db, capabilities, FRIDAY, 0, NOW);
    assert.equal(on(read, FRIDAY), undefined);
    assert.equal(new Set(read().days.flatMap((day) => day.blocks.map((block) => block.key))).size, 7);
  });
  await t.test('more than usual brings blocks forward', (inner) => {
    const { db, capabilities, read } = setup(inner);
    usual(3)(db);
    const preview = previewTomorrow(db, capabilities, FRIDAY, 180, NOW);
    assert.deepEqual(preview.moved, []);
    assert.ok(preview.stay.some((block) => block.from !== null));
    assert.ok(preview.used > 60 && preview.used <= 180);
    applyTomorrow(db, capabilities, FRIDAY, 180, NOW);
    assert.equal(on(read, FRIDAY)?.used, preview.used);
    assert.equal((on(read, FRIDAY)?.used ?? 0) + (on(read, FRIDAY)?.free ?? 0), 180);
  });
  await t.test('appointments of that date are not subtracted again', (inner) => {
    const { db, capabilities, read } = setup(inner, [{ day: FRIDAY, start: '17:00', end: '17:30', title: 'Dentista' }]);
    assert.equal(read().timedReductions[FRIDAY]?.minutes, 60);
    applyTomorrow(db, capabilities, FRIDAY, 90, NOW);
    assert.equal(read().timedReductions[FRIDAY], undefined);
    assert.equal((on(read, FRIDAY)?.used ?? 0) + (on(read, FRIDAY)?.free ?? 0), 90);
  });
  await t.test('the deadlines shown are those of the plan after saving', (inner) => {
    const { db, capabilities, read, put } = setup(inner);
    put('example', 'deadline', 'deadline', FRIDAY);
    const [plan] = previewTomorrow(db, capabilities, FRIDAY, 0, NOW).plans;
    applyTomorrow(db, capabilities, FRIDAY, 0, NOW);
    const [saved] = read().deadlines;
    assert.equal(plan?.endAfter, saved?.estimatedEnd);
    assert.equal(plan?.lateAfter, saved?.unreachable?.gapMinutes);
  });
});

void test('tomorrow A3: the number belongs to the date', async (t) => {
  const next = new Date(2027, 0, 15, 9);
  await t.test('it holds when tomorrow is today, before and after the first tick and under a redo', (inner) => {
    const { db, capabilities, read, put } = setup(inner);
    applyTomorrow(db, capabilities, FRIDAY, 30, NOW);
    const planned = read(next);
    assert.equal(planned.dayMinutes, 30);
    assert.equal(planned.days[0]?.blocks.length, 1);
    const [day] = planned.days;
    assert.ok(day);
    put(
      '*',
      'session',
      'session',
      JSON.stringify({
        date: day.date,
        keys: day.blocks.map((block) => block.key),
        used: day.used,
        free: day.free,
        budget: planned.budget,
      }),
    );
    const started = read(next);
    assert.equal(started.dayMinutes, 30);
    applyRedo(db, capabilities, 120, next);
    assert.equal(read(next).dayMinutes, 120);
    undoRedo(db, next);
    assert.equal(read(next).dayMinutes, 30);
    assert.deepEqual(read(next).days, started.days);
  });
  await t.test('clearing gives back the plan before', (inner) => {
    const { db, capabilities, read } = setup(inner);
    const placed = read();
    applyTomorrow(db, capabilities, FRIDAY, 30, NOW);
    clearTomorrow(db, FRIDAY, NOW);
    assert.deepEqual(read(), placed);
  });
  await t.test('past dates are dropped', (inner) => {
    const { db, capabilities, read } = setup(inner);
    applyTomorrow(db, capabilities, FRIDAY, 30, NOW);
    assert.deepEqual(read(new Date(2027, 0, 18, 9)).settings.dayMinutes, {});
  });
  await t.test('a sheet left open past midnight, or a day without study, is refused', (inner) => {
    const { db, capabilities, rows } = setup(inner);
    const before = rows();
    assert.throws(() => applyTomorrow(db, capabilities, FRIDAY, 30, next), { code: 'PRECONDITION_FAILED' });
    // Friday's tomorrow is Saturday, not a study day.
    assert.throws(() => applyTomorrow(db, capabilities, '2027-01-16', 30, next), { code: 'PRECONDITION_FAILED' });
    assert.throws(() => clearTomorrow(db, FRIDAY, next), { code: 'PRECONDITION_FAILED' });
    assert.equal(rows(), before);
  });
});
