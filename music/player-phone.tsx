import { useState } from 'react';
import { useSubscription } from '@trpc/tanstack-react-query';
import { HeadphonesIcon, MusicNoteIcon, SkipBackIcon, SkipForwardIcon, SpeakerHighIcon } from '@phosphor-icons/react';
import { LoadingSkeleton } from '../../apps/web/src/components/ui/loading-skeleton.tsx';
import { Popover } from '../../apps/web/src/components/ui/popover.tsx';
import { Slider } from '../../apps/web/src/components/ui/slider.tsx';
import { RegistryButton } from '../../apps/web/src/components/registry-button.tsx';
import { useTRPC } from '../../apps/web/src/lib/trpc.ts';
import { OutputSwitch } from '../../apps/web/src/modules/audio/output-switch.tsx';
import { Cover, PlaybackIcon } from '../../apps/web/src/modules/media/controls.tsx';
import { useMedia } from '../../apps/web/src/modules/media/media-provider.tsx';
import { time } from '../../apps/web/src/modules/media/player-bar.tsx';
import { m as pm } from '../../apps/web/src/paraglide/messages.js';
import { m } from './copy.ts';
import { Favorite } from './favorite.tsx';
import { Artists, type SongItem } from './parts.tsx';
import { useMusicVolume } from './volume.ts';
import { IconButton } from '../../apps/web/src/components/ui/button.tsx';

type PhoneQueue = { current: SongItem | null } | undefined;

function PhonePositionRow({ position, length }: { position: number; length: number }) {
  const media = useMedia();
  const [draft, setDraft] = useState<number | null>(null);
  const value = Math.min(length, draft ?? position);
  return (
    <div className="flex min-w-0 items-center gap-sm">
      <span className="text-caption text-muted-foreground tabular-nums">{time(value)}</span>
      <Slider
        label={pm.media_position()}
        min={0}
        max={length}
        value={value}
        format={time}
        thin
        disabled={media.disabled}
        onValueChange={([next]) => setDraft(next ?? null)}
        onValueCommit={([seconds]) => {
          if (seconds !== undefined) media.seek.mutate({ seconds }, { onSettled: () => setDraft(null) });
        }}
      />
      <span className="text-caption text-muted-foreground tabular-nums">{time(length)}</span>
    </div>
  );
}

function PhoneOutputButton() {
  const trpc = useTRPC();
  const audio = useSubscription(trpc.audio.onState.subscriptionOptions());
  const output = audio.data?.current?.label ?? pm.media_audio_none();
  return (
    <Popover
      label={pm.media_audio()}
      side="top"
      align="end"
      trigger={
        <IconButton label={m.music_output_label({ output })} className="text-foreground!">
          <HeadphonesIcon className="size-icon" aria-hidden="true" />
        </IconButton>
      }
    >
      <div className="flex flex-col gap-xs p-xs">
        <span className="text-label text-muted-foreground">{pm.media_audio_output()}</span>
        <OutputSwitch />
      </div>
    </Popover>
  );
}

function PhoneVolumeRow({ songId, pcOffline }: { songId: string | undefined; pcOffline: boolean }) {
  const { volume, set } = useMusicVolume(songId, pcOffline);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? volume ?? 0;
  return (
    <div className="flex min-h-touch items-center gap-sm">
      <SpeakerHighIcon className="size-icon shrink-0 text-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <Slider
          label={pm.media_volume()}
          min={0}
          max={100}
          value={shown}
          format={(value) => `${value}%`}
          disabled={volume === null}
          className="-mt-xl -mb-xs"
          onValueChange={([next]) => setDraft(next ?? null)}
          onValueCommit={([next]) => {
            // A failed save lets the slider fall back to the real volume.
            if (next !== undefined)
              void set(next)
                .catch(() => undefined)
                .finally(() => setDraft(null));
          }}
        />
      </div>
      <span className="w-xl shrink-0 text-right text-caption text-muted-foreground tabular-nums">
        {volume === null ? '--' : `${shown}%`}
      </span>
    </div>
  );
}

/** Narrow phone player card: cover, 2-line title, artist, position, transport, output popover and always-visible volume. */
export function PhonePlayerCard({
  queue,
  pcOffline = false,
  onArtist,
}: {
  queue: PhoneQueue;
  pcOffline?: boolean;
  onArtist: (id: string) => void;
}) {
  const media = useMedia();
  const current = queue?.current ?? null;
  const linked = current && current.title === media.state?.title;
  const title = media.state?.title || current?.title || pm.media_nothing_playing();
  const artistText = media.state?.artist || current?.artists.map((artist) => artist.name).join(', ') || '';
  const length = media.state?.lengthMs;
  const seconds = length === null || length === undefined ? null : Math.floor(length / 1000);
  const position = media.state?.positionMs;
  return (
    <section
      aria-label={pm.media_player()}
      className="flex flex-col gap-md rounded-xl border border-border bg-surface p-md"
    >
      <div className="flex items-center gap-md">
        <Cover large named className="size-4xl rounded-lg" />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-title">{title}</p>
          {artistText && (
            <p className="truncate text-body text-muted-foreground">
              {linked ? <Artists artists={current.artists} onOpen={onArtist} morph /> : artistText}
            </p>
          )}
        </div>
      </div>
      {seconds !== null && seconds > 0 && position !== null && position !== undefined && (
        <PhonePositionRow key={title} position={Math.floor(position / 1000)} length={seconds} />
      )}
      <div className="flex items-center gap-2xs">
        {current ? <Favorite song={current} /> : <span aria-hidden="true" className="size-touch shrink-0" />}
        <span aria-hidden="true" className="flex-1" />
        <RegistryButton
          iconOnly
          secondary
          ghost
          label={pm.media_previous()}
          action={() => media.previous.mutateAsync()}
          disabled={media.disabled}
          icon={<SkipBackIcon className="size-icon" aria-hidden="true" />}
        />
        <RegistryButton
          iconOnly
          className="size-ball"
          label={media.playing ? pm.media_action_pause() : pm.media_action_play()}
          action={() => media.playPause.mutateAsync()}
          disabled={media.disabled}
          icon={<PlaybackIcon />}
        />
        <RegistryButton
          iconOnly
          secondary
          ghost
          label={pm.media_next()}
          action={() => media.next.mutateAsync()}
          disabled={media.disabled}
          icon={<SkipForwardIcon className="size-icon" aria-hidden="true" />}
        />
        <span aria-hidden="true" className="flex-1" />
        <PhoneOutputButton />
      </div>
      <PhoneVolumeRow songId={current?.id} pcOffline={pcOffline} />
    </section>
  );
}

/** Shown on Ascolta when nothing is playing. */
export function PhoneNothingPlaying() {
  return (
    <section
      aria-label={pm.media_nothing_playing()}
      className="flex flex-col items-center gap-sm rounded-xl border border-border bg-surface px-md py-xl text-center"
    >
      <MusicNoteIcon className="size-icon-lg text-muted-foreground" aria-hidden="true" />
      <div className="flex flex-col gap-3xs">
        <p className="text-body font-semibold">{pm.media_nothing_playing()}</p>
        <p className="text-label text-muted-foreground">{m.music_nothing_hint()}</p>
      </div>
    </section>
  );
}

/** Card placeholder matching the loading board. */
export function PhonePlayerSkeleton() {
  return (
    <div className="rounded-xl border border-border bg-surface p-md">
      <LoadingSkeleton label={m.music_loading()} rows={2} />
    </div>
  );
}

/** Compact glass bar above the phone bottom pill on non-Ascolta views. */
export function PhoneMiniPlayer({ queue }: { queue: PhoneQueue }) {
  const media = useMedia();
  const current = queue?.current ?? null;
  const title = media.state?.title || current?.title || '';
  const artistText = media.state?.artist || current?.artists.map((artist) => artist.name).join(', ') || '';
  if (!title) return null;
  return (
    <section
      aria-label={m.music_now_playing()}
      className="desk-glass fixed right-md bottom-phone-clear left-md z-30 flex min-h-ball items-center gap-sm rounded-full border border-glass-border p-xs"
    >
      <Cover named className="size-touch rounded-full" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-label">{title}</p>
        {artistText && <p className="truncate text-caption text-muted-foreground">{artistText}</p>}
      </div>
      <RegistryButton
        iconOnly
        secondary
        ghost
        label={media.playing ? pm.media_action_pause() : pm.media_action_play()}
        action={() => media.playPause.mutateAsync()}
        disabled={media.disabled}
        icon={<PlaybackIcon />}
      />
      <RegistryButton
        iconOnly
        secondary
        ghost
        label={pm.media_next()}
        action={() => media.next.mutateAsync()}
        disabled={media.disabled}
        icon={<SkipForwardIcon className="size-icon" aria-hidden="true" />}
      />
    </section>
  );
}
