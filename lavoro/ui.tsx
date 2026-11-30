import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import * as React from 'react';
import { Binoculars as BinocularsIcon } from '@phosphor-icons/react';
import { createModuleClient } from '../../apps/web/src/lib/module-client.ts';
import type { ModuleActivity, ModuleUI, TodayDay, TodayLine } from '../../apps/web/src/lib/module-ui.ts';
import { copy } from './copy.ts';
import { lavoroApplications, lavoroPostings } from './ui-records.ts';
import { useLavoroCalendarItems } from './ui-calendar.ts';
import { LavoroWidget, useLavoroSummary } from './ui-widget.tsx';
import { todayParts } from './today.ts';
import type definition from './server.ts';
import { useMailTodos } from './ui-mail-todos.tsx';
import type { LavoroState } from './server.ts';

const Page = React.lazy(() => import('./ui-page.tsx'));

function RicercaZonePage() {
  return (
    <React.Suspense fallback={<LoadingSkeleton variant="centered" label={copy.widget.loading} />}>
      <Page />
    </React.Suspense>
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

/** The state the shell's activity hooks follow; the page keeps its own subscription. */
function useLavoroState() {
  const client = React.useMemo(() => createModuleClient<typeof definition>('lavoro'), []);
  const [state, setState] = React.useState<LavoroState | null>(null);
  React.useEffect(() => {
    client.state.query().then(setState, () => {});
    const sub = client.onState.subscribe(undefined, { onData: setState });
    return () => sub.unsubscribe();
  }, [client]);
  return state;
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

export default {
  name: 'lavoro',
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
    page: RicercaZonePage,
    fill: true,
    ownTabs: true,
  },
} satisfies ModuleUI;
