import { useMutation, useQueryClient } from '@tanstack/react-query';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { m } from './copy.ts';
import { useStudyTRPC, type StudyPlacement } from './use-study.ts';

type Factor = StudyPlacement['factors'][number];

const label = (value: number) => value.toLocaleString('it', { maximumFractionDigits: 2 });

function FactorRow({ item }: { item: Factor }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const set = useMutation(
    trpc.setFactor.mutationOptions({ meta: { inlineError: true }, onSuccess: () => queries.invalidateQueries() }),
  );
  const change = (factor: number | null) => set.mutateAsync({ plan: item.plan, subject: item.subject, factor });
  return (
    <div className="flex flex-col gap-xs border-t border-dashed border-border pt-sm first:border-t-0 first:pt-0">
      <p className="text-body">
        {item.factor === null
          ? m.study_factor_few()
          : m.study_factor_line({ subject: item.title, factor: label(item.factor), count: item.count })}
      </p>
      {item.applied !== null && (
        <p className="text-caption text-muted-foreground">{m.study_factor_applied({ factor: label(item.applied) })}</p>
      )}
      <div className="flex flex-wrap items-center gap-sm">
        {item.factor !== null && item.applied !== item.factor && (
          <RegistryButton secondary label={m.study_factor_apply()} action={() => change(item.factor)} />
        )}
        {item.applied !== null && (
          <RegistryButton secondary label={m.study_factor_remove()} action={() => change(null)} />
        )}
      </div>
    </div>
  );
}

/** Measured steps against their estimate, per subject; the factor changes nothing until the owner applies it. */
export function FactorCard({ factors, planId }: { factors: StudyPlacement['factors']; planId: string | null }) {
  const items = factors.filter(
    (item) => (!planId || item.plan === planId) && (item.count > 0 || item.applied !== null),
  );
  if (items.length === 0) return null;
  return (
    <section
      aria-label={m.study_factor_title()}
      className="flex flex-col gap-sm rounded-lg border border-border bg-surface p-md"
    >
      <h3 className="text-title">{m.study_factor_title()}</h3>
      {items.map((item) => (
        <FactorRow key={`${item.plan}:${item.subject}`} item={item} />
      ))}
    </section>
  );
}
