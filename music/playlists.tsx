import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CaretLeftIcon,
  CaretRightIcon,
  MusicNotesIcon,
  PencilSimpleIcon,
  PlayIcon,
  PlusIcon,
  XIcon,
} from '@phosphor-icons/react';
import { Popover } from '@/components/ui/popover.tsx';
import { Input } from '@/components/ui/input.tsx';
import { HoldButton } from '@/components/hold-button.tsx';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { CoverTile, Duration, PlaylistCover, PlaylistMosaic, playbackErrorText } from './parts.tsx';
import { NewPlaylist } from './add-to-playlist.tsx';
import { SongRow, usePrepareSongs } from './songs.tsx';
import { Button, IconButton } from '@/components/ui/button.tsx';

/** The library column's playlist list: the header with the create popover, then one row per playlist. */
export function PlaylistList({
  selected,
  onSelect,
  narrow = false,
}: {
  selected: number | null;
  onSelect: (id: number) => void;
  narrow?: boolean;
}) {
  const trpc = useMusicTRPC();
  const lists = useQuery(trpc.playlists.queryOptions(undefined, { meta: { inlineError: true } }));
  if (narrow) {
    return (
      <section aria-label={m.music_playlists()} className="flex flex-col gap-xs">
        <h2 className="text-title">{m.music_playlists()}</h2>
        {lists.isPending ? (
          <LoadingSkeleton label={m.music_playlists_loading()} rows={4} />
        ) : (
          <>
            {lists.isError && <output>{m.music_playlist_error()}</output>}
            {lists.data?.length === 0 && (
              <EmptyState
                variant="compact"
                icon={<MusicNotesIcon className="size-icon-lg" aria-hidden="true" />}
                title={m.music_playlist_empty()}
              />
            )}
            <ul className="flex flex-col">
              {lists.data?.map((list) => (
                <li key={list.id} className="border-t border-dashed border-border first:border-t-0">
                  <button
                    type="button"
                    className="flex min-h-touch w-full items-center gap-sm py-xs text-left text-body focus-visible:outline-2 focus-visible:outline-ring"
                    onClick={() => onSelect(list.id)}
                  >
                    <PlaylistMosaic covers={list.covers} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate">{list.name}</span>
                      <span className="truncate text-caption text-muted-foreground">
                        {m.music_playlist_count({ count: list.count })}
                      </span>
                    </span>
                    <CaretRightIcon className="size-icon shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    );
  }
  return (
    <section aria-label={m.music_playlists()} className="flex min-h-0 flex-1 flex-col gap-xs">
      <div className="flex items-center gap-xs pl-md">
        <h2 className="flex-1 text-label text-muted-foreground">{m.music_playlists()}</h2>
        <Popover
          label={m.music_playlist_new()}
          align="start"
          trigger={
            <IconButton className="text-foreground!" label={m.music_playlist_create()}>
              <PlusIcon aria-hidden="true" />
            </IconButton>
          }
        >
          {({ close }) => (
            <NewPlaylist
              onCreated={(id) => {
                close();
                onSelect(id);
              }}
            />
          )}
        </Popover>
      </div>
      {lists.isPending ? (
        <LoadingSkeleton label={m.music_playlists_loading()} rows={4} />
      ) : (
        <>
          {lists.data?.length === 0 && (
            <EmptyState
              variant="compact"
              icon={<MusicNotesIcon className="size-icon-lg" aria-hidden="true" />}
              title={m.music_playlist_empty()}
            />
          )}
          <ul className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xs pb-dock-clear-player [scrollbar-gutter:stable]">
            {lists.data?.map((list) => (
              <li key={list.id}>
                <button
                  // raw-button: whole list row
                  type="button"
                  aria-current={selected === list.id ? 'page' : undefined}
                  className={`flex w-full items-center gap-sm rounded-full p-2xs pr-md text-left text-body focus-visible:outline-2 focus-visible:outline-ring ${selected === list.id ? 'bg-muted' : 'hover:bg-muted'}`}
                  onClick={() => onSelect(list.id)}
                >
                  <PlaylistMosaic covers={list.covers} />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate">{list.name}</span>
                    <span className="truncate text-caption text-muted-foreground">
                      {m.music_playlist_count({ count: list.count })}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

export function LocalPlaylist({
  id,
  onBack,
  onPlaySong,
  narrow = false,
}: {
  id: number;
  onBack: () => void;
  onPlaySong: (id: string) => void;
  narrow?: boolean;
}) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const list = useQuery(trpc.playlist.queryOptions({ id }, { meta: { inlineError: true } }));
  // The list rows show the count and the first covers, so they follow every change too.
  const refresh = () =>
    Promise.all([
      client.invalidateQueries({ queryKey: trpc.playlist.queryKey({ id }) }),
      client.invalidateQueries({ queryKey: trpc.playlists.queryKey() }),
    ]);
  const move = useMutation(trpc.movePlaylistSong.mutationOptions({ meta: { inlineError: true }, onSuccess: refresh }));
  const remove = useMutation(
    trpc.removePlaylistSong.mutationOptions({ meta: { inlineError: true }, onSuccess: refresh }),
  );
  const rename = useMutation(
    trpc.renamePlaylist.mutationOptions({
      meta: { inlineError: true },
      onSuccess: () => {
        void refresh();
        void client.invalidateQueries({ queryKey: trpc.playlists.queryKey() });
        setEditing(false);
      },
    }),
  );
  const del = useMutation(trpc.deletePlaylist.mutationOptions({ meta: { inlineError: true } }));
  const play = useMutation(trpc.playPlaylist.mutationOptions({ meta: { inlineError: true } }));
  const [editing, setEditing] = React.useState(false);
  const field = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (editing) field.current?.focus();
  }, [editing]);
  const [name, setName] = React.useState('');
  const songs = list.data?.songs ?? [];
  usePrepareSongs(songs.map((song) => song.id));
  function saveName() {
    if (!name.trim() || name.trim() === list.data?.name) {
      setEditing(false);
      return;
    }
    if (!rename.isPending) rename.mutate({ id, name: name.trim() });
  }
  if (narrow) {
    return (
      <section aria-label={list.data?.name} className="flex flex-col gap-md">
        <Button variant="outline" className="self-start" onClick={onBack}>
          <CaretLeftIcon aria-hidden="true" />
          {m.music_playlist_back()}
        </Button>
        <div className="flex items-center gap-md">
          <PlaylistMosaic
            covers={songs.flatMap((song) => (song.cover ? [song.cover] : [])).slice(0, 4)}
            className="size-3xl rounded-lg"
          />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-title">{list.data?.name}</h2>
            <p className="text-caption text-muted-foreground">{m.music_playlist_count({ count: songs.length })}</p>
          </div>
        </div>
        <Button className="self-start" disabled={!songs.length || play.isPending} onClick={() => play.mutate({ id })}>
          <PlayIcon aria-hidden="true" weight="fill" />
          {m.music_playlist_play()}
        </Button>
        {list.data && songs.length === 0 && <EmptyState scene="music" title={m.music_playlist_no_songs()} />}
        <ol className="flex flex-col">
          {songs.map((song, index) => (
            <li
              key={song.itemId}
              className="relative flex min-h-touch items-center gap-sm border-t border-dashed border-border py-xs first:border-t-0"
            >
              <span className="w-md text-label text-muted-foreground tabular-nums">{index + 1}</span>
              <CoverTile src={song.cover} />
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  aria-label={m.music_play({ title: song.title })}
                  className="block max-w-full truncate text-left text-body after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => onPlaySong(song.id)}
                >
                  {song.title}
                </button>
                <p className="truncate text-caption text-muted-foreground">{song.artist}</p>
              </div>
              <Duration seconds={song.seconds} />
            </li>
          ))}
        </ol>
        {(list.isError || play.isError) && <output>{playbackErrorText(play.error, m.music_playlist_error())}</output>}
      </section>
    );
  }
  return (
    <section aria-label={list.data?.name} className="flex min-h-0 flex-1 flex-col gap-lg">
      <Button variant="outline" className="self-start" onClick={onBack}>
        <CaretLeftIcon aria-hidden="true" />
        {m.music_playlist_back()}
      </Button>
      <form
        className="flex flex-wrap items-center gap-lg"
        onSubmit={(event) => {
          event.preventDefault();
          saveName();
        }}
      >
        <PlaylistMosaic
          covers={songs.flatMap((song) => (song.cover ? [song.cover] : [])).slice(0, 4)}
          className="size-4xl rounded-xl"
        />
        <div className="flex min-w-0 flex-1 items-center gap-xs">
          {editing ? (
            <Input
              className="w-full max-w-xs"
              aria-label={m.music_playlist_name()}
              error={rename.isError ? m.music_playlist_error() : undefined}
              onBlur={saveName}
              value={name}
              onValueChange={setName}
              ref={field}
              onKeyDown={(event) => event.key === 'Escape' && setEditing(false)}
            />
          ) : (
            <h2 className="truncate text-heading">{list.data?.name}</h2>
          )}
          {!editing && (
            <IconButton
              className="text-foreground!"
              label={m.music_playlist_rename()}
              onClick={() => {
                rename.reset();
                setName(list.data?.name ?? '');
                setEditing(true);
              }}
            >
              <PencilSimpleIcon aria-hidden="true" />
            </IconButton>
          )}
        </div>
        <Button disabled={!songs.length || play.isPending} onClick={() => play.mutate({ id })}>
          <PlayIcon aria-hidden="true" weight="fill" />
          {m.music_playlist_play()}
        </Button>
        <HoldButton
          label={m.music_playlist_delete()}
          idle={m.music_playlist_delete_idle()}
          done={m.music_playlist_deleted()}
          outline
          onConfirm={async () => {
            await del.mutateAsync({ id, confirmed: true });
            await client.invalidateQueries({ queryKey: trpc.playlists.queryKey() });
            onBack();
          }}
        />
      </form>
      {list.data && songs.length === 0 && <EmptyState scene="music" title={m.music_playlist_no_songs()} />}
      <ol className="-mr-lg min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xl pb-dock-clear-player [scrollbar-gutter:stable]">
        {songs.map((song, index) => (
          <li
            key={song.itemId}
            className="relative flex items-center gap-md border-t border-dashed border-border py-xs"
          >
            <span className="w-md text-label text-muted-foreground tabular-nums">{index + 1}</span>
            <CoverTile src={song.cover} />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                aria-label={m.music_play({ title: song.title })}
                className="block max-w-full truncate text-left text-body after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => onPlaySong(song.id)}
              >
                {song.title}
              </button>
              <p className="truncate text-caption text-muted-foreground">{song.artist}</p>
            </div>
            <Duration seconds={song.seconds} />
            <div className="relative z-10 flex">
              <IconButton
                className="text-foreground!"
                label={m.music_playlist_move_up({ title: song.title })}
                disabled={index === 0 || move.isPending}
                onClick={() => {
                  const target = songs[index - 1];
                  if (target) move.mutate({ playlistId: id, itemId: song.itemId, toItemId: target.itemId });
                }}
              >
                <ArrowUpIcon aria-hidden="true" />
              </IconButton>
              <IconButton
                className="text-foreground!"
                label={m.music_playlist_move_down({ title: song.title })}
                disabled={index === songs.length - 1 || move.isPending}
                onClick={() => {
                  const target = songs[index + 1];
                  if (target) move.mutate({ playlistId: id, itemId: song.itemId, toItemId: target.itemId });
                }}
              >
                <ArrowDownIcon aria-hidden="true" />
              </IconButton>
              <IconButton
                className="text-foreground!"
                label={m.music_playlist_remove({ title: song.title })}
                disabled={remove.isPending}
                onClick={() => remove.mutate({ playlistId: id, itemId: song.itemId })}
              >
                <XIcon aria-hidden="true" />
              </IconButton>
            </div>
          </li>
        ))}
      </ol>
      {(list.isError || play.isError || rename.isError || remove.isError || move.isError) && (
        <output>{playbackErrorText(play.error, m.music_playlist_error())}</output>
      )}
    </section>
  );
}

/** Public playlists found by the search: the list of them, then one opened with its songs. */
export function PublicPlaylists({
  query,
  onPlaySong,
  onArtist,
  narrow = false,
}: {
  query: string;
  onPlaySong: (id: string) => void;
  onArtist: (id: string) => void;
  narrow?: boolean;
}) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const [id, setId] = React.useState<string | null>(null);
  const results = useQuery({
    ...trpc.searchPlaylists.queryOptions({ query }),
    enabled: !!query.trim(),
    retry: false,
    meta: { inlineError: true },
  });
  const list = useQuery({
    ...trpc.publicPlaylist.queryOptions({ id: id ?? '' }),
    enabled: id !== null,
    retry: false,
    meta: { inlineError: true },
  });
  const play = useMutation(trpc.playPublicPlaylist.mutationOptions({ meta: { inlineError: true } }));
  const save = useMutation(
    trpc.savePublicPlaylist.mutationOptions({
      meta: { inlineError: true },
      onSuccess: () => client.invalidateQueries({ queryKey: trpc.playlists.queryKey() }),
    }),
  );
  usePrepareSongs(id !== null ? (list.data?.songs ?? []).map((song) => song.id) : []);
  if (id === null)
    return (
      <>
        {results.isSuccess && results.data.length === 0 && <EmptyState scene="search" title={m.music_empty()} />}
        <ul
          className={
            narrow
              ? 'flex flex-col'
              : '-mr-lg min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xl pb-dock-clear-player [scrollbar-gutter:stable]'
          }
        >
          {results.isError && <output>{m.music_search_error()}</output>}
          {results.data?.map((item) => (
            <li key={item.id} className="border-t border-dashed border-border py-xs first:border-t-0">
              <button
                // raw-button: whole list row
                type="button"
                className="flex min-h-touch w-full items-center gap-md rounded-full text-left text-body focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => setId(item.id)}
              >
                <PlaylistCover />
                <span className="min-w-0 flex-1 truncate">{item.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </>
    );
  return (
    <section
      aria-label={list.data?.title}
      className={narrow ? 'flex flex-col gap-md' : 'flex min-h-0 flex-1 flex-col gap-lg'}
    >
      <div className="flex flex-wrap items-center gap-sm">
        <Button variant="outline" className="self-start" onClick={() => setId(null)}>
          <CaretLeftIcon aria-hidden="true" />
          {m.music_artist_back()}
        </Button>
        <h2 className="min-w-0 flex-1 truncate text-heading">{list.data?.title}</h2>
        <Button disabled={!list.data?.songs.length} onClick={() => play.mutate({ id })}>
          <PlayIcon aria-hidden="true" weight="fill" />
          {m.music_playlist_play()}
        </Button>
        {!narrow && (
          <Button variant="outline" disabled={!list.data || save.isPending} onClick={() => save.mutate({ id })}>
            {m.music_playlist_save()}
          </Button>
        )}
      </div>
      {list.data && list.data.songs.length === 0 && <EmptyState scene="music" title={m.music_playlist_no_songs()} />}
      <ul
        className={
          narrow
            ? 'flex flex-col'
            : '-mr-lg min-h-0 flex-1 overflow-y-auto overscroll-contain pr-xl pb-dock-clear-player [scrollbar-gutter:stable]'
        }
      >
        {list.data?.songs.map((song, index) => (
          <SongRow key={`${song.id}-${index}`} song={song} onPlay={onPlaySong} onArtist={onArtist} narrow={narrow} />
        ))}
      </ul>
      {(list.isError || play.isError || save.isError) && (
        <output>{playbackErrorText(play.error, m.music_playlist_error())}</output>
      )}
    </section>
  );
}
