import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { HoldButton } from '../../apps/web/src/components/hold-button.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { HoldToConfirm } from '../../apps/web/src/components/ui/hold-to-confirm.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { copy } from './copy.ts';
import type { DryRunRow } from './ingest.ts';
import { lavoroDetailKey } from './optimistic-list.ts';
import type { PostingRow, LavoroState } from './server.ts';
import { lavoroClient } from './use-lavoro-state.ts';
import { ScoreBadge } from './ui-common.tsx';

export function ProvaDialog({
  open,
  onOpenChange,
  state,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: LavoroState | null;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      closeLabel={copy.detail.close}
      title={copy.collection.prova_title}
      description={copy.collection.prova_subtitle}
    >
      <div className="flex flex-col divide-y">
        {state?.status === 'ready' && state.dryRun && state.dryRun.length > 0 ? (
          state.dryRun.map((card: DryRunRow, idx: number) => (
            <div key={idx} className="flex items-center justify-between py-sm">
              <div className="flex min-w-0 flex-col">
                <span className="text-label">{card.title}</span>
                <span className="text-caption text-muted-foreground">
                  {card.company} • {card.location} • {card.site}
                </span>
              </div>
              <ScoreBadge score={card.total} />
            </div>
          ))
        ) : (
          <EmptyState title={copy.collection.prova_empty} />
        )}
      </div>
    </Dialog>
  );
}

export function GroupConfirmDialog({
  groupAction,
  onClose,
  onConfirm,
}: {
  groupAction: { action: 'archive' | 'restore'; keys: string[] } | null;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  return (
    <Dialog
      open={groupAction !== null}
      onOpenChange={(open) => !open && onClose()}
      size="sm"
      title={
        groupAction?.action === 'archive'
          ? copy.actions.confirm_group_archive(groupAction.keys.length)
          : copy.actions.confirm_group_restore(groupAction?.keys.length ?? 0)
      }
      footer={
        <div className="flex items-center justify-end gap-sm">
          <ActionButton variant="outline" data-initial-focus onClick={onClose}>
            {copy.actions.cancel}
          </ActionButton>
          <ActionButton size="md" variant="primary" label="Conferma" action={onConfirm} />
        </div>
      }
    >
      <p className="text-label text-muted-foreground">
        {groupAction?.action === 'archive'
          ? `Verranno archiviati ${groupAction.keys.length} annunci.`
          : `Verranno ripristinati ${groupAction?.keys.length} annunci.`}
      </p>
    </Dialog>
  );
}

export function PurgeConfirmDialog({
  purgeKeys,
  onClose,
  onConfirm,
  previewJobs,
}: {
  purgeKeys: string[];
  onClose: () => void;
  onConfirm: (keys: string[]) => Promise<void>;
  previewJobs: PostingRow[];
}) {
  return (
    <Dialog
      open={purgeKeys.length > 0}
      onOpenChange={(open) => !open && onClose()}
      size="md"
      title={copy.actions.confirm_purge_title}
      description={copy.actions.confirm_purge_description(purgeKeys.length)}
      footer={
        <div className="flex items-center justify-end gap-sm">
          <ActionButton variant="outline" data-initial-focus onClick={onClose}>
            {copy.actions.cancel}
          </ActionButton>
          <HoldToConfirm
            onConfirm={() => onConfirm(purgeKeys)}
            variant="primary"
            labels={{
              idle: copy.actions.delete_permanently,
              holding: copy.actions.holding_to_delete,
              pending: 'Eliminazione...',
              success: 'Eliminato',
              error: 'Riprova',
            }}
            className="text-danger-foreground bg-danger hover:bg-danger/90"
          />
        </div>
      }
    >
      <div className="my-sm flex flex-col divide-y rounded-lg border border-border bg-surface/50 p-xs">
        {previewJobs.map((j) => (
          <div key={j.key} className="px-sm py-xs">
            <span className="block text-label font-semibold">{j.title}</span>
            <span className="block text-caption text-muted-foreground">
              {j.company} • {j.location}
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}

type OptionalWorkMode = 'remote' | 'hybrid' | 'onsite' | '';

function isOptionalWorkMode(value: string): value is OptionalWorkMode {
  return value === '' || value === 'remote' || value === 'hybrid' || value === 'onsite';
}

function fallbackImportUrl(): string {
  return `urn:import:${Date.now()}`;
}

function getString(obj: unknown, key: 'code' | 'key' | 'existingKey' | 'message'): string | undefined {
  if (typeof obj !== 'object' || obj === null) return undefined;
  if (key === 'code' && 'code' in obj && typeof obj.code === 'string') return obj.code;
  if (key === 'key' && 'key' in obj && typeof obj.key === 'string') return obj.key;
  if (key === 'existingKey' && 'existingKey' in obj && typeof obj.existingKey === 'string') return obj.existingKey;
  if (key === 'message' && 'message' in obj && typeof obj.message === 'string') return obj.message;
  return undefined;
}

function parseImportError(err: unknown): string | null {
  if (typeof err !== 'object' || err === null) return null;
  const data = 'data' in err ? err.data : undefined;
  const shape = 'shape' in err ? err.shape : undefined;
  const shapeData = typeof shape === 'object' && shape !== null && 'data' in shape ? shape.data : undefined;
  const message = err instanceof Error ? err.message : getString(err, 'message');
  const code = getString(data, 'code') ?? getString(shapeData, 'code');
  const isConflict =
    code === 'CONFLICT' || (Boolean(message) && !message?.includes('Fetch failed') && !message?.includes('network'));
  return (
    getString(data, 'key') ??
    getString(data, 'existingKey') ??
    getString(shapeData, 'key') ??
    getString(shapeData, 'existingKey') ??
    (isConflict ? message : undefined) ??
    null
  );
}

const emptyImport = {
  url: '',
  title: '',
  company: '',
  location: '',
  site: 'sito',
  workMode: '' as OptionalWorkMode, // widens the literal for the draft type
  applyUrl: '',
  description: '',
  descriptionHtml: '',
  loaded: false,
};
const importDrafts = createDraftStore<typeof emptyImport>();
const patchImport = (patch: Partial<typeof emptyImport>) =>
  importDrafts.set('new', { ...(importDrafts.get('new') ?? emptyImport), ...patch });

export function ImportDialog({
  open,
  onOpenChange,
  onRead,
  onSave,
  onOpenDetail,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRead: (url: string) => Promise<{
    title: string;
    company: string;
    location: string;
    site: string;
    workMode: 'remote' | 'hybrid' | 'onsite' | null;
    applyUrl: string | null;
    description: string;
    descriptionHtml?: string;
  }>;
  onSave: (job: {
    url: string;
    title: string;
    company: string;
    location: string;
    site: string;
    workMode?: 'remote' | 'hybrid' | 'onsite' | null;
    applyUrl?: string | null;
    description?: string | null;
    descriptionHtml?: string | null;
  }) => Promise<{ key: string }>;
  onOpenDetail: (key: string) => void;
}) {
  const draft = useDraft(importDrafts, 'new', emptyImport);
  const { url, title, company, location, site, workMode, applyUrl, description, descriptionHtml } = draft.value;
  const [reading, setReading] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [readError, setReadError] = React.useState(false);
  const [saveError, setSaveError] = React.useState(false);
  const [duplicateKey, setDuplicateKey] = React.useState<string | null>(null);
  const resetMessages = () => {
    setReadError(false);
    setSaveError(false);
    setDuplicateKey(null);
  };

  const handleRead = async () => {
    const asked = url.trim();
    if (!asked || reading) return;
    setReading(true);
    resetMessages();
    try {
      const data = await onRead(asked);
      // Annulla or another address while reading: the answer is no longer wanted.
      if (importDrafts.get('new')?.url.trim() !== asked) return;
      patchImport({
        title: data.title ?? '',
        company: data.company ?? '',
        location: data.location ?? '',
        site: data.site || 'sito',
        workMode: data.workMode ?? '',
        applyUrl: data.applyUrl ?? '',
        description: data.description ?? '',
        descriptionHtml: data.descriptionHtml ?? '',
        loaded: true,
      });
    } catch {
      setReadError(true);
    } finally {
      setReading(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !company.trim() || saving) return;
    setSaving(true);
    resetMessages();
    try {
      const saved = await onSave({
        url: url.trim() || fallbackImportUrl(),
        title: title.trim(),
        company: company.trim(),
        location: location.trim(),
        site: site.trim() || 'sito',
        workMode: workMode ? workMode : null,
        applyUrl: applyUrl.trim() || null,
        description: description.trim() || null,
        descriptionHtml: descriptionHtml.trim() || null,
      });
      draft.clear();
      onOpenChange(false);
      onOpenDetail(saved.key);
    } catch (err: unknown) {
      const dupKey = parseImportError(err);
      if (dupKey) {
        setDuplicateKey(dupKey);
      } else {
        setSaveError(true);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) resetMessages();
        onOpenChange(next);
      }}
      size="lg"
      closeLabel={copy.detail.close}
      title={copy.import.title}
    >
      <form onSubmit={handleSave} className="flex flex-col gap-md">
        {/* URL Input and Read button */}
        <div className="flex flex-col gap-xs">
          <label htmlFor="import-url" className="text-caption font-medium text-foreground">
            {copy.import.url_label}
          </label>
          <div className="flex gap-sm">
            <input
              id="import-url"
              type="url"
              placeholder={copy.import.url_placeholder}
              value={url}
              onChange={(e) => patchImport({ url: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== 'Enter') return;
                e.preventDefault();
                void handleRead();
              }}
              aria-invalid={readError || undefined}
              aria-describedby={readError ? 'import-url-error' : undefined}
              className="h-touch flex-1 rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
            />
            <ActionButton variant="outline" disabled={!url.trim() || reading} onClick={() => void handleRead()}>
              {reading ? copy.import.reading : copy.import.read_button}
            </ActionButton>
          </div>
          {readError && (
            <span id="import-url-error" role="alert" className="text-caption text-danger">
              {copy.import.error_fetch}
            </span>
          )}
        </div>

        {/* Duplicate Conflict Warning */}
        {duplicateKey && (
          <div
            role="alert"
            className="border-warning/30 bg-warning/10 text-warning flex items-center justify-between gap-sm rounded-lg border p-sm text-label"
          >
            <span>{copy.import.duplicate_conflict}</span>
            <button
              type="button"
              onClick={() => {
                onOpenChange(false);
                resetMessages();
                onOpenDetail(duplicateKey);
              }}
              className="cursor-pointer font-semibold underline hover:text-foreground"
            >
              {copy.import.open_existing}
            </button>
          </div>
        )}

        {/* Editable fields */}
        {(draft.value.loaded || url || draft.dirty) && (
          <div className="flex flex-col gap-sm border-t border-border pt-md">
            <h3 className="text-label font-semibold text-foreground">{copy.import.fields_title}</h3>

            <div className="grid grid-cols-1 gap-sm md:grid-cols-2">
              <div className="flex flex-col gap-xs">
                <label htmlFor="import-title" className="text-caption font-medium text-foreground">
                  {copy.import.title_label}
                </label>
                <input
                  id="import-title"
                  type="text"
                  required
                  value={title}
                  onChange={(e) => patchImport({ title: e.target.value })}
                  className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-xs">
                <label htmlFor="import-company" className="text-caption font-medium text-foreground">
                  {copy.import.company_label}
                </label>
                <input
                  id="import-company"
                  type="text"
                  required
                  value={company}
                  onChange={(e) => patchImport({ company: e.target.value })}
                  className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-sm md:grid-cols-3">
              <div className="flex flex-col gap-xs">
                <label htmlFor="import-location" className="text-caption font-medium text-foreground">
                  {copy.import.location_label}
                </label>
                <input
                  id="import-location"
                  type="text"
                  value={location}
                  onChange={(e) => patchImport({ location: e.target.value })}
                  className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-xs">
                <label htmlFor="import-site" className="text-caption font-medium text-foreground">
                  {copy.import.site_label}
                </label>
                <input
                  id="import-site"
                  type="text"
                  value={site}
                  onChange={(e) => patchImport({ site: e.target.value })}
                  className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
                />
              </div>

              <div className="flex flex-col gap-xs">
                <label className="text-caption font-medium text-foreground">{copy.import.work_mode_label}</label>
                <PillSelect
                  size="md"
                  block
                  label={copy.import.work_mode_label}
                  options={[
                    { value: '', label: 'Non specificato' },
                    { value: 'remote', label: 'Da remoto' },
                    { value: 'hybrid', label: 'Ibrido' },
                    { value: 'onsite', label: 'In sede' },
                  ]}
                  value={workMode}
                  onValueChange={(v) => {
                    if (isOptionalWorkMode(v)) patchImport({ workMode: v });
                  }}
                />
              </div>
            </div>

            <div className="flex flex-col gap-xs">
              <label htmlFor="import-apply-url" className="text-caption font-medium text-foreground">
                {copy.import.apply_url_label}
              </label>
              <input
                id="import-apply-url"
                type="url"
                value={applyUrl}
                onChange={(e) => patchImport({ applyUrl: e.target.value })}
                className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </div>

            <div className="flex flex-col gap-xs">
              <label htmlFor="import-desc" className="text-caption font-medium text-foreground">
                {copy.import.description_label}
              </label>
              <textarea
                id="import-desc"
                rows={4}
                value={description}
                onChange={(e) => patchImport({ description: e.target.value })}
                className="rounded-lg border border-border bg-background p-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
              />
            </div>

            {saveError && (
              <p role="alert" className="text-caption text-danger">
                {copy.actions.toast_error}
              </p>
            )}
            <div className="flex justify-end gap-sm pt-sm">
              <ActionButton
                variant="outline"
                onClick={() => {
                  draft.clear();
                  resetMessages();
                  onOpenChange(false);
                }}
              >
                {copy.actions.cancel}
              </ActionButton>
              <button
                type="submit"
                disabled={!title.trim() || !company.trim() || saving}
                className="cursor-pointer rounded-full bg-primary px-lg py-2xs text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-default disabled:opacity-40"
              >
                {copy.import.save_button}
              </button>
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}

type EditPostingSave = (
  key: string,
  updated: {
    title: string;
    company: string;
    location: string;
    site: string;
    workMode: 'remote' | 'hybrid' | 'onsite' | null;
    score: number;
    total?: number;
    applyUrl: string | null;
    description: string | null;
    descriptionHtml?: string | null;
  },
) => Promise<void>;

export function EditPostingDialog({
  job,
  open,
  onOpenChange,
  onSave,
}: {
  job: PostingRow | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: EditPostingSave;
}) {
  if (!job) return null;
  return <EditPostingForm key={job.key} job={job} open={open} onOpenChange={onOpenChange} onSave={onSave} />;
}

type PostingEdits = {
  title?: string;
  company?: string;
  location?: string;
  workMode?: OptionalWorkMode;
  score?: number;
  applyUrl?: string;
  description?: string;
};
const editDrafts = createDraftStore<PostingEdits>();
const noEdits: PostingEdits = {};

function EditPostingForm({
  job,
  open,
  onOpenChange,
  onSave,
}: {
  job: PostingRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: EditPostingSave;
}) {
  const edits = useDraft(editDrafts, job.key, noEdits);
  const change = (patch: PostingEdits) => edits.set({ ...editDrafts.get(job.key), ...patch });
  const {
    title = job.title,
    company = job.company,
    location = job.location,
    workMode = job.workMode ?? '',
    score = job.total,
    applyUrl = job.applyUrl ?? '',
    description = job.description ?? '',
  } = edits.value;
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState(false);
  // The list rows carry no HTML body, and save writes it back, so wait for the detail rather than erase it.
  const detail = useQuery({
    queryKey: lavoroDetailKey(job.key),
    queryFn: () => lavoroClient.detail.query({ key: job.key }),
    // Saving writes the whole posting back: never from an old copy.
    staleTime: 0,
    retry: false,
  });

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !company.trim() || saving || !detail.data) return;
    setSaving(true);
    setSaveError(false);
    try {
      await onSave(job.key, {
        title: title.trim(),
        company: company.trim(),
        location: location.trim(),
        site: job.site,
        workMode: workMode ? workMode : null,
        score,
        total: score,
        applyUrl: applyUrl.trim() || null,
        description: description.trim() || null,
        descriptionHtml: detail.data.descriptionHtml,
      });
      edits.clear();
      onOpenChange(false);
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="lg" closeLabel={copy.detail.close} title={copy.edit.title}>
      <form onSubmit={handleSubmit} className="flex flex-col gap-md">
        <div className="grid grid-cols-1 gap-sm md:grid-cols-2">
          <div className="flex flex-col gap-xs">
            <label htmlFor="edit-title" className="text-caption font-medium text-foreground">
              {copy.import.title_label}
            </label>
            <input
              id="edit-title"
              type="text"
              required
              value={title}
              onChange={(e) => change({ title: e.target.value })}
              className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-xs">
            <label htmlFor="edit-company" className="text-caption font-medium text-foreground">
              {copy.import.company_label}
            </label>
            <input
              id="edit-company"
              type="text"
              required
              value={company}
              onChange={(e) => change({ company: e.target.value })}
              className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-sm md:grid-cols-3">
          <div className="flex flex-col gap-xs">
            <label htmlFor="edit-location" className="text-caption font-medium text-foreground">
              {copy.import.location_label}
            </label>
            <input
              id="edit-location"
              type="text"
              value={location}
              onChange={(e) => change({ location: e.target.value })}
              className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
            />
          </div>

          <div className="flex flex-col gap-xs">
            <label className="text-caption font-medium text-foreground">{copy.import.work_mode_label}</label>
            <PillSelect
              size="md"
              block
              label={copy.import.work_mode_label}
              options={[
                { value: '', label: 'Non specificato' },
                { value: 'remote', label: 'Da remoto' },
                { value: 'hybrid', label: 'Ibrido' },
                { value: 'onsite', label: 'In sede' },
              ]}
              value={workMode}
              onValueChange={(v) => {
                if (isOptionalWorkMode(v)) change({ workMode: v });
              }}
            />
          </div>

          <div className="flex flex-col gap-xs">
            <label htmlFor="edit-score" className="text-caption font-medium text-foreground">
              {copy.edit.score_label}
            </label>
            <input
              id="edit-score"
              type="number"
              step="any"
              value={score}
              onChange={(e) => change({ score: parseFloat(e.target.value) || 0 })}
              className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
            />
          </div>
        </div>

        <div className="flex flex-col gap-xs">
          <label htmlFor="edit-apply-url" className="text-caption font-medium text-foreground">
            {copy.import.apply_url_label}
          </label>
          <input
            id="edit-apply-url"
            type="url"
            value={applyUrl}
            onChange={(e) => change({ applyUrl: e.target.value })}
            className="h-touch rounded-lg border border-border bg-background px-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
          />
        </div>

        <div className="flex flex-col gap-xs">
          <label htmlFor="edit-desc" className="text-caption font-medium text-foreground">
            {copy.import.description_label}
          </label>
          <textarea
            id="edit-desc"
            rows={4}
            value={description}
            onChange={(e) => change({ description: e.target.value })}
            className="rounded-lg border border-border bg-background p-sm text-label text-foreground focus:ring-1 focus:ring-primary focus:outline-none"
          />
        </div>

        {saveError && (
          <p role="alert" className="text-caption text-danger">
            {copy.actions.toast_error}
          </p>
        )}
        <div className="flex justify-end gap-sm pt-sm">
          <ActionButton
            variant="outline"
            onClick={() => {
              edits.clear();
              onOpenChange(false);
            }}
          >
            {copy.actions.cancel}
          </ActionButton>
          <button
            type="submit"
            disabled={!title.trim() || !company.trim() || saving || !detail.data}
            className="cursor-pointer rounded-full bg-primary px-lg py-2xs text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-default disabled:opacity-40"
          >
            {copy.edit.save_button}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

/** Removing an application also deletes its notes, interviews and mail links, so it is held, never a single tap. */
export function UnapplyDialog({
  job,
  onClose,
  onConfirm,
}: {
  job: { key: string; title: string; company: string } | null;
  onClose: () => void;
  onConfirm: (key: string) => Promise<void>;
}) {
  return (
    <Dialog
      open={job !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      size="sm"
      title={copy.candidature.panel.confirm_unapply_title}
      description={copy.candidature.panel.confirm_unapply_desc}
      footer={
        <div className="flex items-center justify-end gap-sm">
          <button
            type="button"
            data-initial-focus
            onClick={onClose}
            className="min-h-touch cursor-pointer rounded-full border border-border px-lg text-label hover:bg-muted"
          >
            {copy.actions.cancel}
          </button>
          <HoldButton
            {...copy.hold.application}
            onConfirm={async () => {
              if (!job) return;
              onClose();
              await onConfirm(job.key);
            }}
          />
        </div>
      }
    >
      {job && (
        <p className="text-label text-muted-foreground">
          {`Verrà rimossa la candidatura per "${job.title}" presso ${job.company}.`}
        </p>
      )}
    </Dialog>
  );
}
