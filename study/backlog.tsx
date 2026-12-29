import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { Input } from '../../apps/web/src/components/ui/input.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { Textarea } from '../../apps/web/src/components/ui/textarea.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { m } from './copy.ts';
import { PhoneDrawer, SubmitButton } from './form-parts.tsx';
import { useStudyTRPC, type StudyBacklogEntry } from './use-study.ts';

const statuses = [
  { value: 'todo', label: m.study_backlog_todo() },
  { value: 'active', label: m.study_backlog_active() },
  { value: 'completed', label: m.study_backlog_completed() },
];
const isStatus = (value: string): value is StudyBacklogEntry['status'] =>
  value === 'todo' || value === 'active' || value === 'completed';

type BacklogFields = Pick<StudyBacklogEntry, 'title' | 'note' | 'url' | 'status'>;
// Only the fields the owner touched, so an untouched one still follows the server.
const drafts = createDraftStore<Partial<BacklogFields>>();

function BacklogForm({ entry, onDone }: { entry?: StudyBacklogEntry; onDone: (saved?: string) => void }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const save = useMutation(trpc.saveBacklog.mutationOptions({ meta: { inlineError: true } }));
  const draft = useDraft(drafts, entry?.id ?? 'new', {});
  const { title, note, url, status }: BacklogFields = {
    title: entry?.title ?? '',
    note: entry?.note ?? '',
    url: entry?.url ?? '',
    status: entry?.status ?? 'todo',
    ...draft.value,
  };
  const edit = (change: Partial<BacklogFields>) => draft.set({ ...draft.value, ...change });
  async function submit() {
    const { id } = await save.mutateAsync({ id: entry?.id, title, note, url, status });
    draft.clear();
    await queries.invalidateQueries({ queryKey: trpc.backlog.queryKey() });
    onDone(id);
  }
  return (
    <form
      aria-label={entry ? m.study_backlog_edit() : m.study_backlog_add()}
      className="flex max-w-dialog-lg flex-col gap-md"
      onSubmit={(event) => event.preventDefault()}
    >
      <Input
        label={m.study_backlog_title()}
        value={title}
        onValueChange={(value) => edit({ title: value })}
        maxLength={200}
        disabled={save.isPending}
        required
      />
      <Textarea
        label={m.study_backlog_note()}
        value={note}
        onValueChange={(value) => edit({ note: value })}
        minRows={2}
        maxLength={1000}
        disabled={save.isPending}
      />
      <Input
        label={m.study_backlog_link()}
        type="url"
        value={url}
        onValueChange={(value) => edit({ url: value })}
        maxLength={2048}
        disabled={save.isPending}
      />
      <Select
        label={m.study_backlog_status()}
        value={status}
        disabled={save.isPending}
        options={statuses}
        onValueChange={(value) => {
          if (isStatus(value)) edit({ status: value });
        }}
      />
      {save.isError && (
        <p role="alert">
          {m.study_save_failed()}. {m.study_retry()}.
        </p>
      )}
      <div className="flex flex-wrap gap-sm">
        <SubmitButton label={m.study_save()} disabled={!title.trim() || save.isPending} action={submit} />
        <RegistryButton
          secondary
          label={m.study_error_cancel()}
          disabled={save.isPending}
          action={async () => {
            draft.clear();
            onDone();
          }}
        />
      </div>
    </form>
  );
}

const reveal = (row: HTMLLIElement | null) => row?.scrollIntoView({ block: 'center' });

function BacklogRow({ entry, added }: { entry: StudyBacklogEntry; added: boolean }) {
  const trpc = useStudyTRPC();
  const queries = useQueryClient();
  const change = useMutation(trpc.setBacklogStatus.mutationOptions({ meta: { inlineError: true } }));
  const remove = useMutation(trpc.deleteBacklog.mutationOptions({ meta: { inlineError: true } }));
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const refresh = () => queries.invalidateQueries({ queryKey: trpc.backlog.queryKey() });
  return (
    <li
      ref={added ? reveal : undefined}
      aria-label={entry.title}
      className="flex flex-col gap-md border-b border-border py-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-md">
        <div className="min-w-0 flex-1 break-words max-md:basis-full">
          <h3 className="text-body font-medium">{entry.title}</h3>
          {entry.note && <p className="whitespace-pre-wrap text-muted-foreground">{entry.note}</p>}
          {entry.url && (
            <a
              className="underline underline-offset-4 max-md:inline-flex max-md:min-h-touch max-md:items-center"
              href={entry.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              {m.study_backlog_link()}
            </a>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-sm">
          <PillSelect
            label={m.study_backlog_status()}
            size="md"
            value={entry.status}
            options={statuses}
            disabled={change.isPending || editing}
            onValueChange={(status) => {
              if (isStatus(status)) change.mutate({ id: entry.id, status }, { onSuccess: () => void refresh() });
            }}
          />
          <ActionButton variant="outline" className="min-h-touch" disabled={editing} onClick={() => setEditing(true)}>
            {m.study_backlog_edit()}
          </ActionButton>
          <ActionButton variant="outline" className="min-h-touch" onClick={() => setConfirming(true)}>
            {m.study_backlog_delete()}
          </ActionButton>
        </div>
      </div>
      {change.isError && (
        <p role="alert">
          {m.study_save_failed()}. {m.study_retry()}.
        </p>
      )}
      <PhoneDrawer open={editing} onClose={() => setEditing(false)} title={m.study_backlog_edit()}>
        <BacklogForm entry={entry} onDone={() => setEditing(false)} />
      </PhoneDrawer>
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          setConfirming(open);
          if (!open) remove.reset();
        }}
        title={m.study_backlog_delete_title()}
        description={m.study_backlog_delete_note()}
        closeLabel={m.study_backlog_close()}
        size="sm"
      >
        <p className="break-words">{entry.title}</p>
        {remove.isError && (
          <p role="alert">
            {m.study_error()}. {m.study_retry()}.
          </p>
        )}
        <div className="mt-md flex flex-wrap gap-sm">
          <RegistryButton
            secondary
            label={m.study_error_cancel()}
            disabled={remove.isPending}
            action={async () => {
              setConfirming(false);
              remove.reset();
            }}
          />
          <RegistryButton
            label={m.study_backlog_delete()}
            disabled={remove.isPending}
            action={async () => {
              await remove.mutateAsync({ id: entry.id, confirmed: true });
              setConfirming(false);
              await refresh();
            }}
          />
        </div>
      </Dialog>
    </li>
  );
}

export function StudyBacklog() {
  const trpc = useStudyTRPC();
  const backlog = useQuery(trpc.backlog.queryOptions(undefined, { meta: { inlineError: true } }));
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string>();
  const items = backlog.data ?? [];
  return (
    <Panel title={m.study_backlog()}>
      <ActionButton className="min-h-touch self-start" disabled={adding} onClick={() => setAdding(true)}>
        {m.study_backlog_add()}
      </ActionButton>
      <PhoneDrawer open={adding} onClose={() => setAdding(false)} title={m.study_backlog_add()}>
        <BacklogForm
          onDone={(saved) => {
            setAdding(false);
            setAdded(saved);
          }}
        />
      </PhoneDrawer>
      {backlog.isError && (
        <div role="alert">
          <p>{m.study_error()}</p>
          <RegistryButton secondary label={m.study_retry()} action={() => backlog.refetch()} />
        </div>
      )}
      {backlog.isPending ? (
        <LoadingSkeleton label={m.tile_loading()} rows={3} />
      ) : !backlog.isError && items.length === 0 ? (
        <EmptyState scene="inbox" title={m.study_backlog_empty()} />
      ) : (
        [false, true].map((completed) => {
          const rows = items.filter((item) => (item.status === 'completed') === completed);
          return (
            rows.length > 0 && (
              <section key={String(completed)} aria-label={completed ? m.study_backlog_done() : m.study_backlog_open()}>
                <h2 className="text-body text-muted-foreground">
                  {completed ? m.study_backlog_done() : m.study_backlog_open()}
                </h2>
                <ul>
                  {rows.map((entry) => (
                    <BacklogRow key={entry.id} entry={entry} added={entry.id === added} />
                  ))}
                </ul>
              </section>
            )
          );
        })
      )}
    </Panel>
  );
}
