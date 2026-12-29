import { Link } from '@tanstack/react-router';
import { Panel } from '../../apps/web/src/components/panel.tsx';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { MusicNotesIcon, QueueIcon } from '@phosphor-icons/react';
import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { AnimatedRows } from '../../apps/web/src/components/animated-list.tsx';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useMedia } from '../../apps/web/src/modules/media/media-provider.tsx';
import { m } from './copy.ts';
import { useMusicTRPC } from './use-music.ts';
import { CoverTile, playbackErrorText, type SongItem } from './parts.tsx';
import { PhoneNothingPlaying, PhonePlayerCard, PhonePlayerSkeleton } from './player-phone.tsx';
import { SongRow, usePrepareSongs } from './songs.tsx';
import { Button } from '../../apps/web/src/components/ui/button.tsx';

/** A square artwork tile used across the suggestion and recent rows on Ascolta. */
function ListenTile({
  label,
  title,
  subtitle,
  cover,
  fallbackOnError,
  onClick,
}: {
  label?: string;
  title: string;
  subtitle?: string;
  cover: string | null;
  fallbackOnError?: boolean;
  onClick: () => void;
}) {
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-label={label}
        className="flex w-full flex-col gap-xs text-left focus-visible:outline-2 focus-visible:outline-ring"
        onClick={onClick}
      >
        <CoverTile src={cover} className="aspect-square w-full rounded-lg" fallbackOnError={fallbackOnError} />
        <span className="truncate text-label">{title}</span>
        {subtitle && <span className="-mt-xs truncate text-caption text-muted-foreground">{subtitle}</span>}
      </button>
    </li>
  );
}

/** Ascolta (AltC): personalized suggestions from Hub when history exists, recent songs, and the radio queue with its skip and stop buttons. */
export function Listen({
  queue,
  queueError = null,
  pcOffline = false,
  narrow = false,
  onPlay,
  onArtist,
}: {
  queue: { current: SongItem | null; seed: { title: string } | null; upcoming: SongItem[]; errors: number } | undefined;
  /** Why the queue cannot be read: without it a failed read looked like endless loading. */
  queueError?: unknown;
  pcOffline?: boolean;
  narrow?: boolean;
  onPlay: (id: string) => void;
  onArtist: (id: string) => void;
}) {
  const trpc = useMusicTRPC();
  const media = useMedia();
  // Listening changes both on the server with no push.
  const suggested = useQuery(trpc.suggestions.queryOptions(undefined, { enabled: !narrow, staleTime: 0 }));
  const played = useQuery(trpc.recent.queryOptions(undefined, { staleTime: 0 }));
  const suggestions = suggested.data;
  const recent = played.data ?? [];
  const skip = useMutation(trpc.skip.mutationOptions({ meta: { inlineError: true } }));
  const stop = useMutation(trpc.stop.mutationOptions({ meta: { inlineError: true } }));
  const current = queue?.current;
  const again = suggestions?.again ?? [];
  const radios = suggestions?.radios ?? [];
  const similar = suggestions?.similar && suggestions.similar.artists.length > 0 ? suggestions.similar : null;
  const hasSuggestions = again.length > 0 || radios.length > 0 || similar !== null;
  const hasNarrowTrack = Boolean(media.state?.title || current);
  const visibleSongs = narrow
    ? hasNarrowTrack
      ? (queue?.upcoming ?? [])
      : recent
    : again.length > 0
      ? again
      : recent.length > 0
        ? recent
        : (queue?.upcoming ?? []);
  usePrepareSongs(visibleSongs.map((song) => song.id));
  if (narrow) {
    const hasTrack = Boolean(media.state?.title || current);
    if (queue === undefined && queueError)
      return <output>{playbackErrorText(queueError, m.music_player_error())}</output>;
    if (queue === undefined) {
      return (
        <div className="flex flex-col gap-md">
          <PhonePlayerSkeleton />
          <LoadingSkeleton label={m.music_loading()} variant="list" leading="icon" rows={5} />
        </div>
      );
    }
    if (!hasTrack) {
      return (
        <div className="flex flex-col gap-lg">
          <PhoneNothingPlaying />
          {recent.length > 0 && (
            <section aria-labelledby="music-recent" className="flex flex-col gap-md">
              <h2 id="music-recent" className="text-title">
                {m.music_recent()}
              </h2>
              <ul className="grid grid-cols-2 gap-md">
                {recent.slice(0, 4).map((song) => (
                  <ListenTile
                    key={song.id}
                    label={m.music_play({ title: song.title })}
                    title={song.title}
                    subtitle={song.artist || undefined}
                    cover={song.cover}
                    onClick={() => onPlay(song.id)}
                  />
                ))}
              </ul>
            </section>
          )}
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-md">
        <PhonePlayerCard queue={queue} pcOffline={pcOffline} onArtist={onArtist} />
        <section aria-label={m.music_next()} className="flex flex-col gap-xs">
          <div className="flex min-h-touch items-center gap-sm">
            <h2 className="flex-1 text-title">{m.music_next()}</h2>
            {current && (
              <Button variant="outline" onClick={() => stop.mutate()} disabled={stop.isPending}>
                {m.music_stop()}
              </Button>
            )}
          </div>
          {current && queue.seed && (
            <p className="truncate text-label text-muted-foreground">
              {m.music_radio_from({ title: queue.seed.title })}
            </p>
          )}
          {queue.errors === 3 && <output>{m.music_radio_error()}</output>}
          {stop.isError && <output>{playbackErrorText(stop.error, m.music_player_error())}</output>}
          {queue.upcoming.length === 0 ? (
            <EmptyState
              variant="inline"
              icon={<QueueIcon className="size-icon" aria-hidden />}
              title={m.music_queue_idle()}
            />
          ) : (
            <ul className="flex flex-col">
              <AnimatedRows>
                {queue.upcoming.map((song) => (
                  <SongRow key={song.id} song={song} onPlay={onPlay} onArtist={onArtist} lazy narrow />
                ))}
              </AnimatedRows>
            </ul>
          )}
        </section>
      </div>
    );
  }
  // The rows above the queue arrive later than the queue: drawn one by one they push "Prossimi" down the page.
  if (suggested.isPending || played.isPending) return <LoadingSkeleton label={m.music_loading()} rows={3} />;
  return (
    <div className="-mr-lg flex min-h-0 flex-1 flex-col gap-lg overflow-y-auto overscroll-contain pr-xl pb-dock-clear-player [scrollbar-gutter:stable]">
      {hasSuggestions && (
        <section aria-labelledby="music-for-you" className="flex shrink-0 flex-col gap-md">
          <h2 id="music-for-you" className="text-heading">
            {m.music_for_you()}
          </h2>
          {again.length > 0 && (
            <section aria-labelledby="music-again" className="flex flex-col gap-sm">
              <h3 id="music-again" className="text-title">
                {m.music_again()}
              </h3>
              <ul className="grid grid-cols-6 gap-md">
                {again.map((song) => (
                  <ListenTile
                    key={song.id}
                    label={m.music_play({ title: song.title })}
                    title={song.title}
                    subtitle={song.artist || undefined}
                    cover={song.cover}
                    onClick={() => onPlay(song.id)}
                  />
                ))}
              </ul>
            </section>
          )}
          {radios.length > 0 && (
            <section aria-labelledby="music-radios" className="flex flex-col gap-sm">
              <h3 id="music-radios" className="text-title">
                {m.music_radios()}
              </h3>
              <ul className="grid grid-cols-6 gap-md">
                {radios.map((radio) => (
                  <ListenTile
                    key={radio.artist}
                    label={m.music_radio_start({ artist: radio.artist })}
                    title={m.music_radio_artist({ artist: radio.artist })}
                    subtitle={radio.seed.title}
                    cover={radio.seed.cover}
                    onClick={() => onPlay(radio.seed.id)}
                  />
                ))}
              </ul>
            </section>
          )}
          {similar && (
            <section aria-labelledby="music-similar" className="flex flex-col gap-sm">
              <h3 id="music-similar" className="text-title">
                {m.music_similar_to({ artist: similar.of })}
              </h3>
              <ul className="grid grid-cols-6 gap-md">
                {similar.artists.map((artist) => (
                  <ListenTile
                    key={artist.id}
                    title={artist.name}
                    cover={artist.cover}
                    fallbackOnError
                    onClick={() => onArtist(artist.id)}
                  />
                ))}
              </ul>
            </section>
          )}
        </section>
      )}
      {recent.length > 0 && (
        <section aria-labelledby="music-recent" className="flex shrink-0 flex-col gap-md">
          <h2 id="music-recent" className="text-heading">
            {m.music_recent()}
          </h2>
          <ul className="grid grid-cols-5 gap-md">
            {recent.map((song) => (
              <ListenTile
                key={song.id}
                label={m.music_play({ title: song.title })}
                title={song.title}
                subtitle={song.artist || undefined}
                cover={song.cover}
                onClick={() => onPlay(song.id)}
              />
            ))}
          </ul>
        </section>
      )}
      <section aria-label={m.music_next()} className="flex min-h-0 flex-1 flex-col gap-sm">
        <div className="flex items-center gap-md">
          <h2 className="flex-1 text-heading">{m.music_next()}</h2>
          {queue?.current && queue.seed && (
            <p className="truncate text-label text-muted-foreground">
              {m.music_radio_from({ title: queue.seed.title })}
            </p>
          )}
          {queue?.current && (
            <>
              <Button variant="outline" onClick={() => skip.mutate()} disabled={skip.isPending}>
                {m.music_skip()}
              </Button>
              <Button variant="outline" onClick={() => stop.mutate()} disabled={stop.isPending}>
                {m.music_stop()}
              </Button>
            </>
          )}
        </div>
        {pcOffline ? (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-md py-xl">
            <EmptyState
              variant="inline"
              icon={<QueueIcon className="size-icon" aria-hidden />}
              title={m.music_pc_off()}
            />
          </div>
        ) : queue === undefined && queueError ? (
          <output>{playbackErrorText(queueError, m.music_player_error())}</output>
        ) : queue === undefined ? (
          <LoadingSkeleton label={m.music_loading()} rows={3} />
        ) : (
          queue.upcoming.length === 0 && (
            <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-md py-xl">
              <EmptyState
                variant="inline"
                icon={<QueueIcon className="size-icon" aria-hidden />}
                title={m.music_queue_idle()}
              />
              {current && (
                <Button variant="outline" className="whitespace-normal!" onClick={() => onPlay(current.id)}>
                  {m.music_radio_start({ artist: current.artists.map((artist) => artist.name).join(', ') })}
                </Button>
              )}
            </div>
          )
        )}
        {queue?.errors === 3 && <output>{m.music_radio_error()}</output>}
        {(skip.isError || stop.isError) && (
          <output>{playbackErrorText(skip.error ?? stop.error, m.music_player_error())}</output>
        )}
        <ul className="grid grid-cols-2 content-start gap-x-xl">
          <AnimatedRows>
            {queue?.upcoming.map((song) => (
              <SongRow key={song.id} song={song} onPlay={onPlay} onArtist={onArtist} lazy />
            ))}
          </AnimatedRows>
        </ul>
      </section>
    </div>
  );
}

/** The overview card shares suggestions with Ascolta and keeps the fixed four-row policy. */
export function ForYouWidget() {
  const trpc = useMusicTRPC();
  const suggestions = useQuery({
    ...trpc.suggestions.queryOptions(),
    staleTime: 0,
    retry: false,
    meta: { inlineError: true },
  });
  const play = useMutation(trpc.play.mutationOptions({ meta: { inlineError: true } }));
  const rows = [
    ...(suggestions.data?.again ?? []),
    ...(suggestions.data?.radios.map((radio) => ({
      ...radio.seed,
      title: m.music_radio_artist({ artist: radio.artist }),
    })) ?? []),
  ].slice(0, 4);
  return (
    <Panel
      title={m.music_for_you()}
      className="h-full min-h-0"
      action={<Link to="/desk/media">{m.music_open_media()}</Link>}
    >
      {suggestions.isLoading ? (
        <LoadingSkeleton label={m.music_artist_loading()} rows={4} />
      ) : suggestions.isError ? (
        <output className="text-body text-muted-foreground">{m.music_search_error()}</output>
      ) : rows.length === 0 ? (
        <EmptyState
          variant="compact"
          icon={<MusicNotesIcon className="size-icon-lg" aria-hidden />}
          title={m.music_for_you_empty()}
          className="m-auto"
        />
      ) : (
        <ul className="flex min-h-0 flex-col gap-xs">
          {rows.map((song, index) => (
            <li key={`${song.id}-${index}`} className="min-w-0">
              <button
                type="button"
                disabled={play.isPending}
                aria-label={m.music_play({ title: song.title })}
                className="flex w-full items-center gap-sm rounded-md p-2xs text-left hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => play.mutate({ id: song.id })}
              >
                <CoverTile src={song.cover} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-label">{song.title}</span>
                  <span className="truncate text-caption text-muted-foreground">{song.artist}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {play.isError && (
        <output className="text-caption text-muted-foreground">
          {playbackErrorText(play.error, m.music_player_error())}
        </output>
      )}
    </Panel>
  );
}
