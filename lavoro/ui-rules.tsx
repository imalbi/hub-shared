import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { TabBarRow } from '../../apps/web/src/shell/header-slot.tsx';
import { SurfaceScroller } from '../../apps/web/src/shell/page-surface.tsx';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import * as React from 'react';
import {
  ArrowSquareOutIcon,
  Check as CheckIcon,
  Eye as EyeIcon,
  PencilSimple as PencilSimpleIcon,
  Plus as PlusIcon,
  Trash as TrashIcon,
  X as XIcon,
} from '@phosphor-icons/react';
import { HoldButton } from '../../apps/web/src/components/hold-button.tsx';
import { createDraftStore, useDraft } from '../../apps/web/src/lib/drafts.ts';
import { useDebouncedValue } from '../../apps/web/src/lib/use-debounced-value.ts';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { Dialog } from '../../apps/web/src/components/ui/dialog.tsx';
import { Switch } from '../../apps/web/src/components/ui/switch.tsx';
import { blacklistFields, blacklistMatchTypes, type BlacklistField } from './blacklist.ts';
import { ButtonGroup } from '../../apps/web/src/components/ui/button-group.tsx';
import { SearchInput } from '../../apps/web/src/components/ui/search-input.tsx';
import { Input } from '../../apps/web/src/components/ui/input.tsx';
import { Select } from '../../apps/web/src/components/ui/select.tsx';
import { copy } from './copy.ts';
import { lavoroRulesInfoKey } from './optimistic-list.ts';
import type { RuleRow } from './server.ts';
import { lavoroClient } from './use-lavoro-state.ts';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';

function isBlacklistField(value: string): value is BlacklistField {
  return blacklistFields.some((item) => item === value);
}

function isBlacklistMatchType(value: string): value is (typeof blacklistMatchTypes)[number] {
  return blacklistMatchTypes.some((item) => item === value);
}

export type RulesPageProps = {
  rules: RuleRow[];
  onCreateRule: (input: {
    field: BlacklistField;
    matchType: (typeof blacklistMatchTypes)[number];
    value: string;
    note: string;
    enabled: boolean;
  }) => Promise<void>;
  onUpdateRule: (input: {
    id: number;
    field: BlacklistField;
    matchType: (typeof blacklistMatchTypes)[number];
    value: string;
    note: string;
    enabled: boolean;
  }) => Promise<void>;
  onDeleteRule: (id: number) => Promise<void>;
  onToggleEnabled: (id: number, enabled: boolean) => Promise<void>;
  onViewRulePostings: (ruleId: number) => void;
  onOpenDetail: (key: string) => void;
  prefilledRule?: {
    field: BlacklistField;
    matchType: (typeof blacklistMatchTypes)[number];
    value: string;
    note?: string;
  } | null;
  onClearPrefilled?: () => void;
};

type RuleForm = {
  field: BlacklistField;
  matchType: (typeof blacklistMatchTypes)[number];
  value: string;
  note: string;
  enabled: boolean;
};
const blankRule: RuleForm = { field: 'company', matchType: 'contains', value: '', note: '', enabled: true };
/** Only what was changed, by rule id or 'new'; the rest of an edited rule follows the server. */
const ruleDrafts = createDraftStore<Partial<RuleForm>>();
/** The rule open in the form, so it is still open after a visit to another tab. */
const openRule = createDraftStore<number>();
const noEdits: Partial<RuleForm> = {};

export function RulesPage({
  rules,
  onCreateRule,
  onUpdateRule,
  onDeleteRule,
  onToggleEnabled,
  onViewRulePostings,
  onOpenDetail,
  prefilledRule,
  onClearPrefilled,
}: RulesPageProps) {
  // Form state
  const openId = useDraft(openRule, 'id', 0).value;
  const editedRule = rules.find((r) => r.id === openId);
  const editingRuleId = editedRule?.id ?? null;
  const draftKey = String(editedRule?.id ?? 'new');
  const form = useDraft(ruleDrafts, draftKey, noEdits);
  const saved: RuleForm = editedRule ? { ...editedRule, note: editedRule.note ?? '' } : blankRule;
  const { field, matchType, value, note, enabled } = { ...saved, ...form.value };
  const change = (patch: Partial<RuleForm>) => form.set({ ...ruleDrafts.get(draftKey), ...patch });
  const [saving, setSaving] = React.useState(false);
  const [saveError, setSaveError] = React.useState(false);

  // List filter state
  const [ruleSearch, setRuleSearch] = React.useState('');
  const [ruleFilter, setRuleFilter] = React.useState<'all' | 'active' | 'disabled'>('all');
  const [deleteTarget, setDeleteTarget] = React.useState<RuleRow | null>(null);
  const surface = React.useContext(SurfaceScroller);
  const scrollTop = () => surface?.current?.scrollTo(0, 0);

  // A rule prepared from a posting replaces what the new-rule form held.
  React.useEffect(() => {
    if (!prefilledRule) return;
    openRule.clear('id');
    ruleDrafts.set('new', { ...prefilledRule, note: prefilledRule.note ?? '', enabled: true });
    onClearPrefilled?.();
  }, [prefilledRule, onClearPrefilled]);

  // The server matches the draft rule against every posting; the browser never holds the descriptions.
  const draft = useDebouncedValue(value.trim(), 250);
  const preview = useQuery({
    queryKey: ['lavoro', 'rule-preview', field, matchType, draft],
    queryFn: () => lavoroClient.previewRule.query({ field, matchType, value: draft }),
    enabled: draft.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 30_000,
    retry: false,
  }).data;
  const matchedCount = draft ? (preview?.count ?? 0) : 0;
  const matchedRows = draft ? (preview?.rows ?? []) : [];

  // Per-rule match counts and the values the form suggests come from the server too.
  const info = useQuery({
    queryKey: lavoroRulesInfoKey,
    queryFn: () => lavoroClient.rulesInfo.query(),
    // Collections and mail checks change it on the server with no push.
    staleTime: 0,
    retry: false,
  }).data;
  const suggestions = React.useMemo(() => {
    if (field === 'company' || field === 'site' || field === 'location') return info?.suggestions[field] ?? [];
    if (field === 'work_mode') return ['remote', 'hybrid', 'onsite'];
    return [];
  }, [info, field]);

  // Annulla: the edit is dropped and the form goes back to a new rule.
  const resetForm = () => {
    form.clear();
    openRule.clear('id');
    setSaveError(false);
  };

  const handleStartEdit = (r: RuleRow) => {
    openRule.set('id', r.id);
    setSaveError(false);
    surface?.current?.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!value.trim() || saving) return;
    const sent = ruleDrafts.get(draftKey);
    const rule = { field, matchType, value: value.trim(), note: note.trim(), enabled };
    setSaving(true);
    setSaveError(false);
    try {
      if (editingRuleId !== null) await onUpdateRule({ id: editingRuleId, ...rule });
      else await onCreateRule(rule);
      // Text typed while saving is a new draft: it stays.
      if (ruleDrafts.get(draftKey) === sent) {
        ruleDrafts.clear(draftKey);
        if (editingRuleId !== null && openRule.get('id') === editingRuleId) openRule.clear('id');
      }
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  // Filtered rules list
  const filteredRules = React.useMemo(() => {
    return rules.filter((r) => {
      if (ruleFilter === 'active' && !r.enabled) return false;
      if (ruleFilter === 'disabled' && r.enabled) return false;
      if (ruleSearch.trim()) {
        const q = ruleSearch.toLowerCase();
        const matchesVal = r.value.toLowerCase().includes(q);
        const matchesNote = (r.note ?? '').toLowerCase().includes(q);
        return matchesVal || matchesNote;
      }
      return true;
    });
  }, [rules, ruleFilter, ruleSearch]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-xl">
      {/* 1. Rule Creation / Editing Form */}
      <div className="shrink-0 rounded-xl border border-border bg-surface p-lg">
        <div className="mb-md flex items-center justify-between">
          <h2 className="text-title font-semibold text-foreground">
            {editingRuleId !== null ? copy.rules.edit_rule : copy.rules.new_rule}
          </h2>
          {editingRuleId !== null && (
            <button
              type="button"
              onClick={resetForm}
              className="inline-flex cursor-pointer items-center gap-xs text-caption text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-icon-sm" />
              <span>{copy.rules.cancel}</span>
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-md">
          <div className="grid grid-cols-1 gap-md md:grid-cols-3">
            {/* Field selector */}
            <Select
              label={copy.rules.field}
              options={blacklistFields.map((f) => ({ value: f, label: copy.rules.fields[f] }))}
              value={field}
              onValueChange={(v) => {
                if (isBlacklistField(v)) change({ field: v });
              }}
            />

            {/* Match type selector */}
            <Select
              label={copy.rules.match}
              options={blacklistMatchTypes.map((m) => ({ value: m, label: copy.rules.match_types[m] }))}
              value={matchType}
              onValueChange={(v) => {
                if (isBlacklistMatchType(v)) change({ matchType: v });
              }}
            />

            {/* Value input with suggestions */}
            <ValueField value={value} onChange={(next) => change({ value: next })} suggestions={suggestions} />
          </div>

          <div className="grid grid-cols-1 gap-md md:grid-cols-2">
            {/* Note input */}
            <Input
              id="rule-note"
              label={copy.rules.note}
              placeholder={copy.rules.note_placeholder}
              value={note}
              onChange={(e) => change({ note: e.target.value })}
            />

            {/* Enabled switch & Submit button */}
            <div className="flex items-center justify-between gap-md pt-md md:justify-end">
              <div className="flex items-center gap-xs">
                <Switch
                  id="rule-enabled"
                  aria-label={copy.rules.enabled}
                  checked={enabled}
                  onCheckedChange={(next) => change({ enabled: next })}
                  size="sm"
                />
                <label htmlFor="rule-enabled" className="cursor-pointer text-caption text-foreground select-none">
                  {copy.rules.enabled}
                </label>
              </div>

              <button
                type="submit"
                disabled={!value.trim() || saving}
                aria-busy={saving}
                className="inline-flex h-touch cursor-pointer items-center justify-center gap-xs rounded-full bg-primary px-lg text-label font-medium text-primary-foreground hover:bg-primary/90 disabled:cursor-default disabled:opacity-40"
              >
                {editingRuleId !== null ? (
                  <CheckIcon className="size-icon-sm" />
                ) : (
                  <PlusIcon className="size-icon-sm" />
                )}
                <span>{copy.rules.save}</span>
              </button>
            </div>
          </div>

          {saveError && (
            <p role="alert" className="text-caption text-danger">
              {copy.actions.toast_error}
            </p>
          )}

          {/* Live match preview (spec requirement) */}
          {value.trim().length > 0 && (
            <div className="mt-sm flex flex-col gap-xs rounded-lg border border-border bg-background/50 p-sm">
              <div className="flex items-center justify-between text-caption font-medium">
                <span className="text-foreground">{copy.rules.live_matches}</span>
                <span className="text-muted-foreground">{copy.rules.matches_count(matchedCount)}</span>
              </div>
              {matchedRows.length > 0 ? (
                <div className="flex flex-wrap gap-xs pt-xs">
                  {matchedRows.map((j) => (
                    <button
                      key={j.key}
                      type="button"
                      onClick={() => onOpenDetail(j.key)}
                      className="group inline-flex cursor-pointer items-center gap-xs rounded-xl border border-border bg-surface px-sm py-2xs text-caption text-foreground transition-colors hover:border-primary hover:text-primary"
                    >
                      <span className="font-medium wrap-anywhere">{j.title}</span>
                      <span className="text-muted-foreground">({j.company})</span>
                      <ArrowSquareOutIcon className="size-icon-xs text-muted-foreground group-hover:text-primary" />
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState scene="search" title={copy.rules.no_matches} />
              )}
            </div>
          )}
        </form>
      </div>

      {/* 2. Rules List & Filters */}
      <div className="flex min-h-0 flex-1 flex-col gap-md">
        <TabBarRow>
          <div className="flex flex-wrap items-center justify-between gap-md">
            {/* Search rules */}
            <div className="w-popover-sm">
              <SearchInput
                aria-label={copy.rules.search_placeholder}
                placeholder={copy.rules.search_placeholder}
                clearLabel={copy.search.clear}
                shortcut="/"
                value={ruleSearch}
                onValueChange={(next) => {
                  scrollTop();
                  setRuleSearch(next);
                }}
              />
            </div>

            {/* Attive / Disattivate / Tutte segments */}
            <ButtonGroup
              variant="outline"
              items={(
                [
                  ['all', copy.rules.filter_all],
                  ['active', copy.rules.filter_active],
                  ['disabled', copy.rules.filter_disabled],
                ] as const
              ).map(([id, label]) => ({
                id,
                label,
                active: ruleFilter === id,
                onClick: () => {
                  scrollTop();
                  setRuleFilter(id);
                },
              }))}
            />
          </div>
        </TabBarRow>
        {/* Rules Table / Cards */}
        <div key={ruleFilter} className="pb-xl">
          {filteredRules.length > 0 ? (
            <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-surface">
              {filteredRules.map((rule) => {
                // Calculate matching count for this rule
                const ruleMatchesCount = info?.matches[rule.id] ?? 0;

                return (
                  <div
                    key={rule.id}
                    className="flex flex-wrap items-center justify-between gap-md p-md transition-colors hover:bg-muted/30"
                  >
                    <div className="flex min-w-0 flex-1 items-start gap-md">
                      <Switch
                        aria-label={`${rule.enabled ? 'Disattiva' : 'Attiva'} regola ${rule.value}`}
                        checked={rule.enabled}
                        onCheckedChange={(c) => void onToggleEnabled(rule.id, c)}
                        size="sm"
                        className="mt-3xs"
                      />

                      <div className="flex min-w-0 flex-1 flex-col">
                        <div className="flex flex-wrap items-center gap-xs">
                          <Badge size="sm" tone="primary" outline>
                            {copy.rules.fields[rule.field]}
                          </Badge>
                          <Badge size="sm" tone="neutral">
                            {copy.rules.match_types[rule.matchType]}
                          </Badge>
                          <span className="min-w-0 flex-1 text-body wrap-anywhere text-foreground">{rule.value}</span>
                        </div>
                        <span className="mt-3xs text-caption wrap-anywhere text-muted-foreground">
                          {rule.note ? `${rule.note} · ` : ''}
                          {copy.rules.matches_count(ruleMatchesCount)}
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-xs">
                      {/* Vedi button (opens Blacklisted filtered on this rule) */}
                      <button
                        type="button"
                        aria-label={`${copy.rules.see} annunci regola ${rule.value}`}
                        onClick={() => onViewRulePostings(rule.id)}
                        className="inline-flex cursor-pointer items-center gap-xs rounded-full border border-border px-sm py-2xs text-caption text-foreground hover:border-primary hover:bg-muted"
                      >
                        <EyeIcon className="size-icon-xs text-muted-foreground" />
                        <span>{copy.rules.see}</span>
                      </button>

                      {/* Modifica button */}
                      <button
                        type="button"
                        aria-label={`${copy.rules.edit} regola ${rule.value}`}
                        onClick={() => handleStartEdit(rule)}
                        className="inline-flex cursor-pointer items-center gap-xs rounded-full border border-border px-sm py-2xs text-caption text-foreground hover:border-primary hover:bg-muted"
                      >
                        <PencilSimpleIcon className="size-icon-xs text-muted-foreground" />
                        <span>{copy.rules.edit}</span>
                      </button>

                      {/* Elimina button */}
                      <button
                        type="button"
                        aria-label={`${copy.rules.delete} regola ${rule.value}`}
                        onClick={() => setDeleteTarget(rule)}
                        className="inline-flex cursor-pointer items-center gap-xs rounded-full border border-border px-sm py-2xs text-caption text-foreground hover:border-danger hover:bg-muted"
                      >
                        <TrashIcon className="size-icon-xs text-muted-foreground" />
                        <span>{copy.rules.delete}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              scene={rules.length === 0 ? 'inbox' : 'search'}
              title={rules.length === 0 ? copy.rules.empty_rules : copy.rules.empty_filtered}
              description={rules.length === 0 ? copy.rules.empty_rules_desc : copy.rules.search_placeholder}
            />
          )}
        </div>
      </div>

      {/* Delete Rule Confirmation Dialog */}
      {deleteTarget && (
        <Dialog
          open={true}
          onOpenChange={(open) => {
            if (!open) setDeleteTarget(null);
          }}
          size="sm"
          closeLabel={copy.rules.cancel}
          title={copy.rules.confirm_delete_title}
          description={copy.rules.confirm_delete_desc(deleteTarget.value)}
          footer={
            <div className="flex w-full justify-end gap-sm">
              <ActionButton variant="outline" onClick={() => setDeleteTarget(null)}>
                {copy.rules.cancel}
              </ActionButton>
              <HoldButton
                {...copy.hold.rule}
                onConfirm={async () => {
                  const target = deleteTarget;
                  setDeleteTarget(null);
                  await onDeleteRule(target.id);
                }}
              />
            </div>
          }
        >
          <div />
        </Dialog>
      )}
    </div>
  );
}

// The native datalist opens as a separate window on Wayland, full height at the screen edge: this list stays under the field.
const MAX_SUGGESTIONS = 8;

function ValueField({
  value,
  onChange,
  suggestions,
}: {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
}) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const query = value.trim().toLowerCase();
  const shown = query
    ? suggestions.filter((s) => s.toLowerCase().includes(query) && s.toLowerCase() !== query).slice(0, MAX_SUGGESTIONS)
    : [];
  const expanded = open && shown.length > 0;

  function pick(choice: string) {
    onChange(choice);
    setOpen(false);
    setActive(-1);
  }

  return (
    <div className="relative">
      <Input
        id="rule-value"
        label={copy.rules.value}
        // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- Input renders a native input; this is the editable combobox pattern.
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={expanded}
        aria-controls="rule-value-suggestions"
        aria-activedescendant={expanded && active >= 0 ? `rule-value-option-${active}` : undefined}
        autoComplete="off"
        required
        placeholder={copy.rules.value_placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (!expanded) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const step = e.key === 'ArrowDown' ? 1 : -1;
            setActive((i) => (i + step + shown.length) % shown.length);
          } else if (e.key === 'Enter' && active >= 0) {
            e.preventDefault();
            // A refresh can shorten the list under the highlighted row.
            const choice = shown[active];
            if (choice === undefined) setActive(-1);
            else pick(choice);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            setOpen(false);
          }
        }}
      />
      {expanded && (
        <div
          id="rule-value-suggestions"
          // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- a native datalist opens as a separate window on Wayland
          role="listbox"
          aria-label={copy.rules.suggestions}
          className="absolute inset-x-0 top-full z-50 mt-2xs rounded-md border border-border bg-background p-2xs"
        >
          {shown.map((s, i) => (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- keys are handled on the combobox input, which keeps focus // guard-private: allow Generic lint rule name
            <div
              key={s}
              id={`rule-value-option-${i}`}
              // oxlint-disable-next-line jsx-a11y/prefer-tag-over-role -- options of the listbox above
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(s)}
              onPointerEnter={() => setActive(i)}
              className={`flex min-h-touch cursor-pointer items-center rounded-sm px-sm text-label ${
                i === active ? 'bg-muted text-foreground' : 'text-muted-foreground'
              }`}
            >
              {s}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
