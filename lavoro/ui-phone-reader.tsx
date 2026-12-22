import * as React from 'react';
import {
  ArrowSquareOutIcon,
  CaretLeftIcon,
  CaretRightIcon,
  DotsThreeIcon,
  EyeSlashIcon,
  ProhibitIcon,
  TerminalWindowIcon,
} from '@phosphor-icons/react';
import { ActionButton } from '../../apps/web/src/components/ui/action-button.tsx';
import { Badge } from '../../apps/web/src/components/ui/badge.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { Sheet } from '../../apps/web/src/components/ui/sheet.tsx';
import { TogglePills } from '../../apps/web/src/components/ui/toggle-pills.tsx';
import { useInteractionReducedMotion } from '../../apps/web/src/components/ui/ui-interaction-motion.ts';
import { companyApplicationLine, copy } from './copy.ts';
import { formatRelativeDate, type FirstSeenPreset } from './filters.ts';
import { isProtectedCategory } from './protected-category.ts';
import type { DetailPosting, PostingRow, RuleRow } from './server.ts';
import { tabOf, type UserState } from './tabs.ts';
import {
  firstSeenOptions,
  formatJobTitle,
  formatWorkMode,
  isValidWorkMode,
  sortOptions,
  workModeLabel,
  type ValidWorkMode,
} from './ui-common.tsx';
import { OpinionBlock } from './ui-opinion.tsx';

const GUARD_MS = 500;
const SLIDE_MS = 220;
const TINT_MS = 600;

export type PhoneReceipt = {
  what: string;
  name: string;
  undo?: () => Promise<void>;
};

export function PhoneReaderSheet({
  open,
  job,
  index,
  total,
  now,
  rules,
  userState,
  llmAvailable,
  receipt,
  onClearReceipt,
  onClose,
  onPrev,
  onNext,
  onDecide,
  onExcludePosting,
  onExcludeCompany,
  onPrepareCandidatura,
  onRefetchDescription,
  onIncludeAgain,
  onPurge,
}: {
  open: boolean;
  job: DetailPosting | null;
  index: number;
  total: number;
  now: number;
  rules: RuleRow[];
  userState: UserState;
  llmAvailable: boolean;
  receipt: PhoneReceipt | null;
  onClearReceipt: () => void;
  onClose: () => void;
  onPrev: () => void;
  onNext: () => void;
  onDecide: (
    job: DetailPosting,
    flag: 'archived' | 'deleted' | 'applied',
    value: boolean,
    label: string,
    reverseLabel: string,
  ) => Promise<void>;
  onExcludePosting: (job: DetailPosting) => Promise<void>;
  onExcludeCompany: (job: DetailPosting) => Promise<void>;
  onPrepareCandidatura: (key: string) => Promise<void>;
  onRefetchDescription?: (key: string) => Promise<void>;
  onIncludeAgain: (key: string) => Promise<void>;
  onPurge: (keys: string[]) => void;
}) {
  const reduced = useInteractionReducedMotion();
  const [moreOpen, setMoreOpen] = React.useState(false);
  const [trackedKey, setTrackedKey] = React.useState<string | null>(null);
  const [keyEpoch, setKeyEpoch] = React.useState(0);
  const [guardEpoch, setGuardEpoch] = React.useState(0);
  const [guardDoneEpoch, setGuardDoneEpoch] = React.useState(-1);
  const [tintDoneEpoch, setTintDoneEpoch] = React.useState(-1);
  const guardUntilRef = React.useRef(0);
  const bodyRef = React.useRef<HTMLDivElement>(null);
  const prevKeyRef = React.useRef<string | null>(null);
  const jobKey = open && job ? job.key : null;

  if (jobKey !== trackedKey) {
    setTrackedKey(jobKey);
    if (jobKey !== null) {
      setKeyEpoch((e) => e + 1);
      setGuardEpoch((e) => e + 1);
    }
  }

  const guarded = jobKey !== null && guardDoneEpoch !== guardEpoch;
  const tinted = jobKey !== null && tintDoneEpoch !== keyEpoch;

  // Guard the action bar for 500 ms after any change of posting or action.
  React.useEffect(() => {
    if (!jobKey) {
      guardUntilRef.current = 0;
      return;
    }
    guardUntilRef.current = performance.now() + GUARD_MS;
    const guardTimer = window.setTimeout(() => setGuardDoneEpoch(guardEpoch), GUARD_MS);
    return () => window.clearTimeout(guardTimer);
  }, [jobKey, guardEpoch]);

  // Slide 24 px from the right unless reduced motion, and tint the title area for 600 ms.
  React.useEffect(() => {
    if (!jobKey) {
      prevKeyRef.current = null;
      return;
    }
    const switched = prevKeyRef.current !== null && prevKeyRef.current !== jobKey;
    prevKeyRef.current = jobKey;

    if (switched && !reduced && bodyRef.current) {
      bodyRef.current.animate(
        [
          { transform: 'translateX(24px)', opacity: 0.5 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: SLIDE_MS, easing: 'cubic-bezier(0.16, 1, 0.3, 1)' },
      );
    }

    const tintTimer = window.setTimeout(() => setTintDoneEpoch(keyEpoch), TINT_MS);
    return () => window.clearTimeout(tintTimer);
  }, [jobKey, keyEpoch, reduced]);

  const armGuardNow = () => {
    guardUntilRef.current = performance.now() + GUARD_MS;
    setGuardEpoch((e) => e + 1);
  };

  const canAct = () => performance.now() >= guardUntilRef.current;

  const currentSegment = job ? tabOf(job, userState, rules) : null;
  const activeRule = job !== null && job.blacklistRule !== null ? rules.find((r) => r.id === job.blacklistRule) : null;
  const hasHttpUrl = Boolean(job?.url && job.url.startsWith('http'));
  const isEmptyDescription = job !== null && !job.description?.trim();
  const canRefetch = isEmptyDescription && job.detailsMissing && hasHttpUrl && onRefetchDescription !== undefined;

  const isArchived = currentSegment === 'archive';
  const isTrash = currentSegment === 'trash';
  const isBlacklisted = currentSegment === 'blacklisted';
  const isApplied = Boolean(job?.application);

  const paragraphs = React.useMemo(() => {
    const raw = job?.description?.trim() ?? '';
    if (!raw) return [];
    return raw
      .split(/\n{2,}/)
      .map((p) => p.trim())
      .filter(Boolean);
  }, [job?.description]);

  const positionLabel =
    total > 0 && index >= 0 ? copy.detail.position(index + 1, total) : total > 0 ? copy.detail.position(1, total) : '';

  const buttonClass =
    'flex min-h-touch flex-1 cursor-pointer items-center justify-center rounded-full border border-border bg-transparent px-sm text-label font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-default disabled:opacity-45';

  return (
    <>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            setMoreOpen(false);
            onClose();
          }
        }}
        side="bottom"
        closeLabel={copy.detail.close}
        ariaLabel={job ? formatJobTitle(job.title) : copy.detail.title}
        className="flex flex-col"
        footer={
          job ? (
            <div className="-mx-lg -mt-md flex w-[calc(100%+2*var(--spacing-lg))] flex-col">
              {receipt && (
                <output className="flex shrink-0 items-center justify-between gap-sm border-t border-border bg-muted px-lg py-xs">
                  <div className="min-w-0 flex-1">
                    <p className="text-caption text-muted-foreground">{receipt.what}</p>
                    <p className="truncate text-label font-medium text-foreground">{receipt.name}</p>
                  </div>
                  {receipt.undo && (
                    <button
                      type="button"
                      onClick={() => {
                        const fn = receipt.undo;
                        onClearReceipt();
                        if (fn) {
                          armGuardNow();
                          void fn();
                        }
                      }}
                      className="min-h-touch shrink-0 cursor-pointer px-xs text-label font-medium text-foreground underline underline-offset-2"
                    >
                      {copy.actions.undo}
                    </button>
                  )}
                </output>
              )}

              <div
                data-phone-action-bar=""
                data-guarded={guarded ? 'true' : 'false'}
                inert={guarded ? true : undefined}
                className={`flex shrink-0 items-center gap-xs border-t border-border bg-surface px-lg py-sm transition-opacity ${
                  guarded ? 'pointer-events-none opacity-45' : 'opacity-100'
                }`}
              >
                {isTrash ? (
                  <>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        if (!canAct()) return;
                        armGuardNow();
                        onPurge([job.key]);
                      }}
                    >
                      {copy.actions.delete_permanently}
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        if (!canAct()) return;
                        armGuardNow();
                        void onDecide(
                          job,
                          'deleted',
                          false,
                          copy.actions.toast_restored(1),
                          copy.actions.toast_trashed(1),
                        );
                      }}
                    >
                      {copy.actions.restore}
                    </button>
                  </>
                ) : isBlacklisted ? (
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => {
                      if (!canAct()) return;
                      armGuardNow();
                      void onIncludeAgain(job.key);
                    }}
                  >
                    {copy.detail.include_again}
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        if (!canAct()) return;
                        armGuardNow();
                        void onDecide(
                          job,
                          'deleted',
                          true,
                          copy.actions.toast_trashed(1),
                          copy.actions.toast_restored(1),
                        );
                      }}
                    >
                      {copy.detail.trash}
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      onClick={() => {
                        if (!canAct()) return;
                        armGuardNow();
                        void onDecide(
                          job,
                          'archived',
                          !isArchived,
                          isArchived ? copy.actions.toast_restored(1) : copy.actions.toast_archived(1),
                          isArchived ? copy.actions.toast_archived(1) : copy.actions.toast_restored(1),
                        );
                      }}
                    >
                      {isArchived ? copy.actions.restore : copy.actions.archive}
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      // Already sent: removing it deletes notes and interviews, so that stays in the application.
                      disabled={isApplied}
                      onClick={() => {
                        if (!canAct()) return;
                        armGuardNow();
                        void onDecide(job, 'applied', true, copy.actions.toast_applied, copy.actions.toast_unapplied);
                      }}
                    >
                      {copy.actions.apply}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  aria-label={copy.phone.more_actions}
                  onClick={() => {
                    if (!canAct()) return;
                    setMoreOpen(true);
                  }}
                  className="flex size-touch shrink-0 cursor-pointer items-center justify-center rounded-full border border-border text-foreground hover:bg-muted"
                >
                  <DotsThreeIcon className="size-icon" weight="bold" aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : undefined
        }
      >
        {job && (
          <div data-phone-reader-scroll="" className="flex flex-col gap-md">
            {/* Pinned a little above the edge: on iOS text showed through a sliver over a bar pinned at zero. */}
            <div
              data-phone-reader-bar=""
              className="sticky -top-2xs z-10 flex items-center gap-2xs bg-surface pt-2xs pb-xs"
            >
              <span className="text-label text-muted-foreground tabular-nums">{positionLabel}</span>
              <span className="flex-1" />
              <button
                type="button"
                aria-label={copy.detail.prev}
                disabled={index <= 0}
                onClick={() => {
                  armGuardNow();
                  onPrev();
                }}
                className="flex size-touch cursor-pointer items-center justify-center rounded-full text-foreground hover:bg-muted disabled:cursor-default disabled:opacity-35"
              >
                <CaretLeftIcon className="size-icon" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={copy.detail.next}
                disabled={index < 0 || index >= total - 1}
                onClick={() => {
                  armGuardNow();
                  onNext();
                }}
                className="flex size-touch cursor-pointer items-center justify-center rounded-full text-foreground hover:bg-muted disabled:cursor-default disabled:opacity-35"
              >
                <CaretRightIcon className="size-icon" aria-hidden="true" />
              </button>
            </div>

            <div ref={bodyRef} data-phone-reader-body="" className="flex flex-col gap-md">
              <div
                data-phone-reader-head=""
                data-tinted={tinted ? 'true' : 'false'}
                className={`-mx-lg px-lg py-xs transition-colors duration-300 ${
                  tinted ? 'bg-accent/15' : 'bg-transparent'
                }`}
              >
                <h2 className="text-title font-semibold text-foreground">{formatJobTitle(job.title)}</h2>
                <p className="mt-3xs text-label text-muted-foreground">
                  {[job.company, job.location, formatRelativeDate(job.firstSeen, now)].filter(Boolean).join(' · ')}
                </p>
                <div className="mt-xs flex flex-wrap items-center gap-xs">
                  {job.salary && (
                    <Badge size="sm" tone="success" outline>
                      {job.salary}
                    </Badge>
                  )}
                  {job.workMode && isValidWorkMode(job.workMode) && (
                    <Badge size="sm" tone="neutral">
                      {formatWorkMode(job.workMode)}
                    </Badge>
                  )}
                  {job.categories.map((cat) => (
                    <Badge key={cat} size="sm" tone="neutral">
                      {cat}
                    </Badge>
                  ))}
                  {job.companyApplications.length > 0 && (
                    <Badge size="sm" tone="warning" outline>
                      {copy.already_applied.badge}
                    </Badge>
                  )}
                  <span className="text-caption text-muted-foreground tabular-nums">
                    {copy.interest.name(job.total)}
                  </span>
                </div>
              </div>

              {job.blacklistRule !== null ? (
                <div className="rounded-lg border border-danger/20 bg-danger/10 p-sm text-label text-danger">
                  {copy.detail.blacklisted_rule(job.blacklistRule, activeRule?.value ?? '')}
                </div>
              ) : isProtectedCategory(job.title, job.description) ? (
                <div className="rounded-lg border border-danger/20 bg-danger/10 p-sm text-label text-danger">
                  {copy.detail.protected_category}
                </div>
              ) : null}

              {job.companyApplications.length > 0 && (
                <div className="flex flex-col gap-3xs border-t border-border pt-sm text-caption text-muted-foreground">
                  <span className="font-medium text-foreground">{copy.already_applied.badge}</span>
                  {job.companyApplications.map((app, i) => (
                    <span key={i}>{companyApplicationLine(app)}</span>
                  ))}
                </div>
              )}

              <div className="border-t border-border pt-md">
                <OpinionBlock jobKey={job.key} llmAvailable={llmAvailable} />
              </div>

              <section className="flex flex-col gap-sm border-t border-border pt-md pb-md">
                <h3 className="text-label font-semibold text-foreground">{copy.detail.listing}</h3>
                {isEmptyDescription ? (
                  <div className="flex flex-col items-start gap-sm">
                    <p className="text-label text-muted-foreground italic">
                      {job.importedAt !== null || job.reasons.includes('importata')
                        ? copy.detail.imported_missing_details
                        : copy.detail.missing_details}
                    </p>
                    {canRefetch && (
                      <ActionButton
                        size="sm"
                        variant="outline"
                        label={copy.detail.refetch_description}
                        labels={{ success: copy.detail.refetch_done, error: copy.detail.refetch_failed }}
                        action={() => onRefetchDescription(job.key)}
                      />
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col gap-sm text-body text-foreground">
                    {paragraphs.map((text, idx) => (
                      <p key={idx} className="whitespace-pre-line">
                        {text}
                      </p>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </div>
        )}
      </Sheet>

      <PhoneMoreActionsSheet
        open={moreOpen && job !== null}
        onOpenChange={setMoreOpen}
        job={job}
        hasHttpUrl={hasHttpUrl}
        onPrepareCandidatura={async (key) => {
          setMoreOpen(false);
          await onPrepareCandidatura(key);
        }}
        onExcludePosting={async (target) => {
          setMoreOpen(false);
          armGuardNow();
          await onExcludePosting(target);
        }}
        onExcludeCompany={async (target) => {
          setMoreOpen(false);
          armGuardNow();
          await onExcludeCompany(target);
        }}
      />
    </>
  );
}

function PhoneMoreActionsSheet({
  open,
  onOpenChange,
  job,
  hasHttpUrl,
  onPrepareCandidatura,
  onExcludePosting,
  onExcludeCompany,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  job: DetailPosting | null;
  hasHttpUrl: boolean;
  onPrepareCandidatura: (key: string) => Promise<void>;
  onExcludePosting: (job: DetailPosting) => Promise<void>;
  onExcludeCompany: (job: DetailPosting) => Promise<void>;
}) {
  const rowClass =
    'flex min-h-touch w-full cursor-pointer items-center gap-md py-sm text-left text-body text-foreground hover:bg-muted/60';

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      closeLabel={copy.detail.close}
      title={job ? <span className="block truncate">{formatJobTitle(job.title)}</span> : copy.phone.more_actions}
    >
      {job && (
        <div className="flex flex-col divide-y divide-dashed divide-border">
          <button
            type="button"
            className={rowClass}
            onClick={() => {
              void onPrepareCandidatura(job.key);
            }}
          >
            <TerminalWindowIcon className="size-icon shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-body text-foreground">{copy.detail.prepare_candidatura}</p>
              <p className="text-label text-muted-foreground">{copy.phone.prepare_note}</p>
            </div>
          </button>

          {hasHttpUrl && (
            <a
              href={job.url}
              target="_blank"
              rel="noopener noreferrer"
              className={rowClass}
              onClick={() => onOpenChange(false)}
            >
              <ArrowSquareOutIcon className="size-icon shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1">{copy.detail.open_original}</span>
            </a>
          )}

          <button
            type="button"
            className={rowClass}
            onClick={() => {
              void onExcludePosting(job);
            }}
          >
            <EyeSlashIcon className="size-icon shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1">{copy.detail.exclude_posting}</span>
          </button>

          <button
            type="button"
            className={rowClass}
            onClick={() => {
              void onExcludeCompany(job);
            }}
          >
            <ProhibitIcon
              data-icon="prohibit"
              className="size-icon shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1">
              <p className="text-body text-foreground">{copy.detail.exclude_company}</p>
              <p className="text-label text-muted-foreground">{copy.phone.exclude_company_note(job.company)}</p>
            </div>
          </button>
        </div>
      )}
    </Sheet>
  );
}

const WORK_MODE_OPTIONS: ReadonlyArray<{ id: ValidWorkMode; label: string }> = [
  { id: 'remote', label: workModeLabel('remote') },
  { id: 'hybrid', label: workModeLabel('hybrid') },
  { id: 'onsite', label: workModeLabel('onsite') },
];

export function PhoneFiltersSheet({
  open,
  onOpenChange,
  sortOption,
  firstSeenPreset,
  workModesParam,
  matchingCount,
  segmentTotal,
  onSortChange,
  onUpdateFilters,
  onResetFilters,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sortOption: string;
  firstSeenPreset: FirstSeenPreset;
  workModesParam: ValidWorkMode[];
  matchingCount: number;
  segmentTotal: number;
  onSortChange: (value: string) => void;
  onUpdateFilters: (patch: Record<string, string | undefined>) => void;
  onResetFilters: () => void;
}) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      side="bottom"
      closeLabel={copy.detail.close}
      title={copy.phone.filters_title}
    >
      <div className="flex flex-col gap-lg pt-xs">
        <div className="flex flex-col gap-xs">
          <span className="text-label text-muted-foreground">{copy.topbar.sort}</span>
          <PillSelect
            size="md"
            block
            label={copy.topbar.sort}
            options={sortOptions}
            value={sortOption}
            onValueChange={onSortChange}
          />
        </div>

        <div className="flex flex-col gap-xs">
          <span className="text-label text-muted-foreground">{copy.filters.first_seen}</span>
          <PillSelect
            size="md"
            block
            label={copy.filters.first_seen}
            options={firstSeenOptions}
            value={firstSeenPreset}
            onValueChange={(v) => onUpdateFilters({ fs: v === 'always' ? undefined : v })}
          />
        </div>

        <div className="flex flex-col gap-xs">
          <span className="text-label text-muted-foreground">{copy.filters.work_mode}</span>
          <TogglePills
            label={copy.filters.work_mode}
            options={WORK_MODE_OPTIONS}
            value={workModesParam}
            onValueChange={(next) => {
              onUpdateFilters({ modes: next.length ? next.join(',') : undefined });
            }}
          />
        </div>

        <div className="flex items-center justify-between border-t border-border pt-md">
          <span className="text-label text-muted-foreground tabular-nums">
            {copy.phone.sheet_filtered_summary(matchingCount, segmentTotal)}
          </span>
          <button
            type="button"
            onClick={onResetFilters}
            className="min-h-touch cursor-pointer rounded-full px-md text-label font-medium text-foreground hover:bg-muted"
          >
            {copy.phone.reset_filters}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export type PhonePostingGroupProps = {
  heading: string;
  count: number;
  jobs: PostingRow[];
  now: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenDetail: (key: string) => void;
};

export function PhonePostingGroup({
  heading,
  count,
  jobs,
  now,
  collapsed = false,
  onToggleCollapse,
  onOpenDetail,
}: PhonePostingGroupProps) {
  return (
    <section className="flex flex-col gap-xs">
      <div className="flex items-baseline justify-between gap-sm px-2xs">
        <div className="flex items-baseline gap-xs">
          <h2 className="text-body font-semibold text-foreground">{heading}</h2>
          <span className="text-caption text-muted-foreground tabular-nums">{count}</span>
        </div>
      </div>
      {onToggleCollapse && collapsed ? (
        <div>
          <button
            type="button"
            onClick={onToggleCollapse}
            className="min-h-touch cursor-pointer rounded-full border border-border bg-surface px-md text-label font-medium text-foreground hover:bg-muted"
          >
            {copy.phone.show}
          </button>
        </div>
      ) : (
        <>
          <div className="rounded-xl border border-border bg-surface px-md py-2xs">
            <ul className="divide-y divide-dashed divide-border">
              {jobs.map((job) => (
                <li key={job.key}>
                  <button
                    type="button"
                    data-posting-key={job.key}
                    onClick={() => onOpenDetail(job.key)}
                    className="flex min-h-touch w-full cursor-pointer flex-col gap-2xs py-sm text-left"
                  >
                    <span className="flex w-full items-start gap-sm">
                      <span
                        data-posting-title=""
                        className="line-clamp-2 min-w-0 flex-1 text-body font-semibold text-foreground"
                      >
                        {formatJobTitle(job.title)}
                      </span>
                      <span className="shrink-0 text-caption leading-snug text-muted-foreground tabular-nums">
                        {formatRelativeDate(job.firstSeen, now)}
                      </span>
                    </span>
                    <span className="block w-full truncate text-label text-muted-foreground">
                      {[job.company, job.location].filter(Boolean).join(' · ')}
                    </span>
                    <span className="flex w-full flex-wrap items-center gap-xs pt-3xs">
                      {job.salary && (
                        <Badge size="sm" tone="success" outline>
                          {job.salary}
                        </Badge>
                      )}
                      {job.workMode && isValidWorkMode(job.workMode) && (
                        <Badge size="sm" tone="neutral">
                          {formatWorkMode(job.workMode)}
                        </Badge>
                      )}
                      {job.companyApplications.length > 0 && (
                        <Badge size="sm" tone="warning" outline>
                          {copy.already_applied.badge}
                        </Badge>
                      )}
                      {job.experience && (
                        <Badge size="sm" tone="warning" outline>
                          {job.experience}
                        </Badge>
                      )}
                      <span className="ml-auto text-caption text-muted-foreground tabular-nums">
                        {copy.interest.name(job.total)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          {onToggleCollapse && (
            <div>
              <button
                type="button"
                onClick={onToggleCollapse}
                className="min-h-touch cursor-pointer rounded-full border border-border bg-surface px-md text-label font-medium text-foreground hover:bg-muted"
              >
                {copy.phone.hide}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
