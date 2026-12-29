import { useEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Favorite, SwipeFavorite } from './favorite.tsx';
import { AddToPlaylist, AddToPlaylistContent } from './add-to-playlist.tsx';
import { Artists, CoverTile, Duration, type SongItem, useDesktopOffline } from './parts.tsx';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { AnimatedRow } from '../../apps/web/src/components/animated-list.tsx';
import { HoldRow } from '../../apps/web/src/components/hold-row.tsx';

const PREPARE_DWELL_MS = 1500;
const PREPARE_LIMIT = 3;
const SONG_ID_PATTERN = /^[A-Za-z0-9_-]{11}$/;
const FLIGHT_TIMING: KeyframeAnimationOptions = { duration: 380, easing: 'cubic-bezier(0.65, 0, 0.35, 1)' };
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

type ActiveFlight = {
  copy: HTMLElement;
  anim: Animation;
  targetAnim: Animation;
};

let activeFlight: ActiveFlight | null = null;

function clearActiveFlight() {
  if (!activeFlight) return;
  const current = activeFlight;
  activeFlight = null;
  current.anim.cancel();
  current.targetAnim.cancel();
  current.copy.remove();
}

function isOnScreen(el: HTMLElement): boolean {
  if (el.closest('[hidden], [inert]')) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (rect.bottom <= 0 || rect.right <= 0 || rect.top >= window.innerHeight || rect.left >= window.innerWidth) {
    return false;
  }
  const ownStyle = getComputedStyle(el);
  if (ownStyle.display === 'none' || ownStyle.visibility === 'hidden' || ownStyle.opacity === '0') return false;
  let node = el.parentElement;
  while (node) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    if (/(auto|scroll|hidden|clip)/.test(style.overflowY) || /(auto|scroll|hidden|clip)/.test(style.overflowX)) {
      const clip = node.getBoundingClientRect();
      if (rect.bottom <= clip.top || rect.top >= clip.bottom || rect.right <= clip.left || rect.left >= clip.right) {
        return false;
      }
    }
    node = node.parentElement;
  }
  return true;
}

function findCoverTarget(): HTMLElement | null {
  const wrappers = document.querySelectorAll<HTMLElement>('[data-cover-target]');
  for (const wrapper of wrappers) {
    const target = wrapper.firstElementChild;
    if (target instanceof HTMLElement && isOnScreen(target)) return target;
  }
  return null;
}

function copyCoverContent(fromEl: HTMLElement): Node {
  const img = fromEl.querySelector('img');
  if (img && img.complete && img.naturalWidth > 0) {
    // Paired phones use revokable blob URLs: snapshot pixels synchronously so unmounting never blanks or re-fetches.
    if (img.src.startsWith('blob:')) {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        Object.assign(canvas.style, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' });
        return canvas;
      }
    }
    const clone = img.cloneNode(false);
    if (clone instanceof HTMLImageElement) {
      clone.removeAttribute('id');
      clone.removeAttribute('class');
      clone.removeAttribute('style');
      clone.removeAttribute('tabindex');
      clone.loading = 'eager';
      Object.assign(clone.style, { width: '100%', height: '100%', objectFit: 'cover', display: 'block' });
      return clone;
    }
  }
  const clone = fromEl.cloneNode(true);
  if (clone instanceof HTMLElement) {
    clone.removeAttribute('id');
    clone.removeAttribute('data-cover-tile');
    clone.removeAttribute('tabindex');
    Object.assign(clone.style, { width: '100%', height: '100%', margin: '0' });
  }
  return clone;
}

function flyCoverToPlayer(fromEl: HTMLElement | null) {
  clearActiveFlight();
  if (!fromEl || typeof fromEl.animate !== 'function') return;
  if (window.matchMedia(REDUCED_MOTION_QUERY).matches) return;
  if (!isOnScreen(fromEl)) return;
  const target = findCoverTarget();
  if (!target) return;

  const fromRect = fromEl.getBoundingClientRect();
  const toRect = target.getBoundingClientRect();
  const fromRadius = getComputedStyle(fromEl).borderRadius;
  const toRadius = getComputedStyle(target).borderRadius;
  const copy = document.createElement('div');
  copy.setAttribute('aria-hidden', 'true');
  copy.setAttribute('data-cover-flight', '');
  Object.assign(copy.style, {
    position: 'fixed',
    zIndex: '95',
    pointerEvents: 'none',
    margin: '0',
    overflow: 'hidden',
    left: `${toRect.left}px`,
    top: `${toRect.top}px`,
    width: `${toRect.width}px`,
    height: `${toRect.height}px`,
    borderRadius: toRadius,
  });
  copy.append(copyCoverContent(fromEl));
  document.body.append(copy);

  const box = (rect: DOMRect, borderRadius: string): Keyframe => ({
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    borderRadius,
  });
  const targetAnim = target.animate([{ opacity: 1 }, { opacity: 0 }], FLIGHT_TIMING);
  const anim = copy.animate([box(fromRect, fromRadius), box(toRect, toRadius)], FLIGHT_TIMING);
  activeFlight = { copy, anim, targetAnim };
  const cleanup = () => {
    if (activeFlight?.copy === copy) activeFlight = null;
    targetAnim.cancel();
    copy.remove();
  };
  anim.addEventListener('finish', cleanup, { once: true });
  anim.addEventListener('cancel', cleanup, { once: true });
}

/** Pre-resolves up to the first 3 unique songs after the list stays still in view for 1.5 s. */
export function usePrepareSongs(rawIds: readonly string[]) {
  const trpc = useMusicTRPC();
  const offline = useDesktopOffline();
  const { mutate } = useMutation(
    trpc.prepare.mutationOptions({
      meta: { inlineError: true },
      onError: () => {},
    }),
  );
  const ids = [...new Set(rawIds.filter((id) => SONG_ID_PATTERN.test(id)))].slice(0, PREPARE_LIMIT);
  const key = ids.join(',');

  useEffect(() => {
    if (offline || !key) return;
    const batch = key.split(',');
    let sent = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearTimer = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    };
    const arm = () => {
      clearTimer();
      if (sent || document.hidden) return;
      timer = setTimeout(() => {
        timer = undefined;
        if (document.hidden || sent) return;
        sent = true;
        mutate({ ids: batch });
      }, PREPARE_DWELL_MS);
    };
    const onScroll = () => {
      if (!sent) arm();
    };
    const onVisibility = () => {
      if (document.hidden) clearTimer();
      else if (!sent) arm();
    };

    arm();
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearTimer();
      window.removeEventListener('scroll', onScroll, { capture: true });
      document.removeEventListener('visibilitychange', onVisibility);
      if (sent) mutate({ ids: [] });
    };
  }, [key, mutate, offline]);
}

/**
 * One song as a row: the title button plays and stretches over the whole row (`after:inset-0`), so the cover and the
 * gaps play too; the artist links and the buttons on the right sit above it (`z-10`).
 */
export function SongRow({
  song,
  onPlay,
  onArtist,
  position,
  lazy,
  narrow = false,
}: {
  song: SongItem;
  onPlay: (id: string) => void;
  onArtist: (id: string) => void;
  position?: number;
  lazy?: boolean;
  narrow?: boolean;
}) {
  const content = (
    <>
      {position !== undefined && <span className="w-md text-label text-muted-foreground tabular-nums">{position}</span>}
      <CoverTile src={song.cover} lazy={lazy} />
      <div className="min-w-0 flex-1">
        <button
          type="button"
          aria-label={m.music_play({ title: song.title })}
          className="block max-w-full truncate text-left text-body after:absolute after:inset-0 focus-visible:outline-2 focus-visible:outline-ring"
          onClick={(event) => {
            flyCoverToPlayer(
              event.currentTarget.closest('li')?.querySelector<HTMLElement>('[data-cover-tile]') ?? null,
            );
            onPlay(song.id);
          }}
        >
          {song.title}
        </button>
        <p className="truncate text-caption text-muted-foreground">
          <Artists artists={song.artists} onOpen={onArtist} />
        </p>
      </div>
      <Duration seconds={song.seconds} />
      <div className="relative z-10 flex shrink-0">
        <Favorite song={song} />
        {!narrow && <AddToPlaylist song={song} />}
      </div>
    </>
  );
  if (narrow) {
    const artistNames = song.artists.map((artist) => artist.name).join(', ');
    return (
      <AnimatedRow className="-mx-md border-t border-dashed border-border first:border-t-0">
        <HoldRow
          label={song.title}
          title={song.title}
          titleClassName="truncate text-body font-medium text-foreground"
          subtitle={[artistNames, m.music_playlist_add_label()].filter(Boolean).join('. ')}
          sheetLabel={m.music_playlist_add_label()}
          actionsLabel={m.music_actions_named({ title: song.title })}
          renderSheet={({ close }) => <AddToPlaylistContent song={song} close={close} showHeader={false} />}
        >
          <SwipeFavorite song={song}>
            <div className="relative flex min-h-touch items-center gap-sm px-md py-xs">{content}</div>
          </SwipeFavorite>
        </HoldRow>
      </AnimatedRow>
    );
  }
  return (
    <AnimatedRow className="relative flex items-center gap-md border-t border-dashed border-border py-xs">
      {content}
    </AnimatedRow>
  );
}
