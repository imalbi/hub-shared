import type { PomodoroDurations } from '../../apps/server/src/core/capabilities.ts';
import { scheduleBlocks, type Availability } from './placement.ts';

export const MAX_WEEKLY_HOURS = 168;

export type DeadlinePlan = {
  id: string;
  title: string;
  subjects: string[];
  deadline: string | null;
};

export type DeadlineBlock = {
  id: string;
  key: string;
  planId: string;
  dayId: string;
  title: string;
  subject: string;
  minutes: number;
  missing: number;
  openSteps: number;
};

export type PlacedDay = {
  date: string;
  blocks: readonly DeadlineBlock[];
  used: number;
  free: number;
};

export type DeadlineInput = {
  plans: readonly DeadlinePlan[];
  blocks: readonly DeadlineBlock[];
  days: readonly PlacedDay[];
  incompatible: readonly DeadlineBlock[];
  settings: Availability;
  subjectStates: Record<string, string>;
  timer: PomodoroDurations;
  today: string;
  startDate: string;
  excluded?: ReadonlySet<string>;
  lockedTodayBlocks?: readonly DeadlineBlock[];
};

export type OtherPlanSummary = {
  planId: string;
  planTitle: string;
  share: number;
  estimatedEnd: string | null;
  deadline: string | null;
};

export type OtherPlanImpact = {
  planId: string;
  planTitle: string;
  share: number;
  oldEnd: string | null;
  newEnd: string | null;
  deadline: string | null;
};

export type HoursAlternative =
  | {
      possible: true;
      currentHours: number;
      neededHours: number;
      resultingEnd: string;
      mix: Record<string, number>;
    }
  | {
      possible: false;
      currentHours: number;
      maxHours: 168;
      resultingEnd: string | null;
    };

export type MixAlternative =
  | {
      possible: true;
      currentShare: number;
      neededShare: number;
      resultingEnd: string;
      mix: Record<string, number>;
      otherPlans: OtherPlanImpact[];
    }
  | {
      possible: false;
      reason: 'single_plan' | 'not_enough';
      currentShare: number;
    };

export type MoveAlternative =
  | {
      possible: true;
      currentDeadline: string;
      newDeadline: string;
    }
  | {
      possible: false;
      currentDeadline: string;
    };

export type PlanDeadlineStatus = 'none' | 'incomplete' | 'past' | 'partial' | 'reachable' | 'unreachable';

export type PlanDeadline = {
  planId: string;
  planTitle: string;
  deadline: string | null;
  status: PlanDeadlineStatus;
  openMinutes: number;
  estimatedEnd: string | null;
  planShare: number;
  otherPlans: OtherPlanSummary[];
  incomplete?: {
    missing: 'weekdays' | 'hours' | 'both';
    estimatedWeeks: number | null;
  };
  past?: {
    daysPast: number;
  };
  partial?: {
    missingSteps: number;
    incompatibleBlocks: { key: string; title: string; minutes: number }[];
  };
  reachable?: {
    marginDays: number;
    daysOffShift?: {
      days: number;
      dates: string[];
    };
  };
  unreachable?: {
    daysLate: number | null;
    gapMinutes: number;
    hours: HoursAlternative;
    mix: MixAlternative;
    move: MoveAlternative;
    noCapacityRemedy: boolean;
  };
};

export function diffDays(from: string, to: string) {
  return Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
}

function isSubjectActive(subjectStates: Record<string, string>, key: string) {
  const state = subjectStates[key];
  return state !== 'paused' && state !== 'passed';
}

function planEndDate(days: readonly PlacedDay[], planId: string) {
  let end: string | null = null;
  for (const day of days) {
    if (day.blocks.some((block) => block.planId === planId && block.openSteps > 0)) end = day.date;
  }
  return end;
}

function planShareOf(subjects: readonly string[], mix: Record<string, number>) {
  return subjects.reduce((sum, key) => sum + (mix[key] ?? 0), 0);
}

function distributeIntegers(total: number, keys: readonly string[], weights: Record<string, number>) {
  if (!keys.length) return new Map<string, number>();
  const weightSum = keys.reduce((sum, key) => sum + Math.max(0, weights[key] ?? 0), 0);
  const raw = keys.map((key) => {
    const share = weightSum > 0 ? (total * Math.max(0, weights[key] ?? 0)) / weightSum : total / keys.length;
    const floor = Math.floor(share);
    return { key, floor, remainder: share - floor };
  });
  let remaining = total - raw.reduce((sum, item) => sum + item.floor, 0);
  const sorted = [...raw].toSorted((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < sorted.length && remaining > 0; i++) {
    const item = sorted[i];
    if (item) {
      item.floor += 1;
      remaining -= 1;
    }
  }
  return new Map(raw.map((item) => [item.key, item.floor]));
}

function buildMixForPlanShare(
  allSubjects: readonly string[],
  targetActiveKeys: readonly string[],
  otherActiveKeys: readonly string[],
  currentMix: Record<string, number>,
  targetPct: number,
) {
  const targetMap = distributeIntegers(targetPct, targetActiveKeys, currentMix);
  const otherMap = distributeIntegers(100 - targetPct, otherActiveKeys, currentMix);
  return Object.fromEntries(allSubjects.map((key) => [key, targetMap.get(key) ?? otherMap.get(key) ?? 0]));
}

function simulate(input: DeadlineInput, settings: Availability) {
  const excluded = input.excluded ? new Set(input.excluded) : new Set<string>();
  const placed = scheduleBlocks(input.blocks, settings, input.timer, input.startDate, excluded);
  const days: PlacedDay[] = input.lockedTodayBlocks?.length
    ? [{ date: input.today, blocks: input.lockedTodayBlocks, used: 0, free: 0 }, ...placed.days]
    : placed.days;
  return { ...placed, days };
}

function planFits(sim: ReturnType<typeof simulate>, planId: string, deadline: string, activeOpenCount: number) {
  if (sim.incompatible.some((block) => block.planId === planId)) return false;
  if (activeOpenCount === 0) return true;
  // Every active open block of the plan must be placed and finish on or before the deadline.
  const placedKeys = new Set(
    sim.days.flatMap((day) =>
      day.blocks.filter((block) => block.planId === planId && block.openSteps > 0).map((b) => b.key),
    ),
  );
  if (placedKeys.size < activeOpenCount) return false;
  const end = planEndDate(sim.days, planId);
  return end !== null && end <= deadline;
}

function findHoursAlternative(
  input: DeadlineInput,
  plan: DeadlinePlan,
  deadline: string,
  activeOpenCount: number,
): HoursAlternative {
  const currentHours = input.settings.hours ?? 0;
  const atMax = simulate(input, { ...input.settings, hours: MAX_WEEKLY_HOURS });
  if (!planFits(atMax, plan.id, deadline, activeOpenCount)) {
    return {
      possible: false,
      currentHours,
      maxHours: MAX_WEEKLY_HOURS,
      resultingEnd: planEndDate(atMax.days, plan.id),
    };
  }
  const minHalf = Math.min(MAX_WEEKLY_HOURS * 2, Math.floor(currentHours * 2) + 1);
  let lo = minHalf;
  let hi = MAX_WEEKLY_HOURS * 2;
  let bestSim = atMax;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const sim = simulate(input, { ...input.settings, hours: mid / 2 });
    if (planFits(sim, plan.id, deadline, activeOpenCount)) {
      hi = mid;
      bestSim = sim;
    } else {
      lo = mid + 1;
    }
  }
  // Step down while adjacent half-hour values also fit in case discrete block packing shifted earlier.
  while (hi - 1 >= minHalf) {
    const prev = simulate(input, { ...input.settings, hours: (hi - 1) / 2 });
    if (!planFits(prev, plan.id, deadline, activeOpenCount)) break;
    hi -= 1;
    bestSim = prev;
  }
  const resultingEnd = planEndDate(bestSim.days, plan.id) ?? input.today;
  return {
    possible: true,
    currentHours,
    neededHours: hi / 2,
    resultingEnd,
    mix: { ...input.settings.mix },
  };
}

function findMixAlternative(
  input: DeadlineInput,
  plan: DeadlinePlan,
  deadline: string,
  activeOpenCount: number,
  baseEnds: Map<string, string | null>,
): MixAlternative {
  const allSubjects = input.plans.flatMap((item) => item.subjects);
  const targetActiveKeys = plan.subjects.filter((key) => isSubjectActive(input.subjectStates, key));
  const otherActiveKeys = allSubjects.filter(
    (key) => !plan.subjects.includes(key) && isSubjectActive(input.subjectStates, key),
  );
  const currentShare = Math.round(planShareOf(plan.subjects, input.settings.mix));
  if (!otherActiveKeys.length || !targetActiveKeys.length) {
    return { possible: false, reason: 'single_plan', currentShare };
  }
  if (currentShare >= 100) {
    return { possible: false, reason: 'not_enough', currentShare };
  }
  const maxMix = buildMixForPlanShare(allSubjects, targetActiveKeys, otherActiveKeys, input.settings.mix, 100);
  const atMax = simulate(input, { ...input.settings, mix: maxMix });
  if (!planFits(atMax, plan.id, deadline, activeOpenCount)) {
    return { possible: false, reason: 'not_enough', currentShare };
  }
  const minPct = Math.min(100, currentShare + 1);
  let lo = minPct;
  let hi = 100;
  let bestMix = maxMix;
  let bestSim = atMax;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate = buildMixForPlanShare(allSubjects, targetActiveKeys, otherActiveKeys, input.settings.mix, mid);
    const sim = simulate(input, { ...input.settings, mix: candidate });
    if (planFits(sim, plan.id, deadline, activeOpenCount)) {
      hi = mid;
      bestMix = candidate;
      bestSim = sim;
    } else {
      lo = mid + 1;
    }
  }
  while (hi - 1 >= minPct) {
    const candidate = buildMixForPlanShare(allSubjects, targetActiveKeys, otherActiveKeys, input.settings.mix, hi - 1);
    const prev = simulate(input, { ...input.settings, mix: candidate });
    if (!planFits(prev, plan.id, deadline, activeOpenCount)) break;
    hi -= 1;
    bestMix = candidate;
    bestSim = prev;
  }
  const otherPlans: OtherPlanImpact[] = input.plans
    .filter((other) => other.id !== plan.id)
    .map((other) => ({
      planId: other.id,
      planTitle: other.title,
      share: Math.round(planShareOf(other.subjects, bestMix)),
      oldEnd: baseEnds.get(other.id) ?? null,
      newEnd: planEndDate(bestSim.days, other.id),
      deadline: other.deadline,
    }));
  return {
    possible: true,
    currentShare,
    neededShare: hi,
    resultingEnd: planEndDate(bestSim.days, plan.id) ?? input.today,
    mix: bestMix,
    otherPlans,
  };
}

export function evaluateDeadlines(input: DeadlineInput): PlanDeadline[] {
  const missingHours = !input.settings.hours || input.settings.hours <= 0;
  const missingWeekdays = !input.settings.weekdays.length;
  const isIncomplete = missingHours || missingWeekdays;
  const baseEnds = new Map(input.plans.map((plan) => [plan.id, planEndDate(input.days, plan.id)]));
  const activeDaysOff = input.settings.daysOff ?? [];
  let unshiftedEnds: Map<string, string | null> | null = null;
  if (!isIncomplete && activeDaysOff.length) {
    const sim = simulate(input, { ...input.settings, daysOff: [] });
    unshiftedEnds = new Map(input.plans.map((plan) => [plan.id, planEndDate(sim.days, plan.id)]));
  }

  return input.plans.map((plan) => {
    const activeOpenBlocks = input.blocks.filter(
      (block) => block.planId === plan.id && block.openSteps > 0 && isSubjectActive(input.subjectStates, block.subject),
    );
    const openMinutes = activeOpenBlocks.reduce((sum, block) => sum + block.minutes, 0);
    const planShare = Math.round(planShareOf(plan.subjects, input.settings.mix));
    const otherPlans: OtherPlanSummary[] = input.plans
      .filter((other) => other.id !== plan.id)
      .map((other) => ({
        planId: other.id,
        planTitle: other.title,
        share: Math.round(planShareOf(other.subjects, input.settings.mix)),
        estimatedEnd: isIncomplete ? null : (baseEnds.get(other.id) ?? null),
        deadline: other.deadline,
      }));

    if (isIncomplete) {
      const missing: 'weekdays' | 'hours' | 'both' =
        missingHours && missingWeekdays ? 'both' : missingHours ? 'hours' : 'weekdays';
      const weeklyMinutes = (input.settings.hours ?? 0) * 60;
      const effectiveWeeklyMinutes = planShare > 0 ? (weeklyMinutes * planShare) / 100 : weeklyMinutes;
      const estimatedWeeks =
        !missingHours && effectiveWeeklyMinutes > 0
          ? openMinutes === 0
            ? 0
            : Math.max(1, Math.round(openMinutes / effectiveWeeklyMinutes))
          : null;
      return {
        planId: plan.id,
        planTitle: plan.title,
        deadline: plan.deadline,
        status: 'incomplete',
        openMinutes,
        estimatedEnd: null,
        planShare,
        otherPlans,
        incomplete: { missing, estimatedWeeks },
      };
    }

    const baseEnd = baseEnds.get(plan.id) ?? null;
    const estimatedEnd = activeOpenBlocks.length === 0 ? input.today : baseEnd;

    const deadline = plan.deadline;
    if (!deadline) {
      return {
        planId: plan.id,
        planTitle: plan.title,
        deadline: null,
        status: 'none',
        openMinutes,
        estimatedEnd,
        planShare,
        otherPlans,
      };
    }

    if (deadline < input.today) {
      return {
        planId: plan.id,
        planTitle: plan.title,
        deadline,
        status: 'past',
        openMinutes,
        estimatedEnd,
        planShare,
        otherPlans,
        past: { daysPast: diffDays(deadline, input.today) },
      };
    }

    // Missing step estimates or incompatible blocks anywhere in the shared active schedule prevent declaring reachable.
    const planMissing = activeOpenBlocks.reduce((sum, block) => sum + block.missing, 0);
    const allActiveMissing = input.blocks
      .filter((block) => block.openSteps > 0 && isSubjectActive(input.subjectStates, block.subject))
      .reduce((sum, block) => sum + block.missing, 0);
    const missingSteps = planMissing > 0 ? planMissing : allActiveMissing;
    const planIncompatible = input.incompatible.filter((block) => block.planId === plan.id);
    const incompatibleList = planIncompatible.length ? planIncompatible : input.incompatible;
    if (missingSteps > 0 || incompatibleList.length > 0) {
      return {
        planId: plan.id,
        planTitle: plan.title,
        deadline,
        status: 'partial',
        openMinutes,
        estimatedEnd,
        planShare,
        otherPlans,
        partial: {
          missingSteps,
          incompatibleBlocks: incompatibleList.map((block) => ({
            key: block.key,
            title: block.title,
            minutes: block.minutes,
          })),
        },
      };
    }

    if (activeOpenBlocks.length === 0 || (estimatedEnd !== null && estimatedEnd <= deadline)) {
      const end = estimatedEnd ?? input.today;
      const unshiftedEnd = unshiftedEnds?.get(plan.id) ?? null;
      const shiftDays =
        activeOpenBlocks.length > 0 && unshiftedEnd && end > unshiftedEnd ? diffDays(unshiftedEnd, end) : 0;
      const shiftDates =
        shiftDays > 0
          ? activeDaysOff.filter((date) => {
              if (date < input.startDate || date > end) return false;
              const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
              return input.settings.weekdays.includes(weekday);
            })
          : [];
      return {
        planId: plan.id,
        planTitle: plan.title,
        deadline,
        status: 'reachable',
        openMinutes,
        estimatedEnd: end,
        planShare,
        otherPlans,
        reachable: {
          marginDays: Math.max(0, diffDays(end, deadline)),
          ...(shiftDays > 0 && shiftDates.length > 0 ? { daysOffShift: { days: shiftDays, dates: shiftDates } } : {}),
        },
      };
    }

    const placedOnOrBefore = new Set(
      input.days.filter((day) => day.date <= deadline).flatMap((day) => day.blocks.map((block) => block.key)),
    );
    const gapMinutes = activeOpenBlocks
      .filter((block) => !placedOnOrBefore.has(block.key))
      .reduce((sum, block) => sum + block.minutes, 0);
    const hours = findHoursAlternative(input, plan, deadline, activeOpenBlocks.length);
    const mix = findMixAlternative(input, plan, deadline, activeOpenBlocks.length, baseEnds);
    const move: MoveAlternative = estimatedEnd
      ? { possible: true, currentDeadline: deadline, newDeadline: estimatedEnd }
      : { possible: false, currentDeadline: deadline };

    return {
      planId: plan.id,
      planTitle: plan.title,
      deadline,
      status: 'unreachable',
      openMinutes,
      estimatedEnd,
      planShare,
      otherPlans,
      unreachable: {
        daysLate: estimatedEnd ? diffDays(deadline, estimatedEnd) : null,
        gapMinutes,
        hours,
        mix,
        move,
        noCapacityRemedy: !hours.possible && !mix.possible,
      },
    };
  });
}
