import { m } from './copy.ts';

export function SubjectEstimate({
  id,
  index,
}: {
  id: string;
  index: {
    mix: Record<string, number> | null;
    weeklyHours: number | null;
    days: { subject: string; estimate: { minutes: number; missing: number } }[];
    hiddenDays: { subject: string; estimate: { minutes: number; missing: number } }[];
  };
}) {
  const share = index.mix?.[id];
  if (share === undefined || index.weeklyHours === null) return null;
  const hours = (index.weeklyHours * share) / 100;
  const remaining = [...index.days, ...index.hiddenDays].filter((day) => day.subject === id);
  const minutes = remaining.reduce((sum, day) => sum + day.estimate.minutes, 0);
  const missing = remaining.reduce((sum, day) => sum + day.estimate.missing, 0);
  const format = (value: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(value);
  return (
    <span className="block text-caption text-muted-foreground">
      {m.study_weekly_share({ share: format(share), hours: format(hours) })}
      {missing > 0
        ? ` · ${m.study_remaining_partial({ hours: format(minutes / 60), count: missing })}`
        : hours > 0 && ` · ${m.study_remaining({ hours: format(minutes / 60), weeks: format(minutes / 60 / hours) })}`}
    </span>
  );
}
