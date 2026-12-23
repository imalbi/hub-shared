const hour = 3_600_000;
const minHours = 28;
const maxHours = 168;
const marginHours = 4;

type Run = { startedAt: Date; searches: number; failedKeys: readonly string[] };

/**
 * How far back a LinkedIn search looks. Results are capped and their order is not guaranteed, so a short window keeps
 * the cap for new postings; after missed or failed nights it widens back to the last run where this search worked.
 * `runs` are the finished real collections, newest first, without the cancelled ones.
 */
export function linkedinHours(key: string, runs: readonly Run[], now: number, fallback: number): number {
  const last = runs.find((run, index) => {
    if (run.failedKeys.includes(key)) return false;
    // A retry runs only the searches that had just failed: it says nothing about the others.
    const before = runs[index + 1]?.failedKeys ?? [];
    return run.searches !== before.length || before.includes(key);
  });
  if (!last) return runs.length ? maxHours : fallback;
  const hours = Math.round((now - last.startedAt.getTime()) / hour) + marginHours;
  return Math.min(maxHours, Math.max(minHours, hours));
}
