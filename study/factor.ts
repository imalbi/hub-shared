export function factorOf({
  steps,
}: {
  steps: { subject: string; estimate: number; measured: number }[];
}): { subject: string; count: number; factor: number | null }[] {
  const ratios = new Map<string, number[]>();
  for (const { subject, estimate, measured } of steps) {
    if (!ratios.has(subject)) ratios.set(subject, []);
    if (estimate > 0 && measured > 0) ratios.get(subject)?.push(measured / estimate);
  }
  return Array.from(ratios, ([subject, kept]) => {
    if (kept.length < 5) return { subject, count: kept.length, factor: null };
    const sorted = kept.toSorted((a, b) => a - b);
    const i = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
    return { subject, count: kept.length, factor: Math.round(median * 100) / 100 };
  });
}
