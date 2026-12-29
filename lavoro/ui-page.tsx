import { useHotkeys } from '@tanstack/react-hotkeys';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { toast } from '../../apps/web/src/components/ui/toast-stack.tsx';
import * as React from 'react';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useSearch } from '../../apps/web/src/lib/zone-search.ts';
import { shortcutGroups } from '../../apps/web/src/lib/shortcut-groups.ts';
import { useNow } from '../../apps/web/src/lib/use-now.ts';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { ZoneTabs } from '../../apps/web/src/components/zone-tabs.tsx';
import { PageSurface } from '../../apps/web/src/shell/page-surface.tsx';
import { TabBarRow } from '../../apps/web/src/shell/header-slot.tsx';
import { copy } from './copy.ts';
import { type LavoroFilters } from './filters.ts';
import { blacklistMatchTypes, type BlacklistField } from './blacklist.ts';
import { highlightTerms, type AdvancedSearch } from './search.ts';
import type { DetailPosting, LavoroState, PostingRow, RuleRow } from './server.ts';
import { groupJobs } from './sort.ts';
import type { UserState } from './tabs.ts';
import { ApplicationPanel } from './ui-application-panel.tsx';
import { CandidaturePage } from './ui-candidature.tsx';
import { StatsPage } from './ui-stats.tsx';
import {
  annunciSearchSchema,
  isValidWorkMode,
  launcherErrorMessage,
  loadStoredView,
  saveStoredView,
  type ValidWorkMode,
  type ViewOptions,
} from './ui-common.tsx';
import { DetailDialog } from './ui-detail.tsx';
import { EditPostingDialog, GroupConfirmDialog, ImportDialog, ProvaDialog, PurgeConfirmDialog } from './ui-dialogs.tsx';
import { AdvancedSearchBar, FilterChips } from './ui-filters.tsx';
import { PostingsList } from './ui-list.tsx';
import { RulesPage } from './ui-rules.tsx';
import { TopBar } from './ui-top-bar.tsx';
import { PhoneLavoroPage } from './ui-phone.tsx';
import { lavoroClient, useLavoroState } from './use-lavoro-state.ts';
import {
  lavoroCountsKey,
  lavoroDetailKey,
  lavoroListKey,
  lavoroPageKey,
  optimisticListMutation,
  patchLoadedLists,
  type CountsData,
  type PageData,
} from './optimistic-list.ts';

const EMPTY_JOBS: PostingRow[] = [];
const PAGE_SIZE = 50;
const NO_SEGMENTS: CountsData['segments'] = { review: 0, archive: 0, blacklisted: 0, trash: 0 };
const NO_FILTER_COUNTS: PageData['filterCounts'] = {
  workModes: {},
  sources: {},
  categories: {},
  locations: {},
  companies: {},
};
const EMPTY_RULES: RuleRow[] = [];
const EMPTY_USER_STATE: UserState = {};
const LIST_STALE_TIME_MS = 5 * 60 * 1000;
let nextTempRuleId = -1;

type RuleInput = {
  field: BlacklistField;
  matchType: (typeof blacklistMatchTypes)[number];
  value: string;
  note: string;
  enabled: boolean;
};

type RuleUpdateInput = RuleInput & { id: number };

type SetFlagInput = {
  keys: string[];
  flag: 'archived' | 'deleted' | 'applied';
  value: boolean;
  nowMs: number;
};

function buildAdvancedSearch(
  mode: AdvancedSearch['mode'],
  wholeWordsOnly: boolean,
  title: string | undefined,
  company: string | undefined,
  description: string | undefined,
  location: string | undefined,
): AdvancedSearch | undefined {
  if (!title && !company && !description && !location) return undefined;
  return { mode, wholeWordsOnly, fields: { title, company, description, location } };
}

function buildFilters(
  firstSeen: LavoroFilters['firstSeen'],
  minScore: LavoroFilters['minScore'],
  modes: string | undefined,
  sources: string | undefined,
  cats: string | undefined,
  locs: string | undefined,
  companies: string | undefined,
): LavoroFilters {
  return {
    firstSeen,
    minScore,
    workModes: modes ? modes.split(',').filter(isValidWorkMode) : [],
    sources: sources ? sources.split(',').filter(Boolean) : [],
    categories: cats ? cats.split(',').filter(Boolean) : [],
    locations: locs ? locs.split(',').filter(Boolean) : [],
    companies: companies ? companies.split(',').filter(Boolean) : [],
  };
}

export default function RicercaZonePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const listRef = React.useRef<HTMLDivElement>(null);
  const rawSearch = useSearch({ strict: false });
  const searchParams = annunciSearchSchema.parse(rawSearch);
  const now = useNow('clock');
  const narrow = useNarrow();

  const lavoroState = useLavoroState();

  // URL state - completely typed, zero casts
  const currentSegment = searchParams.segment;
  const searchQuery = searchParams.q;
  const isGlobe = searchParams.globe === '1';
  const sortOption = searchParams.sort;
  const openPostingKey = searchParams.job;
  const ruleParam = searchParams.rule;

  // Dialog and prefill states
  const [showImportDialog, setShowImportDialog] = React.useState(false);
  const [editingJob, setEditingJob] = React.useState<PostingRow | null>(null);
  const [prefilledRule, setPrefilledRule] = React.useState<{
    field: BlacklistField;
    matchType: (typeof blacklistMatchTypes)[number];
    value: string;
    note?: string;
  } | null>(null);

  // Advanced search parameters
  const advMode = searchParams.adv_mode;
  const advWholeWords = searchParams.adv_whole === '1';
  const advTitle = searchParams.adv_title;
  const advCompany = searchParams.adv_company;
  const advDesc = searchParams.adv_desc;
  const advLoc = searchParams.adv_loc;

  const advancedSearch = buildAdvancedSearch(advMode, advWholeWords, advTitle, advCompany, advDesc, advLoc);

  // Filter parameters
  const firstSeenPreset = searchParams.fs;
  const minScoreParam = searchParams.score;
  const currentFilters = buildFilters(
    firstSeenPreset,
    minScoreParam,
    searchParams.modes,
    searchParams.sources,
    searchParams.cats,
    searchParams.locs,
    searchParams.companies,
  );
  const workModesParam: ValidWorkMode[] = currentFilters.workModes ?? [];
  const sourcesParam = currentFilters.sources ?? [];
  const categoriesParam = currentFilters.categories ?? [];
  const locationsParam = currentFilters.locations ?? [];
  const companiesParam = currentFilters.companies ?? [];

  // View options & UI toggles
  const [viewOpts, setViewOpts] = React.useState<ViewOptions>(loadStoredView);
  const [showAdvSearch, setShowAdvSearch] = React.useState(false);
  const [showProvaModal, setShowProvaModal] = React.useState(false);

  const updateView = (next: ViewOptions) => {
    setViewOpts(next);
    saveStoredView(next);
  };

  const detailPushedRef = React.useRef(false);

  type CollectionInfo = NonNullable<Extract<LavoroState, { status: 'ready' }>['last']>;
  const readyState = lavoroState?.status === 'ready' ? lavoroState : null;
  const stateLast = readyState?.last ?? null;
  const [lastRaccolta, setLastRaccolta] = React.useState<CollectionInfo | null>(() =>
    stateLast?.kind === 'raccolta' ? stateLast : null,
  );
  const [lastProva, setLastProva] = React.useState<CollectionInfo | null>(() =>
    stateLast?.kind === 'prova' ? stateLast : null,
  );
  if (stateLast?.kind === 'raccolta' && stateLast.finishedAt !== lastRaccolta?.finishedAt) {
    setLastRaccolta(stateLast);
  }
  if (stateLast?.kind === 'prova' && stateLast.finishedAt !== lastProva?.finishedAt) {
    setLastProva(stateLast);
  }

  const isStateReady = readyState !== null;
  const stateLastFinishedAt = readyState?.last?.finishedAt ?? null;
  const statePareriDone = readyState?.pareri ? readyState.pareri.done : null;
  const stateSnapshotRef = React.useRef<{ lastFinishedAt: number | null; pareriDone: number | null } | null>(null);

  React.useEffect(() => {
    if (!isStateReady) return;
    const prev = stateSnapshotRef.current;
    const current = { lastFinishedAt: stateLastFinishedAt, pareriDone: statePareriDone };
    stateSnapshotRef.current = current;
    if (!prev) return;
    const collectionFinished =
      current.lastFinishedAt !== null && (prev.lastFinishedAt === null || current.lastFinishedAt > prev.lastFinishedAt);
    const pareriProgressed = current.pareriDone !== null && current.pareriDone !== (prev.pareriDone ?? 0);
    if (collectionFinished || pareriProgressed) {
      void queryClient.invalidateQueries({ queryKey: lavoroListKey });
    }
  }, [isStateReady, stateLastFinishedAt, statePareriDone, queryClient]);

  // Update URL helper
  const updateSearch = (patch: Record<string, string | undefined>, replace = true) => {
    if (Object.keys(patch).some((key) => key !== 'job'))
      listRef.current?.closest('[data-page-scroller]')?.scrollTo(0, 0);
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => {
        const next = { ...prev };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined || v === '') delete next[k];
          else next[k] = v;
        }
        return next;
      },
      replace,
      resetScroll: false,
    });
  };

  // What decides the rows the server sends.
  const postingState = {
    segment: currentSegment,
    globe: isGlobe,
    rule: ruleParam,
    q: searchQuery,
    advanced: advancedSearch,
    filters: currentFilters,
    sort: sortOption,
  };
  const listEnabled = lavoroState?.status !== 'invalid-config';
  // keepPreviousData keeps the old rows on screen while a new search or filter answers, as the in-browser filter did.
  const pageQuery = useInfiniteQuery({
    queryKey: lavoroPageKey(postingState),
    queryFn: ({ pageParam }) => lavoroClient.page.query({ ...postingState, offset: pageParam, limit: PAGE_SIZE }),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: LIST_STALE_TIME_MS,
    refetchOnMount: 'always',
    retry: false,
    enabled: listEnabled,
    meta: { inlineError: true },
  });
  const countsQuery = useQuery({
    queryKey: lavoroCountsKey,
    queryFn: () => lavoroClient.counts.query(),
    staleTime: LIST_STALE_TIME_MS,
    refetchOnMount: 'always',
    retry: false,
    enabled: listEnabled,
  });
  const pages = pageQuery.data?.pages;
  const loaded = pages !== undefined;
  const listError = pageQuery.isError && !loaded && !pageQuery.isFetching;
  const loading = pageQuery.isPending && !listError;
  const countsData = countsQuery.data;
  const rules = countsData?.rules ?? EMPTY_RULES;
  const segmentCounts = countsData?.segments ?? NO_SEGMENTS;
  const pareriMissing = countsData?.pareriMissing ?? 0;
  const allJobsCount = countsData?.total ?? 0;

  const pagedJobs = React.useMemo(() => pages?.flatMap((page) => page.rows) ?? EMPTY_JOBS, [pages]);
  const firstPage = pages?.[0];
  const filterCounts = firstPage?.filterCounts ?? NO_FILTER_COUNTS;
  const matchingCount = firstPage?.total ?? 0;
  const groupTotals = firstPage?.groupTotals ?? null;
  // Rows arrive in group order, so a group shows up with its first loaded row.
  const groups = React.useMemo(() => (groupTotals ? groupJobs(pagedJobs) : null), [groupTotals, pagedJobs]);
  const hasMore = pageQuery.hasNextPage;
  const loadMore = () => {
    if (!pageQuery.isFetching) void pageQuery.fetchNextPage();
  };
  // Bulk actions act on every row the state matches, loaded or not, so they ask the server for the keys.
  const fetchKeys = async () => (await lavoroClient.pageKeys.query(postingState)).keys;
  const navJobs = pagedJobs;

  const highlightTermsList = highlightTerms(searchQuery, advancedSearch);

  // Open detail dialog
  // The row comes from the loaded pages when it is there (so optimistic patches show), else from the detail query.
  const detailQuery = useQuery({
    queryKey: lavoroDetailKey(openPostingKey ?? ''),
    queryFn: () => lavoroClient.detail.query({ key: openPostingKey ?? '' }),
    staleTime: LIST_STALE_TIME_MS,
    retry: false,
    enabled: listEnabled && openPostingKey !== undefined,
  });
  const detailRow = pagedJobs.find((j) => j.key === openPostingKey) ?? detailQuery.data?.job ?? null;
  const detailHtml = detailQuery.data?.job.key === openPostingKey ? (detailQuery.data?.descriptionHtml ?? null) : null;
  const activeDetailJob = React.useMemo<DetailPosting | null>(
    () => (openPostingKey && detailRow ? { ...detailRow, descriptionHtml: detailHtml } : null),
    [openPostingKey, detailRow, detailHtml],
  );
  const activeDetailJobIndex = openPostingKey ? navJobs.findIndex((j) => j.key === openPostingKey) : -1;

  // The Dialog plays an exit after `open` turns false, so the job it shows must outlive the URL param.
  const [shownJob, setShownJob] = React.useState<DetailPosting | null>(null);
  if (activeDetailJob && activeDetailJob !== shownJob) setShownJob(activeDetailJob);
  const shownJobIndex = shownJob ? navJobs.findIndex((j) => j.key === shownJob.key) : -1;

  React.useEffect(() => {
    if (!activeDetailJob && shownJob) {
      listRef.current
        ?.querySelector(`[data-posting-key="${CSS.escape(shownJob.key)}"]`)
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [activeDetailJob, shownJob]);

  // Both layouts open the detail through here, so closing it can always go Back.
  const openDetail = (key: string) => {
    detailPushedRef.current = true;
    updateSearch({ job: key }, false);
  };

  const closeDetail = () => {
    void queryClient.invalidateQueries({ queryKey: lavoroListKey });
    if (openPostingKey) {
      if (detailPushedRef.current) {
        detailPushedRef.current = false;
        window.history.back();
      } else {
        updateSearch({ job: undefined }, true);
      }
    }
  };

  const stepDetail = (event: KeyboardEvent, delta: number) => {
    // The detail is one dialog: a second one, above it, keeps its own arrows.
    if (document.querySelectorAll('dialog[open]').length > 1) return;
    const jobKey = navJobs[activeDetailJobIndex + delta]?.key;
    if (!jobKey) return;
    event.preventDefault();
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, job: jobKey }),
      replace: true,
      resetScroll: false,
    });
  };
  useHotkeys([
    {
      hotkey: 'ArrowLeft',
      callback: (event) => stepDetail(event, -1),
      options: {
        enabled: Boolean(activeDetailJob) && activeDetailJobIndex > 0,
        meta: { name: copy.detail.previous_posting, group: shortcutGroups.card() },
      },
    },
    {
      hotkey: 'ArrowRight',
      callback: (event) => stepDetail(event, 1),
      options: {
        enabled: Boolean(activeDetailJob) && activeDetailJobIndex < navJobs.length - 1,
        meta: { name: copy.detail.next_posting, group: shortcutGroups.card() },
      },
    },
  ]);

  const showToast = (message: string, undo?: () => Promise<void>, type: 'default' | 'error' = 'default') => {
    toast(message, {
      id: 'lavoro',
      type,
      duration: 6000,
      action: undo ? { label: copy.actions.undo, onClick: () => void undo() } : undefined,
    });
  };

  const showErrorToast = () => {
    showToast(copy.actions.toast_error, undefined, 'error');
  };

  const setFlagMutation = useMutation(
    optimisticListMutation<SetFlagInput, void>(queryClient, {
      mutationFn: async ({ keys, flag, value }) => {
        for (let i = 0; i < keys.length; i += 500) {
          const chunk = keys.slice(i, i + 500);
          await lavoroClient.setFlag.mutate({
            keys: chunk,
            flag,
            value,
            ...(flag === 'applied' && !value && { confirmed: true }),
          });
        }
      },
      patch: (current, { keys, flag, value, nowMs }) => {
        const keySet = new Set(keys);
        const nextJobs = current.jobs.map((job) => {
          if (!keySet.has(job.key)) return job;
          if (flag === 'archived') {
            return { ...job, archivedAt: value ? nowMs : null };
          }
          if (flag === 'deleted') {
            return { ...job, deletedAt: value ? nowMs : null };
          }
          return {
            ...job,
            application: value
              ? {
                  appliedAt: nowMs,
                  status: 'pending' as const,
                  closedAt: null,
                  reason: null,
                  notes: null,
                  interviews: [],
                }
              : null,
          };
        });
        // Other rows of the same company are not all loaded, so their companyApplications wait for the refetch.
        return { ...current, jobs: nextJobs };
      },
      onError: showErrorToast,
    }),
  );

  const purgeMutation = useMutation(
    optimisticListMutation<string[], void>(queryClient, {
      mutationFn: async (keys) => {
        for (let i = 0; i < keys.length; i += 500) {
          const chunk = keys.slice(i, i + 500);
          await lavoroClient.purge.mutate({ keys: chunk, confirmed: true });
        }
      },
      patch: (current, keys) => {
        const keySet = new Set(keys);
        return { ...current, jobs: current.jobs.filter((j) => !keySet.has(j.key)) };
      },
      onError: showErrorToast,
    }),
  );

  const createRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: ({ tempId: _tempId, ...input }: RuleInput & { tempId: number }) =>
        lavoroClient.rules.create.mutate(input),
      patch: (current, { tempId, ...input }) => ({
        ...current,
        rules: [...current.rules, { id: tempId, ...input, createdAt: now }],
      }),
      onSuccess: (res, { tempId }) => {
        patchLoadedLists(
          queryClient,
          (current) => ({
            ...current,
            rules: current.rules.map((r) => (r.id === tempId ? { ...r, id: res.id } : r)),
          }),
          null,
        );
      },
      onError: showErrorToast,
    }),
  );

  const updateRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (input: RuleUpdateInput) => lavoroClient.rules.update.mutate(input),
      patch: (current, input) => ({
        ...current,
        rules: current.rules.map((r) => (r.id === input.id ? { ...r, ...input } : r)),
      }),
      onError: showErrorToast,
    }),
  );

  const deleteRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (id: number) => lavoroClient.rules.delete.mutate({ id, confirmed: true }),
      patch: (current, id) => ({
        jobs: current.jobs.map((job) => (job.blacklistRule === id ? { ...job, blacklistRule: null } : job)),
        rules: current.rules.filter((r) => r.id !== id),
      }),
      onError: showErrorToast,
    }),
  );

  const toggleRuleEnabledMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (input: { id: number; enabled: boolean }) => lavoroClient.rules.setEnabled.mutate(input),
      patch: (current, { id, enabled }) => ({
        ...current,
        rules: current.rules.map((r) => (r.id === id ? { ...r, enabled } : r)),
      }),
      onError: showErrorToast,
    }),
  );

  const includeRuleMutation = useMutation(
    optimisticListMutation(queryClient, {
      mutationFn: (key: string) => lavoroClient.rules.include.mutate({ key }),
      patch: (current, key) => ({
        jobs: current.jobs.map((job) => (job.key === key ? { ...job, blacklistRule: null } : job)),
        rules: current.rules.filter((r) => !(r.field === 'key' && r.value === key)),
      }),
      onError: showErrorToast,
    }),
  );

  const importReadMutation = useMutation({
    mutationFn: (url: string) => lavoroClient.importRead.mutate({ url }),
    meta: { inlineError: true },
  });

  const importSaveMutation = useMutation({
    mutationFn: (job: Parameters<typeof lavoroClient.importSave.mutate>[0]['job']) =>
      lavoroClient.importSave.mutate({ job }),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  const editMutation = useMutation({
    mutationFn: (input: Parameters<typeof lavoroClient.edit.mutate>[0]) => lavoroClient.edit.mutate(input),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  const raccogliMutation = useMutation({
    mutationFn: () => lavoroClient.raccogli.mutate(),
    meta: { inlineError: true },
  });

  const pareriMancantiMutation = useMutation({
    mutationFn: () => lavoroClient.pareriMancanti.mutate(),
    meta: { inlineError: true },
  });

  const openCvFolderMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.openCvFolder.mutate({ key }),
    meta: { inlineError: true },
  });

  const openCandidaturaMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.openCandidatura.mutate({ key }),
    meta: { inlineError: true },
  });

  const refetchDescriptionMutation = useMutation({
    mutationFn: (key: string) => lavoroClient.refetchDescription.mutate({ key }),
    meta: { inlineError: true },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: lavoroListKey }),
  });

  async function handleOpenCvFolder(key: string) {
    try {
      await openCvFolderMutation.mutateAsync(key);
    } catch (error) {
      showToast(launcherErrorMessage(error, copy.actions.cv_error), undefined, 'error');
    }
  }

  const [purgeKeys, setPurgeKeys] = React.useState<string[]>([]);
  const purgeKeySet = purgeKeys.length ? new Set(purgeKeys) : null;
  const purgeJobsList = purgeKeySet ? pagedJobs.filter((j) => purgeKeySet.has(j.key)).slice(0, 5) : EMPTY_JOBS;

  const [groupConfirm, setGroupConfirm] = React.useState<{
    action: 'archive' | 'restore';
    keys: string[];
  } | null>(null);

  const handleSetFlag = async (
    keys: string[],
    flag: 'archived' | 'deleted' | 'applied',
    value: boolean,
    toastMsg: string,
    reverseMsg: string,
  ) => {
    const keySet = new Set(keys);
    const nowMs = now;

    // If open posting leaves the list due to this action, advance detail to next job first
    if (openPostingKey && keySet.has(openPostingKey) && (flag === 'archived' || flag === 'deleted') && value) {
      const currentIndex = navJobs.findIndex((j) => j.key === openPostingKey);
      const nextJob = navJobs[currentIndex + 1] ?? navJobs[currentIndex - 1];
      if (nextJob && !keySet.has(nextJob.key)) {
        updateSearch({ job: nextJob.key }, true);
      } else {
        updateSearch({ job: undefined }, true);
      }
    }

    const undoFn = async () => {
      await handleSetFlag(keys, flag, !value, reverseMsg, toastMsg);
    };

    showToast(toastMsg, undoFn);

    try {
      await setFlagMutation.mutateAsync({ keys, flag, value, nowMs });
    } catch {
      // Rollback and error toast are handled by setFlagMutation.onError.
    }
  };

  // The panel only changes the application, so that is all the loaded copies take.
  const handleUpdateJob = (updated: DetailPosting) => {
    patchLoadedLists(
      queryClient,
      (current) => ({
        ...current,
        jobs: current.jobs.map((j) => (j.key === updated.key ? { ...j, application: updated.application } : j)),
      }),
      null,
    );
  };

  const handlePurge = async (keys: string[]) => {
    const keySet = new Set(keys);

    if (openPostingKey && keySet.has(openPostingKey)) {
      const currentIndex = navJobs.findIndex((j) => j.key === openPostingKey);
      const nextJob = navJobs[currentIndex + 1] ?? navJobs[currentIndex - 1];
      if (nextJob && !keySet.has(nextJob.key)) {
        updateSearch({ job: nextJob.key }, true);
      } else {
        updateSearch({ job: undefined }, true);
      }
    }

    setPurgeKeys([]);
    showToast(copy.actions.toast_purged(keys.length));

    try {
      await purgeMutation.mutateAsync(keys);
    } catch {
      // Rollback and error toast are handled by purgeMutation.onError.
    }
  };

  // Rules handlers with Undo
  const handleCreateRule = async (input: RuleInput) => {
    const res = await createRuleMutation.mutateAsync({ ...input, tempId: nextTempRuleId-- });
    showToast(copy.rules.toast_created, async () => {
      try {
        await deleteRuleMutation.mutateAsync(res.id);
      } catch {
        // Rollback and error toast are handled by deleteRuleMutation.onError.
      }
    });
  };

  const handleUpdateRule = async (input: RuleUpdateInput) => {
    await updateRuleMutation.mutateAsync(input);
    showToast(copy.rules.toast_updated);
  };

  const handleDeleteRule = async (id: number) => {
    const target = rules.find((r) => r.id === id);
    try {
      await deleteRuleMutation.mutateAsync(id);
    } catch {
      return;
    }
    if (target) {
      showToast(copy.rules.toast_deleted, async () => {
        try {
          await createRuleMutation.mutateAsync({
            tempId: nextTempRuleId--,
            field: target.field,
            matchType: target.matchType,
            value: target.value,
            note: target.note,
            enabled: target.enabled,
          });
        } catch {
          // Rollback and error toast are handled by createRuleMutation.onError.
        }
      });
    }
  };

  const handleToggleRuleEnabled = async (id: number, enabled: boolean) => {
    try {
      await toggleRuleEnabledMutation.mutateAsync({ id, enabled });
    } catch {
      // Rollback and error toast are handled by toggleRuleEnabledMutation.onError.
    }
  };

  const handleIncludeAgain = async (key: string) => {
    try {
      await includeRuleMutation.mutateAsync(key);
    } catch {
      return;
    }
    showToast(copy.rules.toast_included, async () => {
      try {
        await createRuleMutation.mutateAsync({
          tempId: nextTempRuleId--,
          field: 'key',
          matchType: 'equals',
          value: key,
          note: 'Esclusione ripristinata',
          enabled: true,
        });
      } catch {
        // Rollback and error toast are handled by createRuleMutation.onError.
      }
    });
  };

  const handleExcludeCompany = async (comp: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: nextTempRuleId--,
        field: 'company',
        matchType: 'equals',
        value: comp,
        note: `Esclusione ${comp}`,
        enabled: true,
      });
      showToast(copy.rules.toast_blacklisted, async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleExcludePosting = async (key: string, title: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: nextTempRuleId--,
        field: 'key',
        matchType: 'equals',
        value: key,
        note: `Esclusione ${title}`,
        enabled: true,
      });
      showToast(copy.rules.toast_blacklisted, async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleExcludeText = async (value: string) => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: nextTempRuleId--,
        field: 'description',
        matchType: 'contains',
        value,
        note: '',
        enabled: true,
      });
      showToast(copy.rules.toast_created_value(value), async () => {
        try {
          await deleteRuleMutation.mutateAsync(res.id);
        } catch {
          // Rollback and error toast are handled by deleteRuleMutation.onError.
        }
      });
    } catch {
      // Rollback and error toast are handled by createRuleMutation.onError.
    }
  };

  const handleCustomRule = (posting: PostingRow) => {
    setPrefilledRule({
      field: 'company',
      matchType: 'equals',
      value: posting.company,
      note: `Esclusione da ${posting.title}`,
    });
    closeDetail();
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({ ...prev, tab: 'regole' }),
      replace: true,
    });
  };

  const handleViewRulePostings = (ruleId: number) => {
    void navigate({
      to: '.',
      search: (prev: Record<string, unknown>) => ({
        ...prev,
        tab: undefined,
        segment: 'blacklisted',
        rule: String(ruleId),
      }),
      replace: true,
    });
  };

  // Import and Edit handlers
  const handleImportRead = async (url: string) => {
    return await importReadMutation.mutateAsync(url);
  };

  const handleImportSave = async (job: Parameters<typeof lavoroClient.importSave.mutate>[0]['job']) => {
    const res = await importSaveMutation.mutateAsync(job);
    showToast(copy.import.toast_imported);
    return res;
  };

  const handleEditSave = async (key: string, updated: Parameters<typeof lavoroClient.edit.mutate>[0]['job']) => {
    await editMutation.mutateAsync({ key, job: updated });
    showToast(copy.edit.toast_edited);
  };

  const hasActiveFilters = Boolean(
    firstSeenPreset !== 'always' ||
    minScoreParam !== undefined ||
    workModesParam.length ||
    sourcesParam.length ||
    categoriesParam.length ||
    locationsParam.length ||
    companiesParam.length ||
    searchQuery ||
    advancedSearch ||
    ruleParam !== undefined,
  );

  const activeFiltersCount =
    (firstSeenPreset !== 'always' ? 1 : 0) +
    (minScoreParam !== undefined ? 1 : 0) +
    (ruleParam !== undefined ? 1 : 0) +
    workModesParam.length +
    sourcesParam.length +
    categoriesParam.length +
    locationsParam.length +
    companiesParam.length;

  const handleResetFilters = () => {
    updateSearch({
      q: undefined,
      globe: undefined,
      adv_title: undefined,
      adv_company: undefined,
      adv_desc: undefined,
      adv_loc: undefined,
      fs: undefined,
      score: undefined,
      modes: undefined,
      sources: undefined,
      cats: undefined,
      locs: undefined,
      companies: undefined,
      rule: undefined,
    });
  };

  const handleSetFlagSilent = async (keys: string[], flag: 'archived' | 'deleted' | 'applied', value: boolean) => {
    try {
      await setFlagMutation.mutateAsync({ keys, flag, value, nowMs: now });
      return true;
    } catch {
      // Rollback and error toast are handled by setFlagMutation.onError.
      return false;
    }
  };

  const handleExcludePostingRaw = async (key: string, title: string): Promise<number | null> => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: nextTempRuleId--,
        field: 'key',
        matchType: 'equals',
        value: key,
        note: `Esclusione ${title}`,
        enabled: true,
      });
      return res.id;
    } catch {
      return null;
    }
  };

  const handleExcludeCompanyRaw = async (comp: string): Promise<number | null> => {
    try {
      const res = await createRuleMutation.mutateAsync({
        tempId: nextTempRuleId--,
        field: 'company',
        matchType: 'equals',
        value: comp,
        note: `Esclusione ${comp}`,
        enabled: true,
      });
      return res.id;
    } catch {
      return null;
    }
  };

  const handleDeleteRuleRaw = async (id: number) => {
    try {
      await deleteRuleMutation.mutateAsync(id);
    } catch {
      // Rollback and error toast are handled by deleteRuleMutation.onError.
    }
  };

  const handlePrepareCandidatura = async (key: string) => {
    try {
      await openCandidaturaMutation.mutateAsync(key);
      showToast(copy.detail.toast_candidatura_opened);
    } catch (error) {
      showToast(launcherErrorMessage(error, copy.actions.toast_error), undefined, 'error');
    }
  };

  const refetchDescriptionHandler =
    lavoroState?.status === 'ready' && shownJob && lavoroState.descriptionSources.includes(shownJob.site)
      ? async (key: string) => {
          await refetchDescriptionMutation.mutateAsync(key);
        }
      : undefined;

  if (lavoroState?.status === 'invalid-config') {
    return (
      <>
        <PageSurface>
          <Panel title={copy.zone_title} className="p-lg">
            <div className="flex flex-col gap-md text-danger">
              <h2 className="text-title font-semibold">{copy.config_error.title}</h2>
              <p className="text-body text-muted-foreground">{copy.config_error.description}</p>
              <ul className="list-disc pl-lg text-label">
                {lavoroState.issues.map((issue, idx) => (
                  <li key={idx}>
                    <strong>{issue.path}:</strong> {issue.message}
                  </li>
                ))}
              </ul>
            </div>
          </Panel>
        </PageSurface>
      </>
    );
  }

  if (narrow) {
    return (
      <>
        <PhoneLavoroPage
          currentSegment={currentSegment}
          segmentCounts={segmentCounts}
          countsLoaded={countsData !== undefined}
          loaded={loaded}
          listError={listError}
          matchingCount={matchingCount}
          pagedJobs={pagedJobs}
          navJobs={navJobs}
          groups={groups}
          groupTotals={groupTotals}
          hasMore={hasMore}
          loadingMore={pageQuery.isFetching}
          loadMoreFailed={pageQuery.isFetchNextPageError}
          onLoadMore={loadMore}
          searchQuery={searchQuery}
          sortOption={sortOption}
          firstSeenPreset={firstSeenPreset}
          workModesParam={workModesParam}
          activeFiltersCount={activeFiltersCount}
          hasActiveFilters={hasActiveFilters}
          onUpdateSearch={updateSearch}
          onResetFilters={handleResetFilters}
          onRetry={() => {
            void pageQuery.refetch();
          }}
          now={now}
          rules={rules}
          userState={EMPTY_USER_STATE}
          llmAvailable={readyState?.llmAvailable ?? true}
          activeDetailKey={activeDetailJob ? activeDetailJob.key : null}
          shownJob={shownJob}
          shownJobIndex={shownJobIndex}
          onOpenDetail={openDetail}
          onCloseDetail={closeDetail}
          onSetFlagSilent={handleSetFlagSilent}
          onExcludePostingRaw={handleExcludePostingRaw}
          onExcludeCompanyRaw={handleExcludeCompanyRaw}
          onDeleteRuleRaw={handleDeleteRuleRaw}
          onIncludeAgain={handleIncludeAgain}
          onPurge={(keys) => setPurgeKeys(keys)}
          onPrepareCandidatura={handlePrepareCandidatura}
          onRefetchDescription={refetchDescriptionHandler}
          onOpenCvFolder={handleOpenCvFolder}
          mailCheck={readyState?.mailCheck ?? null}
          onCandidatureChanged={() => void queryClient.invalidateQueries({ queryKey: lavoroListKey })}
        />
        <PurgeConfirmDialog
          purgeKeys={purgeKeys}
          onClose={() => setPurgeKeys([])}
          onConfirm={handlePurge}
          previewJobs={purgeJobsList}
        />
      </>
    );
  }

  return (
    <>
      <ZoneTabs
        tabs={[
          {
            id: 'annunci',
            label: copy.tab_annunci,
            content: (
              <div className="flex min-h-0 flex-1 flex-col gap-lg">
                <TabBarRow>
                  <div className="flex shrink-0 flex-col gap-lg">
                    <TopBar
                      currentSegment={currentSegment}
                      isGlobe={isGlobe}
                      segmentCounts={segmentCounts}
                      loading={loading}
                      lavoroState={lavoroState}
                      lastRaccolta={lastRaccolta}
                      lastProva={lastProva}
                      now={now}
                      onSelectSegment={(seg) => {
                        updateSearch({
                          segment: seg === 'review' ? undefined : seg,
                          modes: undefined,
                          sources: undefined,
                          cats: undefined,
                          locs: undefined,
                          companies: undefined,
                        });
                      }}
                      onRaccogli={async () => {
                        await raccogliMutation.mutateAsync();
                      }}
                      pareriMissing={pareriMissing}
                      onPareriMancanti={async () => {
                        await pareriMancantiMutation.mutateAsync();
                      }}
                      onShowProvaModal={() => setShowProvaModal(true)}
                      searchQuery={searchQuery}
                      onSearchChange={(q) => updateSearch({ q: q || undefined })}
                      onToggleGlobe={() => updateSearch({ globe: isGlobe ? undefined : '1' })}
                      showAdvSearch={showAdvSearch}
                      advancedSearchActive={Boolean(advancedSearch)}
                      onToggleAdvSearch={() => setShowAdvSearch((v) => !v)}
                      activeFiltersCount={activeFiltersCount}
                      firstSeenPreset={firstSeenPreset}
                      minScoreParam={minScoreParam}
                      filterCounts={filterCounts}
                      workModesParam={workModesParam}
                      sourcesParam={sourcesParam}
                      categoriesParam={categoriesParam}
                      onUpdateFilters={updateSearch}
                      sortedCount={matchingCount}
                      allCount={allJobsCount}
                      hasActiveFilters={hasActiveFilters}
                      sortOption={sortOption}
                      onSortChange={(v) => updateSearch({ sort: v === 'opinion' ? undefined : v })}
                      viewOpts={viewOpts}
                      onUpdateView={updateView}
                      onOpenImport={() => setShowImportDialog(true)}
                    />

                    <AdvancedSearchBar
                      show={showAdvSearch}
                      advWholeWords={advWholeWords}
                      advMode={advMode}
                      advTitle={advTitle}
                      advCompany={advCompany}
                      advDesc={advDesc}
                      advLoc={advLoc}
                      onUpdate={updateSearch}
                    />

                    <FilterChips
                      hasActiveFilters={hasActiveFilters}
                      searchQuery={searchQuery}
                      firstSeenPreset={firstSeenPreset}
                      minScoreParam={minScoreParam}
                      workModesParam={workModesParam}
                      sourcesParam={sourcesParam}
                      categoriesParam={categoriesParam}
                      locationsParam={locationsParam}
                      companiesParam={companiesParam}
                      ruleParam={ruleParam}
                      rules={rules}
                      onUpdate={updateSearch}
                    />
                  </div>
                </TabBarRow>

                <div ref={listRef} key={currentSegment} className="pb-xl">
                  <PostingsList
                    currentSegment={currentSegment}
                    hasActiveFilters={hasActiveFilters}
                    listError={listError}
                    loaded={loaded}
                    filteredCount={matchingCount}
                    allJobsCount={allJobsCount}
                    pagedJobs={pagedJobs}
                    groups={groups}
                    groupTotals={groupTotals}
                    hasMore={hasMore}
                    loadingMore={pageQuery.isFetching}
                    loadMoreFailed={pageQuery.isFetchNextPageError}
                    fetchKeys={fetchKeys}
                    viewOpts={viewOpts}
                    now={now}
                    rules={rules}
                    userState={EMPTY_USER_STATE}
                    isGlobe={isGlobe}
                    highlightTermsList={highlightTermsList}
                    onOpenDetail={openDetail}
                    onOpenCvFolder={handleOpenCvFolder}
                    onSetFlag={handleSetFlag}
                    onPurge={(keys) => setPurgeKeys(keys)}
                    onIncludeAgain={handleIncludeAgain}
                    onGroupConfirm={(confirm) => setGroupConfirm(confirm)}
                    onRetry={() => {
                      void pageQuery.refetch();
                    }}
                    onResetFilters={() => {
                      updateSearch({
                        q: undefined,
                        globe: undefined,
                        adv_title: undefined,
                        adv_company: undefined,
                        adv_desc: undefined,
                        adv_loc: undefined,
                        fs: undefined,
                        score: undefined,
                        modes: undefined,
                        sources: undefined,
                        cats: undefined,
                        locs: undefined,
                        companies: undefined,
                        rule: undefined,
                      });
                    }}
                    onLoadMore={loadMore}
                  />
                </div>
              </div>
            ),
          },
          {
            id: 'candidature',
            label: copy.tab_candidature,
            content: (
              <CandidaturePage
                now={now}
                onOpenDetail={openDetail}
                onOpenCvFolder={handleOpenCvFolder}
                mailCheck={lavoroState?.status === 'ready' ? lavoroState.mailCheck : null}
                onChanged={() => void queryClient.invalidateQueries({ queryKey: lavoroListKey })}
              />
            ),
          },
          {
            id: 'statistiche',
            label: copy.tab_statistiche,
            content: (
              <StatsPage
                llmAvailable={readyState?.llmAvailable ?? true}
                onChanged={() => void queryClient.invalidateQueries({ queryKey: lavoroListKey })}
              />
            ),
          },
          {
            id: 'regole',
            label: copy.tab_regole,
            count: countsData ? rules.length : undefined,
            content:
              countsData === undefined ? (
                <>
                  <TabBarRow>
                    <div aria-hidden="true" className="min-h-[calc(var(--spacing-touch)+2*var(--spacing-3xs))]" />
                  </TabBarRow>
                  <LoadingSkeleton variant="centered" label={copy.widget.loading} />
                </>
              ) : (
                <RulesPage
                  rules={rules}
                  onCreateRule={handleCreateRule}
                  onUpdateRule={handleUpdateRule}
                  onDeleteRule={handleDeleteRule}
                  onToggleEnabled={handleToggleRuleEnabled}
                  onViewRulePostings={handleViewRulePostings}
                  onOpenDetail={openDetail}
                  prefilledRule={prefilledRule}
                  onClearPrefilled={() => setPrefilledRule(null)}
                />
              ),
          },
        ]}
      />

      <DetailDialog
        activeDetailJob={activeDetailJob ? activeDetailJob.key : null}
        shownJob={shownJob}
        detailIndex={shownJobIndex}
        totalVisible={navJobs.length}
        userState={EMPTY_USER_STATE}
        rules={rules}
        now={now}
        onClose={closeDetail}
        onPrev={() => {
          const prev = navJobs[shownJobIndex - 1];
          if (prev) updateSearch({ job: prev.key });
        }}
        onNext={() => {
          const next = navJobs[shownJobIndex + 1];
          if (next) updateSearch({ job: next.key });
        }}
        onSetFlag={handleSetFlag}
        onPurge={(keys) => setPurgeKeys(keys)}
        onExcludeCompany={handleExcludeCompany}
        onExcludePosting={handleExcludePosting}
        onExcludeText={handleExcludeText}
        onCustomRule={handleCustomRule}
        onIncludeAgain={handleIncludeAgain}
        onOpenEdit={(job) => setEditingJob(job)}
        onOpenCvFolder={handleOpenCvFolder}
        onPrepareCandidatura={async (key) => {
          try {
            await openCandidaturaMutation.mutateAsync(key);
            showToast(copy.detail.toast_candidatura_opened);
          } catch (error) {
            showToast(launcherErrorMessage(error, copy.actions.toast_error), undefined, 'error');
          }
        }}
        onCopyCommand={async (key) => {
          try {
            const prompt = await queryClient.fetchQuery({
              queryKey: ['lavoro', 'candidatura-prompt', key],
              queryFn: () => lavoroClient.candidaturaPrompt.query({ key }),
              staleTime: 0,
            });
            await navigator.clipboard.writeText(prompt);
            showToast(copy.detail.toast_command_copied);
          } catch {
            showToast(copy.detail.toast_command_failed, undefined, 'error');
          }
        }}
        onRefetchDescription={
          lavoroState?.status === 'ready' && shownJob && lavoroState.descriptionSources.includes(shownJob.site)
            ? async (key) => {
                await refetchDescriptionMutation.mutateAsync(key);
              }
            : undefined
        }
        llmAvailable={readyState?.llmAvailable ?? true}
        applicationPanel={
          shownJob?.application ? (
            <ApplicationPanel
              key={shownJob.key}
              job={shownJob}
              now={now}
              onJobChange={handleUpdateJob}
              onUnapply={async (key) => {
                await handleSetFlag([key], 'applied', false, copy.actions.toast_unapplied, copy.actions.toast_applied);
              }}
              onToast={(msg) => showToast(msg, undefined, 'error')}
            />
          ) : undefined
        }
      />

      <ImportDialog
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        onRead={handleImportRead}
        onSave={handleImportSave}
        onOpenDetail={openDetail}
      />

      <EditPostingDialog
        job={editingJob}
        open={editingJob !== null}
        onOpenChange={(open) => {
          if (!open) setEditingJob(null);
        }}
        onSave={handleEditSave}
      />

      <ProvaDialog open={showProvaModal} onOpenChange={setShowProvaModal} state={lavoroState} />

      <GroupConfirmDialog
        groupAction={groupConfirm}
        onClose={() => setGroupConfirm(null)}
        onConfirm={async () => {
          if (!groupConfirm) return;
          const { action, keys } = groupConfirm;
          setGroupConfirm(null);
          if (action === 'archive') {
            await handleSetFlag(
              keys,
              'archived',
              true,
              copy.actions.toast_archived(keys.length),
              copy.actions.toast_restored(keys.length),
            );
          } else {
            await handleSetFlag(
              keys,
              'archived',
              false,
              copy.actions.toast_restored(keys.length),
              copy.actions.toast_archived(keys.length),
            );
          }
        }}
      />

      <PurgeConfirmDialog
        purgeKeys={purgeKeys}
        onClose={() => setPurgeKeys([])}
        onConfirm={handlePurge}
        previewJobs={purgeJobsList}
      />
    </>
  );
}
