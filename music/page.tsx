import { useHotkey } from '@tanstack/react-hotkeys';
import { shortcutGroups } from '../../apps/web/src/lib/shortcut-groups.ts';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { LiquidTabs } from '../../apps/web/src/components/ui/liquid-tabs.tsx';
import { PcOffNote } from '../../apps/web/src/components/pc-off-note.tsx';
import { AnimatedRows } from '../../apps/web/src/components/animated-list.tsx';
import { FadeImage } from '../../apps/web/src/components/fade-image.tsx';
import { useNarrow } from '../../apps/web/src/lib/use-narrow.ts';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSubscription } from '@trpc/tanstack-react-query';
import { SearchInput } from '@/components/ui/search-input.tsx';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { useMedia } from '../../apps/web/src/modules/media/media-provider.tsx';
import { ArtistView } from './artist.tsx';
import { Listen } from './listen.tsx';
import { pillQuiet, playbackErrorText, type SongItem, useDesktopOffline } from './parts.tsx';
import { isPeerOfflineError } from '../../apps/web/src/lib/peer-error.ts';
import { LocalPlaylist, PlaylistList } from './playlists.tsx';
import { MusicPlayer } from './player.tsx';
import { PhoneMiniPlayer } from './player-phone.tsx';
import { SearchResults, type SearchType } from './search.tsx';
import { SongRow, usePrepareSongs } from './songs.tsx';

type Library = 'listen' | 'favorites' | 'history';

/** Favourites and history are the same list of saved songs (Ricerca.dc, note n1): one title each, no search. */
function SavedSongs({
  kind,
  onPlay,
  onArtist,
  narrow = false,
}: {
  kind: 'favorites' | 'history';
  onPlay: (id: string) => void;
  onArtist: (id: string) => void;
  narrow?: boolean;
}) {
  const trpc = useMusicTRPC();
  // Only the open list needs its query: the other half of SavedSongs would fetch on every mount.
  const favorites = useQuery(
    trpc.favorites.queryOptions(undefined, { enabled: kind === 'favorites', meta: { inlineError: true } }),
  );
  // Listening adds rows on the server with no push.
  const history = useQuery(
    trpc.history.queryOptions(undefined, { enabled: kind === 'history', staleTime: 0, meta: { inlineError: true } }),
  );
  const saved = kind === 'favorites' ? favorites : history;
  const rows = saved.data;
  const label = kind === 'favorites' ? m.music_favorites() : m.music_history();
  const songs = (rows ?? []).map((row) => ({
    key: kind === 'history' && 'playedAt' in row ? `${row.id}-${row.playedAt}` : row.id,
    song: {
      id: row.id,
      title: row.title,
      artists: row.artist ? [{ name: row.artist }] : [],
      cover: `/m/music/cover/${encodeURIComponent(row.id)}`,
    } satisfies SongItem,
  }));
  usePrepareSongs(songs.map((entry) => entry.song.id));
  return (
    <section aria-label={label} className={narrow ? 'flex flex-col gap-xs' : 'flex min-h-0 flex-1 flex-col gap-md'}>
      <h2 className={narrow ? 'text-title' : 'text-heading'}>{label}</h2>
      {saved.isPending && (
        <LoadingSkeleton
          label={m.music_loading()}
          rows={narrow ? 5 : 3}
          variant={narrow ? 'list' : 'rows'}
          leading={narrow ? 'icon' : 'none'}
        />
      )}
      {saved.isError && <output>{playbackErrorText(saved.error, m.music_player_error())}</output>}
      {rows?.length === 0 && (
        <EmptyState scene="music" title={kind === 'favorites' ? m.music_favorites_empty() : m.music_history_empty()} />
      )}
      <ul
        className={
          narrow
            ? 'flex flex-col'
            : '-mr-lg min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xl pb-dock-clear-player [scrollbar-gutter:stable]'
        }
      >
        <AnimatedRows>
          {songs.map(({ key, song }) => (
            <SongRow key={key} song={song} onPlay={onPlay} onArtist={onArtist} lazy narrow={narrow} />
          ))}
        </AnimatedRows>
      </ul>
    </section>
  );
}

/**
 * Space plays or pauses, except where it already means something: a field, a button, a slider, a link or a dialog.
 * A component of its own so the media ticks re-render only it, not the whole page.
 */
function SpaceToggle() {
  const media = useMedia();
  useHotkey(
    'Space',
    (event) => {
      if (
        event.target instanceof Element &&
        event.target.closest('input, textarea, select, button, a, [role=slider], [role=dialog], [contenteditable]')
      )
        return;
      // Held down it still must not scroll the page, and toggles only once.
      event.preventDefault();
      if (!event.repeat) media.playPause.mutate();
    },
    { meta: { name: m.music_shortcut_play(), group: shortcutGroups.page() } },
  );
  return null;
}

/** The current cover, blurred and dimmed, behind the page; it clips itself because the surface does not (`float`). */
function CoverBackdrop() {
  const { art } = useMedia();
  if (!art) return null;
  return (
    <div aria-hidden data-music-backdrop className="pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
      <FadeImage src={art.dataUrl} alt="" opacity={0.1} className="size-full scale-125 object-cover blur-art" />
    </div>
  );
}

/**
 * The Musica page (alternative C, "libreria a lato"): the library column (search, Ascolta, Preferiti, Cronologia,
 * playlists) beside one content view, and the player floating over the surface's bottom edge
 * (`float` tab: the surface does not clip it). The view is local state: the artist page opens
 * over whatever was showing and "Torna indietro" returns to it.
 */
export function MusicPage() {
  const narrow = useNarrow();
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const media = useMedia();
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [searchType, setSearchType] = useState<SearchType>('songs');
  const [library, setLibrary] = useState<Library>('listen');
  const [playlistId, setPlaylistId] = useState<number | null>(null);
  const [artistId, setArtistId] = useState<string | null>(null);
  const desktopOffline = useDesktopOffline();
  const queueSub = useSubscription(trpc.onQueue.subscriptionOptions(undefined, { enabled: !desktopOffline }));
  const pcOffline = desktopOffline || isPeerOfflineError(queueSub.error);
  const queue = pcOffline ? undefined : queueSub.data;
  const play = useMutation(
    trpc.play.mutationOptions({
      meta: { inlineError: true },
      // A play can start the player service afresh, at mpv's own default volume.
      onSuccess: () => client.invalidateQueries({ queryKey: trpc.state.queryKey() }),
    }),
  );
  const onPlay = (id: string) => play.mutate({ id });

  // A library entry or a playlist leaves the search and the artist page.
  const open = (next: Library, id: number | null = null) => {
    setText('');
    setQuery('');
    setArtistId(null);
    setLibrary(next);
    setPlaylistId(id);
  };
  const current = playlistId === null && !query.trim() && !artistId ? library : null;
  const entries: [Library, string][] = [
    ['listen', m.music_listen()],
    ['favorites', m.music_favorites()],
    ['history', m.music_history()],
  ];

  let content;
  if (artistId)
    content = (
      <ArtistView
        id={artistId}
        onBack={() => setArtistId(null)}
        onPlay={onPlay}
        onArtist={setArtistId}
        narrow={narrow}
      />
    );
  else if (query.trim())
    content = (
      <SearchResults
        query={query}
        type={searchType}
        onType={setSearchType}
        onPlay={onPlay}
        onArtist={setArtistId}
        narrow={narrow}
      />
    );
  else if (playlistId !== null)
    content = <LocalPlaylist id={playlistId} onBack={() => open(library)} onPlaySong={onPlay} narrow={narrow} />;
  else if (library === 'listen')
    content = (
      <Listen
        queue={queue}
        queueError={queueSub.error}
        pcOffline={pcOffline}
        narrow={narrow}
        onPlay={onPlay}
        onArtist={setArtistId}
      />
    );
  else if (narrow && library === 'favorites')
    content = (
      <div className="flex flex-col gap-lg">
        <PlaylistList selected={playlistId} onSelect={(id) => open('favorites', id)} narrow />
        <SavedSongs kind="favorites" onPlay={onPlay} onArtist={setArtistId} narrow />
      </div>
    );
  else content = <SavedSongs kind={library} onPlay={onPlay} onArtist={setArtistId} narrow={narrow} />;

  if (narrow) {
    if (pcOffline) {
      return (
        <div className="flex flex-1 flex-col items-center justify-center pb-phone-clear">
          <PcOffNote />
        </div>
      );
    }
    const searching = Boolean(query.trim());
    const hasTrack = Boolean(media.state?.title || queue?.current);
    const showMini = hasTrack && current !== 'listen';
    return (
      <>
        <div className="flex shrink-0 flex-col gap-xs pt-xs pb-xs">
          <SearchInput
            aria-label={m.music_search()}
            placeholder={m.music_search()}
            clearLabel={m.music_clear()}
            shortcut={null}
            value={text}
            onValueChange={setText}
            onSearch={setQuery}
          />
          {!searching && (
            <LiquidTabs
              label={m.music_library()}
              size="md"
              block
              value={current ?? library}
              onValueChange={(value) => {
                if (value === 'listen' || value === 'favorites' || value === 'history') open(value);
              }}
              tabs={entries.map(([id, label]) => ({ value: id, label }))}
            />
          )}
        </div>
        <div
          data-music-scroller
          className="-mx-md flex min-h-0 flex-1 flex-col gap-md overflow-y-auto overscroll-contain px-md pt-xs pb-phone-clear"
        >
          {play.isError && <output>{playbackErrorText(play.error, m.music_player_error())}</output>}
          {content}
          {showMini && <div aria-hidden="true" className="h-3xl shrink-0" />}
        </div>
        {showMini && <PhoneMiniPlayer queue={queue} />}
      </>
    );
  }

  return (
    <>
      <SpaceToggle />
      <CoverBackdrop />
      <div className="relative flex min-h-0 flex-1 gap-xl">
        <div
          style={{ width: 'clamp(10rem, 22vw, 21rem)' }}
          className="flex shrink-0 flex-col gap-lg border-r border-dashed border-border pr-lg"
        >
          <SearchInput
            aria-label={m.music_search()}
            placeholder={m.music_search()}
            clearLabel={m.music_clear()}
            shortcut={null}
            value={text}
            onValueChange={setText}
            onSearch={setQuery}
          />
          <nav aria-label={m.music_library()} className="flex flex-col gap-2xs">
            {entries.map(([id, label]) => (
              <button
                // raw-button: a row of the library menu
                key={id}
                type="button"
                aria-current={current === id ? 'page' : undefined}
                className={`${pillQuiet} w-full justify-start text-body ${current === id ? 'bg-muted' : ''}`}
                onClick={() => open(id)}
              >
                {label}
              </button>
            ))}
          </nav>
          <PlaylistList selected={playlistId} onSelect={(id) => open(library, id)} />
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-md">
          {play.isError && <output>{playbackErrorText(play.error, m.music_player_error())}</output>}
          {content}
        </div>
      </div>
      <MusicPlayer queue={queue} pcOffline={pcOffline} onArtist={setArtistId} />
    </>
  );
}
