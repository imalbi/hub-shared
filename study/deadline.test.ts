import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluateDeadlines, type DeadlinePlan } from './deadline.ts';
import { place, type Availability } from './placement.ts';

const timer = { focusMinutes: 30, shortBreakMinutes: 5, longBreakMinutes: 15, longBreakEvery: 4 };

function makeDays(planId: string, subject: string, count: number, blockMinutes: number, missingSteps = 0) {
  return Array.from({ length: count }, (_, index) => ({
    planId,
    id: `D${index + 1}`,
    subject,
    title: `${planId} ${index + 1}`,
    blocks: [
      {
        id: `B${index + 1}`,
        title: `Blocco ${index + 1}`,
        steps: [
          ...(blockMinutes > 0 ? [{ id: `s-${index + 1}`, text: 'step', minutes: blockMinutes }] : []),
          ...Array.from({ length: missingSteps }, (_, m) => ({ id: `m-${index + 1}-${m}`, text: 'unestimated' })),
        ],
      },
    ],
  }));
}

function runEval(
  days: ReturnType<typeof makeDays>,
  plans: DeadlinePlan[],
  settings: Availability,
  today: string,
  subjectStates: Record<string, string> = {},
) {
  const placed = place(days, [], settings, timer, today);
  return evaluateDeadlines({
    plans,
    blocks: placed.blocks,
    days: placed.days,
    incompatible: placed.incompatible,
    settings,
    subjectStates,
    timer,
    today,
    startDate: today,
  });
}

void test('reachable deadline reports estimated end and margin in whole days', () => {
  // 4 blocks of 30 min = 120 min + breaks -> fits in 1 day of 3h (180 min) on 2026-12-01 (Tue).
  const days = makeDays('p', 'a', 4, 30);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-12-04' }];
  const settings: Availability = { hours: 15, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'reachable');
  assert.equal(result?.estimatedEnd, '2026-12-01');
  assert.equal(result?.reachable?.marginDays, 3);
  assert.equal(result?.openMinutes, 120);
});

void test('unreachable deadline with two active plans computes gap and all three quantified alternatives under shared budget', () => {
  // Two active plans share ONE weekly budget of 10 h across Mon-Fri (2 h/day = 120 min/day).
  // Plan A: 12 blocks x 30 min (6 h study); Plan B: 12 blocks x 30 min (6 h study). Mix 50/50.
  // Because breaks take 5 min each, 3 blocks/day = 100 min used; over 24 blocks -> 8 study days (Dec 1..Dec 10).
  // Setting Plan A's deadline to 2026-12-04 (Fri, 4 study days from Tue Dec 1) makes it unreachable at 10 h 50/50.
  const days = [...makeDays('a', 's', 12, 30), ...makeDays('b', 's', 12, 30)];
  const plans: DeadlinePlan[] = [
    { id: 'a', title: 'Finder', subjects: ['a:s'], deadline: '2026-12-04' },
    { id: 'b', title: 'Chimica', subjects: ['b:s'], deadline: null },
  ];
  const settings: Availability = {
    hours: 10,
    weekdays: [1, 2, 3, 4, 5],
    maxSubjects: 2,
    mix: { 'a:s': 50, 'b:s': 50 },
  };
  const [planA, planB] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(planA?.status, 'unreachable');
  assert.ok(planA?.unreachable);
  // Two plans share one budget: neither finishes in 2 days as if it owned the whole 10 h/week.
  assert.ok(planA.estimatedEnd && planA.estimatedEnd > '2026-12-04');
  assert.ok(planB?.estimatedEnd && planB.estimatedEnd > '2026-12-04');
  assert.ok(planA.unreachable.gapMinutes > 0);
  // 1. Weekly hours alternative reaches the deadline when applied.
  assert.equal(planA.unreachable.hours.possible, true);
  if (planA.unreachable.hours.possible) {
    assert.ok(planA.unreachable.hours.neededHours > 10);
    assert.ok(planA.unreachable.hours.neededHours <= 168);
    assert.ok(planA.unreachable.hours.resultingEnd <= '2026-12-04');
    const [afterHours] = runEval(
      days,
      plans,
      { ...settings, hours: planA.unreachable.hours.neededHours },
      '2026-12-01',
    );
    assert.equal(afterHours?.status, 'reachable');
  }
  // 2. Mix alternative reaches the deadline and quantifies the delay on the other active plan.
  assert.equal(planA.unreachable.mix.possible, true);
  if (planA.unreachable.mix.possible) {
    assert.ok(planA.unreachable.mix.neededShare > 50);
    assert.equal(
      Object.values(planA.unreachable.mix.mix).reduce((sum, value) => sum + value, 0),
      100,
    );
    const impact = planA.unreachable.mix.otherPlans.find((item) => item.planId === 'b');
    assert.ok(impact);
    assert.equal(impact.oldEnd, planB?.estimatedEnd);
    assert.ok(impact.newEnd === null || (impact.oldEnd !== null && impact.newEnd >= impact.oldEnd));
    const [afterMix] = runEval(days, plans, { ...settings, mix: planA.unreachable.mix.mix }, '2026-12-01');
    assert.equal(afterMix?.status, 'reachable');
  }
  // 3. Move deadline alternative moves to the current estimated end.
  assert.equal(planA.unreachable.move.possible, true);
  if (planA.unreachable.move.possible) {
    assert.equal(planA.unreachable.move.newDeadline, planA.estimatedEnd);
  }
  // Never offers "more weekdays at equal hours" as a remedy.
  assert.equal('weekdays' in planA.unreachable, false);
});

void test('more weekdays at equal weekly hours does not increase capacity or make an unreachable deadline reachable', () => {
  // 20 blocks x 30 min = 10 h study, 5 h/week on 2 days vs 5 days -> deadline in 1 week is still unreachable.
  const days = makeDays('p', 'a', 20, 30);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-12-07' }];
  const twoDays: Availability = { hours: 5, weekdays: [1, 4], maxSubjects: 2, mix: { 'p:a': 100 } };
  const fiveDays: Availability = { hours: 5, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [resTwo] = runEval(days, plans, twoDays, '2026-12-01');
  const [resFive] = runEval(days, plans, fiveDays, '2026-12-01');
  assert.equal(resTwo?.status, 'unreachable');
  assert.equal(resFive?.status, 'unreachable');
  assert.ok(resFive?.estimatedEnd && resTwo?.estimatedEnd && resFive.estimatedEnd >= resTwo.estimatedEnd);
});

void test('hours alternative caps at 168 h per week and says when even 168 h is not enough', () => {
  // 400 blocks x 60 min = 400 h of study; deadline is 7 days away -> impossible even at 168 h/week.
  const days = makeDays('p', 'a', 400, 60);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Grande', subjects: ['p:a'], deadline: '2026-12-07' }];
  const settings: Availability = {
    hours: 20,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    maxSubjects: 2,
    mix: { 'p:a': 100 },
  };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'unreachable');
  assert.equal(result?.unreachable?.hours.possible, false);
  if (result?.unreachable && !result.unreachable.hours.possible) {
    assert.equal(result.unreachable.hours.maxHours, 168);
  }
  assert.equal(result?.unreachable?.mix.possible, false);
  assert.equal(result?.unreachable?.noCapacityRemedy, true);
  assert.equal(result?.unreachable?.move.possible, true);
});

void test('past deadline is flagged without division by zero or automatic hour remedies', () => {
  const days = makeDays('p', 'a', 4, 30);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-11-28' }];
  const settings: Availability = { hours: 10, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'past');
  assert.equal(result?.past?.daysPast, 3);
  assert.equal(result?.unreachable, undefined);
  assert.ok(result?.estimatedEnd);
});

void test('partial estimate (missing step durations) prevents declaring deadline reachable', () => {
  // Even though estimated work fits well before deadline, missing step durations block "reachable".
  const days = [...makeDays('p', 'a', 2, 30), ...makeDays('p', 'a', 1, 0, 2).map((d, i) => ({ ...d, id: `M${i}` }))];
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-12-20' }];
  const settings: Availability = { hours: 20, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'partial');
  assert.equal(result?.partial?.missingSteps, 2);
  assert.deepEqual(result?.partial?.incompatibleBlocks, []);
  assert.ok(result?.estimatedEnd);
});

void test('incompatible block (longer than daily budget) prevents declaring deadline reachable', () => {
  // Daily budget is 60 min (5 h / 5 days), block is 120 min -> incompatible ("da dividere").
  const days = makeDays('p', 'a', 1, 120);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-12-20' }];
  const settings: Availability = { hours: 5, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'partial');
  assert.equal(result?.partial?.incompatibleBlocks.length, 1);
  assert.equal(result?.partial?.incompatibleBlocks[0]?.minutes, 120);
});

void test('incomplete availability (missing weekdays or hours) reports estimated volume without promising a calendar date', () => {
  const days = makeDays('p', 'a', 240, 30); // 120 h open
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Piano P', subjects: ['p:a'], deadline: '2026-12-20' }];
  const noWeekdays: Availability = { hours: 40, weekdays: [], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [resNoDays] = runEval(days, plans, noWeekdays, '2026-12-01');
  assert.equal(resNoDays?.status, 'incomplete');
  assert.equal(resNoDays?.estimatedEnd, null);
  assert.equal(resNoDays?.openMinutes, 7200);
  assert.equal(resNoDays?.incomplete?.missing, 'weekdays');
  assert.equal(resNoDays?.incomplete?.estimatedWeeks, 3);

  const noHours: Availability = { hours: null, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [resNoHours] = runEval(days, plans, noHours, '2026-12-01');
  assert.equal(resNoHours?.status, 'incomplete');
  assert.equal(resNoHours?.estimatedEnd, null);
  assert.equal(resNoHours?.incomplete?.missing, 'hours');
  assert.equal(resNoHours?.incomplete?.estimatedWeeks, null);
});

void test('single active plan with unreachable deadline marks mix alternative unavailable', () => {
  const days = makeDays('p', 'a', 12, 30);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Solo', subjects: ['p:a'], deadline: '2026-12-02' }];
  const settings: Availability = { hours: 5, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const [result] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(result?.status, 'unreachable');
  assert.equal(result?.unreachable?.mix.possible, false);
  if (result?.unreachable && !result.unreachable.mix.possible) {
    assert.equal(result.unreachable.mix.reason, 'single_plan');
  }
});

void test('completed plan with a future deadline is immediately reachable', () => {
  const days = makeDays('p', 'a', 1, 30);
  const plans: DeadlinePlan[] = [{ id: 'p', title: 'Finito', subjects: ['p:a'], deadline: '2026-12-10' }];
  const settings: Availability = { hours: 10, weekdays: [1, 2, 3, 4, 5], maxSubjects: 2, mix: { 'p:a': 100 } };
  const placed = place(days, [{ planId: 'p', kind: 'step', id: 's-1', value: 'done' }], settings, timer, '2026-12-01');
  const [result] = evaluateDeadlines({
    plans,
    blocks: placed.blocks,
    days: placed.days,
    incompatible: placed.incompatible,
    settings,
    subjectStates: {},
    timer,
    today: '2026-12-01',
    startDate: '2026-12-01',
  });
  assert.equal(result?.status, 'reachable');
  assert.equal(result?.openMinutes, 0);
  assert.equal(result?.estimatedEnd, '2026-12-01');
  assert.equal(result?.reachable?.marginDays, 9);
});

void test('mix alternative keeps paused and passed subjects at 0 while summing to 100', () => {
  const days = [...makeDays('a', 's1', 12, 30), ...makeDays('b', 's1', 12, 30)];
  const plans: DeadlinePlan[] = [
    { id: 'a', title: 'Finder', subjects: ['a:s1', 'a:s2'], deadline: '2026-12-04' },
    { id: 'b', title: 'Chimica', subjects: ['b:s1'], deadline: null },
  ];
  const settings: Availability = {
    hours: 10,
    weekdays: [1, 2, 3, 4, 5],
    maxSubjects: 2,
    mix: { 'a:s1': 50, 'a:s2': 0, 'b:s1': 50 },
  };
  const [planA] = runEval(days, plans, settings, '2026-12-01', { 'a:s2': 'paused' });
  assert.equal(planA?.status, 'unreachable');
  assert.equal(planA?.unreachable?.mix.possible, true);
  if (planA?.unreachable?.mix.possible) {
    assert.equal(planA.unreachable.mix.mix['a:s2'], 0);
    assert.equal(
      Object.values(planA.unreachable.mix.mix).reduce((sum, value) => sum + value, 0),
      100,
    );
  }
});

void test('incomplete availability splits weekly hours by mix share across active plans', () => {
  // 16 h open per plan, 20 h/week total at 50/50 -> 10 h/week each -> ~2 weeks (not 1 week).
  const days = [...makeDays('a', 's1', 16, 60), ...makeDays('b', 's1', 16, 60)];
  const plans: DeadlinePlan[] = [
    { id: 'a', title: 'Finder', subjects: ['a:s1'], deadline: '2026-12-10' },
    { id: 'b', title: 'Chimica', subjects: ['b:s1'], deadline: null },
  ];
  const settings: Availability = { hours: 20, weekdays: [], maxSubjects: 2, mix: { 'a:s1': 50, 'b:s1': 50 } };
  const [planA, planB] = runEval(days, plans, settings, '2026-12-01');
  assert.equal(planA?.status, 'incomplete');
  assert.equal(planB?.status, 'incomplete');
  assert.equal(planA?.incomplete?.estimatedWeeks, 2);
  assert.equal(planB?.incomplete?.estimatedWeeks, 2);
});

void test('evaluateDeadlines sees daysOff in reachability, gap, remedies and shift metadata', () => {
  // 4 blocks of 60 min each, 2 plans at 50/50, 21 h/week across 7 days -> 3 h/day -> 4 days (Dec 1..4).
  const days = [...makeDays('a', 's1', 4, 60), ...makeDays('b', 's1', 4, 60)];
  const plans: DeadlinePlan[] = [
    { id: 'a', title: 'Finder', subjects: ['a:s1'], deadline: '2026-12-04' },
    { id: 'b', title: 'Chimica', subjects: ['b:s1'], deadline: null },
  ];
  const baseSettings: Availability = {
    hours: 21,
    weekdays: [0, 1, 2, 3, 4, 5, 6],
    maxSubjects: 2,
    mix: { 'a:s1': 50, 'b:s1': 50 },
  };
  const [withoutOff] = runEval(days, plans, baseSettings, '2026-12-01');
  assert.equal(withoutOff?.status, 'reachable');
  assert.equal(withoutOff?.estimatedEnd, '2026-12-04');
  assert.equal(withoutOff?.reachable?.daysOffShift, undefined);

  // Marking Dec 2 off leaves only 3 study days before Dec 4 -> becomes unreachable with gap and remedies.
  const [withOff] = runEval(days, plans, { ...baseSettings, daysOff: ['2026-12-02'] }, '2026-12-01');
  assert.equal(withOff?.status, 'unreachable');
  assert.equal(withOff?.estimatedEnd, '2026-12-05');
  assert.equal(withOff?.unreachable?.daysLate, 1);
  assert.equal(withOff?.unreachable?.gapMinutes, 60);
  assert.equal(withOff?.unreachable?.hours.possible, true);
  assert.equal(withOff?.unreachable?.mix.possible, true);
  assert.deepEqual(withOff?.unreachable?.move, {
    possible: true,
    currentDeadline: '2026-12-04',
    newDeadline: '2026-12-05',
  });
  if (withOff?.unreachable?.hours.possible) {
    assert.ok(withOff.unreachable.hours.neededHours > 21);
    assert.ok(withOff.unreachable.hours.resultingEnd <= '2026-12-04');
  }

  // With a looser deadline (Dec 6), the same day off keeps the plan reachable and records the 1-day shift.
  const loosePlans: DeadlinePlan[] = [
    { id: 'a', title: 'Finder', subjects: ['a:s1'], deadline: '2026-12-06' },
    { id: 'b', title: 'Chimica', subjects: ['b:s1'], deadline: null },
  ];
  const [shiftedReachable] = runEval(days, loosePlans, { ...baseSettings, daysOff: ['2026-12-02'] }, '2026-12-01');
  assert.equal(shiftedReachable?.status, 'reachable');
  assert.equal(shiftedReachable?.estimatedEnd, '2026-12-05');
  assert.equal(shiftedReachable?.reachable?.marginDays, 1);
  assert.deepEqual(shiftedReachable?.reachable?.daysOffShift, { days: 1, dates: ['2026-12-02'] });
});
