import * as React from 'react';
import { FunnelSimpleIcon, MagnifyingGlassIcon } from '@phosphor-icons/react';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { LiquidTabs } from '../../apps/web/src/components/ui/liquid-tabs.tsx';
import { ListEnd } from '../../apps/web/src/components/ui/list-end.tsx';
import { Bone } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { PillSelect } from '../../apps/web/src/components/ui/pill-select.tsx';
import { SearchInput } from '../../apps/web/src/components/ui/search-input.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import { activeTab, tabParam, useNavigate, useSearch } from '../../apps/web/src/lib/zone-search.ts';
import { m } from '../../apps/web/src/paraglide/messages.js';
import { PageSurface } from '../../apps/web/src/shell/page-surface.tsx';
import { copy } from './copy.ts';
import type { FirstSeenPreset } from './filters.ts';
import type { MailCheckState } from './mail-check.ts';
import type { CountsData } from './optimistic-list.ts';
import type { DetailPosting, PostingRow, RuleRow } from './server.ts';
import type { PostingGroup, PostingGroupId } from './sort.ts';
import type { UserState } from './tabs.ts';
import {
  emptyDescBySegment,
  emptyTitleBySegment,
  formatJobTitle,
  type AnnunciSegment,
  type ValidWorkMode,
} from './ui-common.tsx';
import {
  PhoneAppsFiltersSheet,
  PhoneCandidatureControls,
  PhoneCandidatureList,
  usePhoneCandidatureState,
} from './ui-phone-candidature.tsx';
import { PhoneFiltersSheet, PhonePostingGroup, PhoneReaderSheet, type PhoneReceipt } from './ui-phone-reader.tsx';

const PHONE_TAB_IDS = ['annunci', 'candidature'];

function isAnnunciSegment(value: string): value is AnnunciSegment {
  return value === 'review' || value === 'archive' || value === 'blacklisted' || value === 'trash';
}

function groupHeading(id: PostingGroupId): string {
  switch (id) {
    case 'alta':
      return copy.stats.opinions.alta;
    case 'media':
      return copy.stats.opinions.media;
    case 'bassa':
      return copy.stats.opinions.bassa;
    case 'senza':
      return copy.groups.senza;
    case 'fuori':
      return copy.groups.fuori;
  }
}

function PhonePostingsSkeleton() {
  const groups = [
    ['w-3/4', 'w-4/5'],
    ['w-2/3', 'w-3/4', 'w-1/2'],
  ];
  return (
    <output aria-label={copy.phone.loading_postings} className="flex flex-col gap-sm">
      {groups.map((widths, gi) => (
        <div key={gi} className="flex flex-col gap-xs">
          <div className="px-2xs py-3xs">
            <Bone className="block h-md w-1/3 rounded-sm" />
          </div>
          <div className="rounded-xl border border-border bg-surface px-md py-2xs">
            <ul className="divide-y divide-dashed divide-border">
              {widths.map((w, ri) => (
                <li key={ri} className="flex flex-col gap-xs py-sm">
                  <span className="flex items-center justify-between gap-sm">
                    <Bone className={`block h-md ${w} rounded-sm`} />
                    <Bone className="block h-sm w-xl shrink-0 rounded-sm" />
                  </span>
                  <Bone className="block h-sm w-1/2 rounded-sm" />
                  <span className="flex items-center gap-xs pt-3xs">
                    <Bone className="block h-md w-3xl rounded-full" />
                    <Bone className="block h-md w-2xl rounded-full" />
                    <Bone className="ml-auto block h-sm w-3xl rounded-sm" />
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      ))}
    </output>
  );
}

export type PhoneLavoroPageProps = {
  currentSegment: AnnunciSegment;
  segmentCounts: CountsData['segments'];
  countsLoaded: boolean;
  loaded: boolean;
  listError: boolean;
  matchingCount: number;
  pagedJobs: PostingRow[];
  navJobs: PostingRow[];
  groups: PostingGroup<PostingRow>[] | null;
  groupTotals: Partial<Record<PostingGroupId, number>> | null;
  openGroups: ReadonlySet<PostingGroupId>;
  onToggleGroup: (id: PostingGroupId) => void;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreFailed: boolean;
  onLoadMore: () => void;
  searchQuery: string;
  sortOption: string;
  firstSeenPreset: FirstSeenPreset;
  workModesParam: ValidWorkMode[];
  activeFiltersCount: number;
  hasActiveFilters: boolean;
  onUpdateSearch: (patch: Record<string, string | undefined>, replace?: boolean) => void;
  onResetFilters: () => void;
  onRetry: () => void;
  now: number;
  rules: RuleRow[];
  userState: UserState;
  llmAvailable: boolean;
  activeDetailKey: string | null;
  shownJob: DetailPosting | null;
  shownJobIndex: number;
  onOpenDetail: (key: string) => void;
  onCloseDetail: () => void;
  onSetFlagSilent: (keys: string[], flag: 'archived' | 'deleted' | 'applied', value: boolean) => Promise<boolean>;
  onExcludePostingRaw: (key: string, title: string) => Promise<number | null>;
  onExcludeCompanyRaw: (company: string) => Promise<number | null>;
  onDeleteRuleRaw: (id: number) => Promise<void>;
  onIncludeAgain: (key: string) => Promise<void>;
  onPurge: (keys: string[]) => void;
  onPrepareCandidatura: (key: string) => Promise<void>;
  onRefetchDescription?: (key: string) => Promise<void>;
  onOpenCvFolder: (key: string) => Promise<void>;
  mailCheck: MailCheckState | null;
  onCandidatureChanged: () => void;
};

export function PhoneLavoroPage(props: PhoneLavoroPageProps) {
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false });
  const tabParamValue = typeof rawSearch.tab === 'string' ? rawSearch.tab : undefined;
  const currentTab = activeTab(PHONE_TAB_IDS, tabParamValue);

  const [searchOpen, setSearchOpen] = React.useState(false);
  const [filtersOpen, setFiltersOpen] = React.useState(false);
  const [appsSearchOpen, setAppsSearchOpen] = React.useState(false);
  const [appsSearchQuery, setAppsSearchQuery] = React.useState('');
  const [appsFiltersOpen, setAppsFiltersOpen] = React.useState(false);
  const [appsSortOption, setAppsSortOption] = React.useState('applied_date');
  const [receipt, setReceipt] = React.useState<PhoneReceipt | null>(null);

  const candState = usePhoneCandidatureState(props.now);

  const segmentTotal = props.segmentCounts[props.currentSegment];
  const segmentLabelCount = (n: number) => (props.countsLoaded ? ` (${n})` : '');
  const segmentOptions = [
    { value: 'review', label: `${copy.segments.review}${segmentLabelCount(props.segmentCounts.review)}` },
    { value: 'archive', label: `${copy.segments.archive}${segmentLabelCount(props.segmentCounts.archive)}` },
    {
      value: 'blacklisted',
      label: `${copy.segments.blacklisted}${segmentLabelCount(props.segmentCounts.blacklisted)}`,
    },
    { value: 'trash', label: `${copy.segments.trash}${segmentLabelCount(props.segmentCounts.trash)}` },
  ];

  /** Moves to the next posting; false when this was the last one and the reader closes. */
  const advancePast = (key: string) => {
    const idx = props.navJobs.findIndex((j) => j.key === key);
    // Opened from an application: the posting is not in this list, so there is no next one.
    const next = idx < 0 ? undefined : (props.navJobs[idx + 1] ?? props.navJobs[idx - 1]);
    props.onUpdateSearch({ job: next?.key }, true);
    return next !== undefined;
  };

  /** The receipt lives in the reader; when the reader closes on the last posting, Annulla moves to a toast. */
  const showReceipt = (next: PhoneReceipt, readerOpen: boolean) => {
    if (readerOpen) {
      setReceipt(next);
      return;
    }
    const { undo } = next;
    toast(`${next.what}: ${next.name}`, {
      id: 'lavoro',
      duration: 6000,
      action: undo ? { label: copy.actions.undo, onClick: () => void undo() } : undefined,
    });
  };

  const handleDecide = async (
    job: DetailPosting,
    flag: 'archived' | 'deleted' | 'applied',
    value: boolean,
    label: string,
    reverseLabel: string,
  ) => {
    const readerOpen = advancePast(job.key);
    const name = formatJobTitle(job.title);
    const made: PhoneReceipt = {
      what: label,
      name,
      undo: async () => {
        if (!(await props.onSetFlagSilent([job.key], flag, !value))) return;
        props.onUpdateSearch({ job: job.key }, true);
        setReceipt({ what: reverseLabel, name });
      },
    };
    showReceipt(made, readerOpen);
    // A failed save rolls the list back and says so in a toast: the receipt must not claim it was done.
    if (!(await props.onSetFlagSilent([job.key], flag, value)))
      setReceipt((current) => (current === made ? null : current));
  };

  const exclude = async (job: DetailPosting, what: string, name: string, createRule: () => Promise<number | null>) => {
    const readerOpen = advancePast(job.key);
    const ruleId = await createRule();
    if (ruleId === null) return;
    showReceipt(
      {
        what,
        name,
        undo: async () => {
          await props.onDeleteRuleRaw(ruleId);
          props.onUpdateSearch({ job: job.key }, true);
        },
      },
      readerOpen,
    );
  };
  const handleExcludePosting = (job: DetailPosting) =>
    exclude(job, copy.phone.receipt_excluded_posting, formatJobTitle(job.title), () =>
      props.onExcludePostingRaw(job.key, job.title),
    );
  const handleExcludeCompany = (job: DetailPosting) =>
    exclude(job, copy.phone.receipt_excluded_company, job.company, () => props.onExcludeCompanyRaw(job.company));

  const roundBtnClass =
    'relative flex size-touch shrink-0 cursor-pointer items-center justify-center rounded-full border border-border bg-surface text-foreground hover:bg-muted';

  const island = (
    <div className="flex w-full flex-col gap-sm">
      <LiquidTabs
        label={m.zone_tabs()}
        size="md"
        block
        tabs={[
          { value: 'annunci', label: copy.tab_annunci },
          { value: 'candidature', label: copy.tab_candidature },
        ]}
        value={currentTab}
        onValueChange={(next) => {
          void navigate({
            to: '.',
            search: (prev: Record<string, unknown>) => ({ ...prev, tab: tabParam(PHONE_TAB_IDS, next) }),
            replace: true,
          });
        }}
      />

      {currentTab === 'annunci' ? (
        <div className="flex items-center gap-xs">
          <PillSelect
            size="md"
            label={copy.phone.list_label}
            options={segmentOptions}
            value={props.currentSegment}
            onValueChange={(v) => {
              if (isAnnunciSegment(v)) {
                props.onUpdateSearch({
                  segment: v === 'review' ? undefined : v,
                  modes: undefined,
                  sources: undefined,
                  cats: undefined,
                  locs: undefined,
                  companies: undefined,
                });
              }
            }}
          />
          <span className="flex-1" />
          <button
            type="button"
            aria-label={copy.phone.search_postings}
            aria-pressed={searchOpen}
            onClick={() => setSearchOpen((v) => !v)}
            className={roundBtnClass}
          >
            <MagnifyingGlassIcon className="size-icon" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={copy.phone.filters_title}
            onClick={() => setFiltersOpen(true)}
            className={roundBtnClass}
          >
            <FunnelSimpleIcon className="size-icon" aria-hidden="true" />
            {props.activeFiltersCount > 0 && (
              <span
                data-filter-badge=""
                className="absolute -top-2xs -right-2xs flex size-md items-center justify-center rounded-full bg-primary text-caption font-semibold text-primary-foreground tabular-nums"
              >
                {props.activeFiltersCount}
              </span>
            )}
          </button>
        </div>
      ) : (
        <div className="flex items-center gap-xs">
          <PhoneCandidatureControls
            segment={candState.segment}
            counts={candState.counts}
            onSelectSegment={candState.setSegment}
          />
          <span className="flex-1" />
          <button
            type="button"
            aria-label={copy.phone.search_applications}
            aria-pressed={appsSearchOpen}
            onClick={() => setAppsSearchOpen((v) => !v)}
            className={roundBtnClass}
          >
            <MagnifyingGlassIcon className="size-icon" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={copy.phone.apps_filters_title}
            onClick={() => setAppsFiltersOpen(true)}
            className={roundBtnClass}
          >
            <FunnelSimpleIcon className="size-icon" aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );

  const emptyTitle = props.hasActiveFilters ? copy.empty.filtered_title : emptyTitleBySegment[props.currentSegment];
  const emptyDescription = props.hasActiveFilters
    ? copy.empty.filtered_description
    : props.currentSegment === 'review'
      ? copy.phone.empty_review_description
      : emptyDescBySegment[props.currentSegment];

  // As on the desk: the next page continues the last group with rows, so its loader sits there.
  const lastLoadedGroup = props.groups?.findLast((group) => group.jobs.length > 0)?.id;
  const listEnd = props.loaded && props.hasMore && (
    <ListEnd
      loading={props.loadingMore}
      failed={props.loadMoreFailed}
      label={copy.view_options.loading_more}
      retryLabel={copy.view_options.show_more}
      onLoadMore={props.onLoadMore}
    />
  );

  return (
    <>
      <PageSurface island={island} scrollKey={currentTab}>
        {currentTab === 'annunci' ? (
          <div className="flex flex-col gap-sm pb-xl">
            {(searchOpen || props.searchQuery) && (
              <SearchInput
                shortcut={null}
                placeholder={copy.phone.search_postings}
                value={props.searchQuery}
                onValueChange={(v) => props.onUpdateSearch({ q: v || undefined })}
                onSearch={(v) => props.onUpdateSearch({ q: v || undefined })}
              />
            )}

            {props.activeFiltersCount > 0 && props.loaded && (
              <div className="flex items-center justify-between pl-2xs">
                <span className="text-label text-muted-foreground tabular-nums">
                  {copy.phone.filtered_summary(props.matchingCount, segmentTotal)}
                </span>
                <button
                  type="button"
                  onClick={props.onResetFilters}
                  className="min-h-touch cursor-pointer rounded-full px-sm text-label font-medium text-foreground hover:bg-muted"
                >
                  {copy.phone.reset_filters}
                </button>
              </div>
            )}

            {props.listError ? (
              <EmptyState
                scene="offline"
                title={copy.phone.error_title}
                description={copy.phone.error_description}
                action={{ label: copy.error.retry, onAction: props.onRetry }}
              />
            ) : !props.loaded ? (
              <PhonePostingsSkeleton />
            ) : props.matchingCount === 0 && props.pagedJobs.length === 0 ? (
              <EmptyState
                scene="search"
                title={emptyTitle}
                description={emptyDescription}
                action={
                  props.hasActiveFilters
                    ? { label: copy.phone.reset_filters, onAction: props.onResetFilters }
                    : undefined
                }
              />
            ) : props.groups && props.groups.length > 0 ? (
              <div className="flex flex-col gap-sm">
                {props.groups.map((group) => {
                  const total = props.groupTotals?.[group.id] ?? group.jobs.length;
                  const isFuori = group.id === 'fuori';
                  return (
                    <React.Fragment key={group.id}>
                      <PhonePostingGroup
                        heading={groupHeading(group.id)}
                        count={total}
                        jobs={group.jobs}
                        now={props.now}
                        collapsed={isFuori ? !props.openGroups.has('fuori') : false}
                        onToggleCollapse={isFuori ? () => props.onToggleGroup('fuori') : undefined}
                        onOpenDetail={(key) => {
                          setReceipt(null);
                          props.onOpenDetail(key);
                        }}
                      />
                      {group.id === lastLoadedGroup && listEnd}
                    </React.Fragment>
                  );
                })}
              </div>
            ) : (
              <PhonePostingGroup
                heading={copy.segments[props.currentSegment]}
                count={props.matchingCount}
                jobs={props.pagedJobs}
                now={props.now}
                onOpenDetail={(key) => {
                  setReceipt(null);
                  props.onOpenDetail(key);
                }}
              />
            )}

            {!lastLoadedGroup && listEnd}
          </div>
        ) : (
          <div className="flex flex-col gap-sm">
            {(appsSearchOpen || appsSearchQuery) && (
              <SearchInput
                shortcut={null}
                placeholder={copy.phone.search_applications}
                value={appsSearchQuery}
                onValueChange={setAppsSearchQuery}
                onSearch={setAppsSearchQuery}
              />
            )}
            <PhoneCandidatureList
              query={candState.query}
              segmentFiltered={candState.segmentFiltered}
              searchQuery={appsSearchQuery}
              sortOption={appsSortOption}
              now={props.now}
              mailCheck={props.mailCheck}
              onChanged={props.onCandidatureChanged}
              onOpenPosting={(key) => {
                setReceipt(null);
                props.onOpenDetail(key);
              }}
              onOpenCvFolder={props.onOpenCvFolder}
              onUnapply={async (key) => {
                await props.onSetFlagSilent([key], 'applied', false);
                props.onCandidatureChanged();
              }}
            />
          </div>
        )}
      </PageSurface>

      <PhoneReaderSheet
        open={props.activeDetailKey !== null}
        job={props.shownJob}
        index={props.shownJobIndex}
        total={props.navJobs.length}
        now={props.now}
        rules={props.rules}
        userState={props.userState}
        llmAvailable={props.llmAvailable}
        receipt={receipt}
        onClearReceipt={() => setReceipt(null)}
        onClose={() => {
          setReceipt(null);
          props.onCloseDetail();
        }}
        onPrev={() => {
          const prev = props.navJobs[props.shownJobIndex - 1];
          if (prev) props.onUpdateSearch({ job: prev.key }, true);
        }}
        onNext={() => {
          const next = props.navJobs[props.shownJobIndex + 1];
          if (next) props.onUpdateSearch({ job: next.key }, true);
        }}
        onDecide={handleDecide}
        onExcludePosting={handleExcludePosting}
        onExcludeCompany={handleExcludeCompany}
        onPrepareCandidatura={props.onPrepareCandidatura}
        onRefetchDescription={props.onRefetchDescription}
        onIncludeAgain={props.onIncludeAgain}
        onPurge={props.onPurge}
      />

      <PhoneFiltersSheet
        open={filtersOpen}
        onOpenChange={setFiltersOpen}
        sortOption={props.sortOption}
        firstSeenPreset={props.firstSeenPreset}
        workModesParam={props.workModesParam}
        matchingCount={props.matchingCount}
        segmentTotal={segmentTotal}
        onSortChange={(v) => props.onUpdateSearch({ sort: v === 'opinion' ? undefined : v })}
        onUpdateFilters={(patch) => props.onUpdateSearch(patch)}
        onResetFilters={props.onResetFilters}
      />

      <PhoneAppsFiltersSheet
        open={appsFiltersOpen}
        onOpenChange={setAppsFiltersOpen}
        status={candState.status}
        sortOption={appsSortOption}
        onStatusChange={candState.setStatus}
        onSortChange={setAppsSortOption}
      />
    </>
  );
}
