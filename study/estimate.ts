export function estimate(days: { minutes?: number; steps: { minutes?: number; done: boolean }[] }[]) {
  let minutes = 0;
  let missing = 0;
  for (const day of days) {
    const open = day.steps.filter((step) => !step.done);
    if (day.minutes !== undefined && day.steps.every((step) => step.minutes === undefined)) {
      // A day-only estimate is divided equally between its steps until the author estimates them individually.
      if (day.steps.length) minutes += (day.minutes * open.length) / day.steps.length;
    } else {
      for (const step of open) {
        if (step.minutes === undefined) missing++;
        else minutes += step.minutes;
      }
    }
  }
  return { minutes, missing };
}
