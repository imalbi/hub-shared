import { lazy } from 'react';
import type { ModuleUI } from '../../apps/web/src/lib/module-ui.ts';
import { m } from './copy.ts';
import { useSitesAvailable, useSitesPending, SitesWidget } from './sites.tsx';

const SitesSection = lazy(() => import('./page.tsx').then((mod) => ({ default: mod.SitesSection })));
const SitesPendingPage = lazy(() => import('./page.tsx').then((mod) => ({ default: mod.SitesPendingPage })));
export default {
  name: 'sites',
  copy: { title: m.sites_title() },
  useAvailable: useSitesAvailable,
  usePending: useSitesPending,
  pendingPage: SitesPendingPage,
  sections: [{ zone: 'work', id: 'siti', label: m.sites_title, component: SitesSection }],
  widgets: [{ id: 'sites', label: m.sites_title, sizes: ['small', 'medium'], component: SitesWidget }],
} satisfies ModuleUI;
