import { lazy, Suspense } from 'react';
import { Binoculars as BinocularsIcon } from '@phosphor-icons/react';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { PageSurface } from '../../apps/web/src/shell/page-surface.tsx';
import type { ModuleActivity, ModuleUI, TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { copy } from './copy.ts';
import { lavoroApplications, lavoroPostings } from './ui-records.ts';
import { useLavoroCalendarItems } from './ui-calendar.ts';
import { LavoroWidget, useLavoroSummary } from './ui-widget.tsx';
import { todayParts } from './today.ts';
import { useMailTodos } from './ui-mail-todos.tsx';
import { useLavoroState } from './use-lavoro-state.ts';

const Page = lazy(() => import('./ui-page.tsx'));

// The shell's own fallback is a bare surface, which reads as "nothing here" while the page code arrives.
function LazyPage() {
  const loading = (
    <PageSurface fill>
      <LoadingSkeleton variant="list" rows={8} trailing="pill" label={copy.widget.loading} className="p-lg" />
    </PageSurface>
  );
  return (
    <Suspense fallback={loading}>
      <Page />
    </Suspense>
  );
}

/** Oggi's Lavoro lines (step 66): fed by `lavoro.summary` with live `onState` invalidation, no polling interval. */
function useLavoroToday(day: TodayDay): TodayLine[] | null {
  const { summary } = useLavoroSummary();
  const data = summary.data;
  if (!data) return null;
  const parts = todayParts(data.reviewToday, data.interviewsThisWeek);
  if (day !== 'today' || !parts.length) return null;
  return parts.map((part) => ({ id: `lavoro-${part.href}`, chip: copy.today.chip, text: part.text, href: part.href }));
}

function useCollectionActivity(): ModuleActivity | null {
  const state = useLavoroState();
  if (state?.status !== 'ready' || !state.collection) return null;
  const { kind, searchesDone, searchesTotal } = state.collection;
  return {
    id: 'collection',
    jobAction: kind === 'prova' ? 'lavoro.prova' : 'lavoro.raccogli',
    label: kind === 'prova' ? copy.activity.prova : copy.activity.collect,
    detail: copy.activity.searches(Math.min(searchesDone, searchesTotal), searchesTotal),
    progress: searchesTotal > 0 ? Math.min(1, searchesDone / searchesTotal) : undefined,
    href: '/desk/system?tab=jobs',
  };
}

function usePareriActivity(): ModuleActivity | null {
  const state = useLavoroState();
  if (state?.status !== 'ready' || !state.pareri?.running) return null;
  const { done, remaining } = state.pareri;
  return {
    id: 'pareri',
    jobAction: 'lavoro.pareri',
    label: copy.activity.pareri,
    detail: copy.pareri.running(done, done + remaining),
    progress: done + remaining > 0 ? done / (done + remaining) : undefined,
    href: '/desk/system?tab=jobs',
  };
}

// A candidature carries notes and what was read from its mail: an answer holding one is not written to the device.
function withoutCandidature(row: unknown) {
  return typeof row === 'object' && row !== null && !('application' in row && row.application !== null);
}
function postingPages(data: unknown) {
  if (typeof data !== 'object' || data === null || !('pages' in data) || !Array.isArray(data.pages)) return false;
  return data.pages.every(
    (page: unknown) =>
      typeof page === 'object' &&
      page !== null &&
      'rows' in page &&
      Array.isArray(page.rows) &&
      page.rows.every(withoutCandidature),
  );
}
const postingDetail = (data: unknown) =>
  typeof data === 'object' && data !== null && 'job' in data && withoutCandidature(data.job);

export default {
  name: 'lavoro',
  keeps: {
    'list.page': postingPages,
    'list.detail': postingDetail,
    'list.counts': true,
    summary: true,
  },
  activities: [useCollectionActivity, usePareriActivity],
  calendarItems: useLavoroCalendarItems,
  // Built-in modules come before private ones in `moduleUIs`, so step 38's post-it notes will stay above "Da fare".
  todayItems: [useLavoroToday, useMailTodos],
  records: [lavoroPostings, lavoroApplications],
  widgets: [
    { id: 'lavoro', label: () => copy.widget.title, sizes: ['small', 'medium', 'large'], component: LavoroWidget },
  ],
  copy: { title: copy.zone_title },
  zone: {
    id: 'ricerca',
    label: () => copy.zone_title,
    icon: BinocularsIcon,
    page: LazyPage,
    fill: true,
    ownTabs: true,
  },
} satisfies ModuleUI;
