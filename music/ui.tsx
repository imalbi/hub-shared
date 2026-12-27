import { lazy } from 'react';
import type { ModuleUI } from '../../apps/web/src/lib/module-ui.ts';
import { ForYouWidget } from './listen.tsx';
import { UpcomingTracks } from './upcoming.tsx';

const MusicPage = lazy(() => import('./page.tsx').then((mod) => ({ default: mod.MusicPage })));
export default {
  name: 'music',
  // The library only: the queue and volume are live, search results are not the owner's.
  keeps: { playlists: true, playlist: true, favorites: true, history: true, recent: true, suggestions: true },
  widgets: [{ id: 'music-for-you', label: () => 'Per te', sizes: ['large', 'full'], component: ForYouWidget }],
  mediaUpcoming: UpcomingTracks,
  copy: { title: 'Musica' },
  sections: [{ zone: 'media', id: 'media', label: () => 'Media', component: MusicPage, fill: true, float: true }],
} satisfies ModuleUI;
