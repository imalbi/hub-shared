import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { FormEvent } from 'react';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { Checkbox } from '../../apps/web/src/components/ui/checkbox.tsx';
import { Input } from '../../apps/web/src/components/ui/input.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { m } from './copy.ts';
import { useStudyTRPC, placementOptions } from './use-study.ts';

type MixDraft = {
  hours?: string;
  shares?: Record<string, string>;
  weekdays?: number[];
  maxSubjects?: string;
};
// Only the fields the owner touched, so an untouched one still follows the server.
const drafts = createDraftStore<MixDraft>();

export function StudyMix({
  subjects,
  mix,
  hours,
  suggested,
  states,
}: {
  subjects: { id: string; name: string }[];
  mix: Record<string, number> | null;
  hours: number | null;
  suggested?: Record<string, number>;
  states: Record<string, string>;
}) {
  const narrow = useNarrow();
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const placement = useQuery(placementOptions(trpc));
  const availability = useMutation(
    trpc.setAvailability.mutationOptions({ onSuccess: () => queries.invalidateQueries() }),
  );
  const save = useMutation(trpc.setMix.mutationOptions({ onSuccess: () => queries.invalidateQueries() }));
  const activeSubjects = subjects.filter(
    (subject) => states[subject.id] !== 'paused' && states[subject.id] !== 'passed',
  );
  const draft = useDraft(drafts, subjects.map((subject) => subject.id).join(), {});
  const edit = (change: MixDraft) => draft.set({ ...draft.value, ...change });
  const pending = save.isPending || availability.isPending;
  const settings = placement.data?.settings;
  const weekdays = draft.value.weekdays ?? settings?.weekdays ?? [];
  const share = (id: string, index: number) =>
    draft.value.shares?.[id] ??
    String(mix?.[id] ?? Math.floor(100 / activeSubjects.length) + (index < 100 % activeSubjects.length ? 1 : 0));
  function suggestion() {
    const shares: Array<[string, number]> = subjects.map((subject) => [
      subject.id,
      activeSubjects.includes(subject) ? (suggested?.[subject.id] ?? 0) : 0,
    ]);
    const total = shares.reduce((sum, [, value]) => sum + value, 0);
    return Object.fromEntries(shares.map(([id, value]) => [id, total ? (value * 100) / total : 0]));
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const shares = Object.fromEntries(
      subjects.map((subject) => [
        subject.id,
        states[subject.id] === 'paused' || states[subject.id] === 'passed' ? 0 : Number(data.get(subject.id)),
      ]),
    );
    // A failed save keeps the draft; the alert below says so.
    void Promise.all([
      save.mutateAsync({ hours: Number(data.get('hours')), mix: shares }),
      availability.mutateAsync({
        weekdays: data.getAll('weekdays').map(Number),
        maxSubjects: Number(data.get('maxSubjects')),
      }),
    ]).then(draft.clear, () => {});
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-md border-t border-dashed border-border pt-lg">
      <h3 className="text-title">{m.study_mix()}</h3>
      <div className="grid grid-cols-2 gap-md">
        <Input
          label={m.study_hours()}
          type="number"
          name="hours"
          min="0.1"
          max="168"
          step="0.1"
          value={draft.value.hours ?? String(hours ?? 1)}
          onValueChange={(value) => edit({ hours: value })}
          disabled={pending}
          required
        />
        {activeSubjects.map((subject, index) => (
          <Input
            key={subject.id}
            label={`${subject.name} · ${m.study_share()} %`}
            type="number"
            name={subject.id}
            min="0"
            max="100"
            step="1"
            value={share(subject.id, index)}
            onValueChange={(value) => edit({ shares: { ...draft.value.shares, [subject.id]: value } })}
            disabled={pending}
            required
          />
        ))}
      </div>
      {placement.data && (
        <>
          <fieldset aria-label={m.study_weekdays()} className="flex flex-wrap gap-sm">
            <legend className="text-title">{m.study_weekdays()}</legend>
            {['Dom', 'Lun', 'Mar', 'Mer', 'Gio', 'Ven', 'Sab'].map((day, value) => (
              <Checkbox
                key={day}
                touch={narrow}
                name="weekdays"
                value={value}
                label={day}
                checked={weekdays.includes(value)}
                onCheckedChange={(checked) =>
                  edit({ weekdays: checked ? [...weekdays, value] : weekdays.filter((item) => item !== value) })
                }
                disabled={pending}
              />
            ))}
          </fieldset>
          <Input
            label={m.study_max_subjects()}
            type="number"
            name="maxSubjects"
            min="1"
            max={Math.max(1, activeSubjects.length)}
            value={
              draft.value.maxSubjects ??
              String(Math.min(placement.data.settings.maxSubjects, Math.max(1, activeSubjects.length)))
            }
            onValueChange={(value) => edit({ maxSubjects: value })}
            disabled={pending}
            required
          />
        </>
      )}
      {(save.isError || availability.isError) && <p role="alert">{m.study_error()}</p>}
      <div className="flex flex-wrap items-center gap-sm">
        <button
          type="submit"
          disabled={pending}
          aria-busy={pending}
          className="h-touch cursor-pointer rounded-full bg-primary px-lg text-label text-primary-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-default disabled:opacity-45"
        >
          {pending ? m.action_pending() : m.study_save()}
        </button>
        {suggested && (
          <RegistryButton
            secondary
            label={m.study_apply_mix()}
            disabled={pending}
            action={async () => {
              await save.mutateAsync({ hours: hours ?? 1, mix: suggestion() });
              draft.clear();
            }}
          />
        )}
      </div>
    </form>
  );
}
