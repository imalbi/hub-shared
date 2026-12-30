import type * as React from 'react';
import { useNavigate, useSearch } from '../../apps/web/src/lib/zone-search.ts';
import type { LavoroFilters } from './filters.ts';
import { highlightTerms, type AdvancedSearch } from './search.ts';
import { annunciSearchSchema, isValidWorkMode, type ValidWorkMode } from './ui-common.tsx';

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

/** URL search parameters, derived filters and URL update helpers for the Ricerca page. */
export function useLavoroUrlState(listRef: React.RefObject<HTMLDivElement | null>) {
  const navigate = useNavigate();
  const rawSearch = useSearch({ strict: false });
  const searchParams = annunciSearchSchema.parse(rawSearch);

  // URL state - completely typed, zero casts
  const currentSegment = searchParams.segment;
  const searchQuery = searchParams.q;
  const isGlobe = searchParams.globe === '1';
  const sortOption = searchParams.sort;
  const openPostingKey = searchParams.job;
  const ruleParam = searchParams.rule;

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

  const highlightTermsList = highlightTerms(searchQuery, advancedSearch);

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

  return {
    currentSegment,
    searchQuery,
    isGlobe,
    sortOption,
    openPostingKey,
    ruleParam,
    advMode,
    advWholeWords,
    advTitle,
    advCompany,
    advDesc,
    advLoc,
    advancedSearch,
    firstSeenPreset,
    minScoreParam,
    workModesParam,
    sourcesParam,
    categoriesParam,
    locationsParam,
    companiesParam,
    postingState,
    highlightTermsList,
    hasActiveFilters,
    activeFiltersCount,
    updateSearch,
    handleResetFilters,
  };
}
