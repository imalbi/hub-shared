import * as React from 'react';
import { MusicNoteIcon, MusicNotesIcon } from '@phosphor-icons/react';
import { FadeImage } from '../../apps/web/src/components/fade-image.tsx';
import { useToken } from '../../apps/web/src/lib/auth.ts';
import { useNodeState } from '../../apps/web/src/lib/node-state.ts';
import { isPeerOfflineError } from '../../apps/web/src/lib/peer-error.ts';
import { m } from './copy.ts';

/** True on a primary hub when the desktop peer (or music's desktop capability) is offline. */
export function useDesktopOffline(): boolean {
  const nodes = useNodeState();
  if (!nodes || nodes.role !== 'primary') return false;
  if (nodes.remoteModules.music && !nodes.remoteModules.music.online) return true;
  return !nodes.peers.some((peer) => peer.online && peer.capabilities.includes('desktop'));
}

export function playbackErrorText(error: unknown, fallback: string): string {
  return isPeerOfflineError(error) ? m.music_pc_off() : fallback;
}

export type SongItem = {
  id: string;
  title: string;
  artists: { name: string; id?: string }[];
  cover?: string | null;
  seconds?: number;
};

/** A pill button: the house shape for text controls on the Musica page. */
export const pill =
  'inline-flex h-touch items-center gap-xs rounded-full px-md text-label focus-visible:outline-2 focus-visible:outline-ring';
export const pillQuiet = `${pill} text-foreground hover:bg-muted`;
export const pillOutline = `${pill} border border-border text-foreground hover:bg-muted`;
export const pillPrimary = `${pill} bg-primary text-primary-foreground disabled:opacity-60`;
export const iconButton =
  'flex size-touch shrink-0 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring';

/**
 * An <img> cannot send the device token, so a paired device fetches /m/music/ images itself; loopback uses the URL.
 * With `lazy` the fetch waits until `holder` is near the screen, as loading="lazy" does for a plain image: a list of
 * 200 songs must not ask for 200 covers at once.
 */
function useCoverSrc(
  src: string | null | undefined,
  lazy = false,
  holder?: React.RefObject<HTMLElement | null>,
): { src: string | null; failed: boolean } {
  const token = useToken();
  const needsAuth = Boolean(token && src?.startsWith('/m/music/'));
  const [state, setState] = React.useState<{ key: string; url: string | null; failed: boolean } | null>(null);
  const key = needsAuth && src ? `${token}:${src}` : null;
  const [near, setNear] = React.useState(!lazy);
  React.useEffect(() => {
    const element = holder?.current;
    if (near || !key || !element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: '300px' },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [holder, key, near]);
  React.useEffect(() => {
    if (!near || !key || !src || !token) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    fetch(src, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal })
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then((blob) => {
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setState({ key, url: objectUrl, failed: false });
      })
      .catch(() => {
        if (!controller.signal.aborted) setState({ key, url: null, failed: true });
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [key, near, src, token]);
  if (!src) return { src: null, failed: false };
  if (!needsAuth) return { src, failed: false };
  if (state?.key !== key) return { src: null, failed: false };
  return { src: state.url, failed: state.failed };
}

export function MusicImage({
  src,
  alt,
  className,
  loading,
  onError,
}: {
  src: string;
  alt: string;
  className: string;
  loading?: 'eager' | 'lazy';
  onError?: () => void;
}) {
  const resolved = useCoverSrc(src);
  if (!resolved.src) return null;
  return <FadeImage src={resolved.src} alt={alt} className={className} loading={loading} onError={onError} />;
}

/** A cover, or a note on a muted tile when the source has none (or fails when fallbackOnError is enabled). */
export function CoverTile({
  src,
  className = 'size-2xl rounded-md',
  lazy = false,
  fallbackOnError = lazy,
}: {
  src?: string | null;
  className?: string;
  lazy?: boolean;
  fallbackOnError?: boolean;
}) {
  const holder = React.useRef<HTMLSpanElement>(null);
  const resolved = useCoverSrc(src, lazy, holder);
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const showImage = Boolean(resolved.src) && !resolved.failed && (!fallbackOnError || failedSrc !== src);
  return (
    <span
      ref={holder}
      aria-hidden
      className={`flex shrink-0 items-center justify-center overflow-hidden bg-muted ${className}`}
    >
      {showImage && resolved.src && src ? (
        <FadeImage
          src={resolved.src}
          alt=""
          className="size-full object-cover"
          loading={lazy ? 'lazy' : undefined}
          onError={fallbackOnError ? () => setFailedSrc(src) : undefined}
        />
      ) : (
        <MusicNoteIcon className="size-icon" />
      )}
    </span>
  );
}

export function Artists({
  artists,
  onOpen,
  morph = false,
}: {
  artists: { name: string; id?: string }[];
  onOpen: (id: string) => void;
  morph?: boolean;
}) {
  return artists.map((artist, index) => {
    const id = artist.id;
    const name = artist.name;
    return (
      <React.Fragment key={morph ? index : `${artist.name}-${index}`}>
        {index > 0 && ', '}
        {id && /^UC[A-Za-z0-9_-]{22}$/.test(id) ? (
          <button
            type="button"
            className="relative z-10 max-w-full truncate align-bottom hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            onClick={() => onOpen(id)}
          >
            {name}
          </button>
        ) : (
          name
        )}
      </React.Fragment>
    );
  });
}

export function Duration({ seconds }: { seconds?: number }) {
  if (seconds === undefined) return null;
  return (
    <span className="text-caption text-muted-foreground tabular-nums">
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}
    </span>
  );
}

/** The cover of a playlist: songs keep no artwork, so a note on a muted tile stands for it. */
export function PlaylistCover({ className = 'size-2xl rounded-md' }: { className?: string }) {
  return (
    <span aria-hidden className={`flex shrink-0 items-center justify-center bg-muted ${className}`}>
      <MusicNotesIcon className="size-icon" />
    </span>
  );
}

/** A playlist row's cover: the first songs' thumbnails as a 2x2 mosaic, one thumbnail when fewer than four, else the note tile. */
export function PlaylistMosaic({
  covers,
  className = 'size-2xl rounded-md',
}: {
  covers: string[];
  className?: string;
}) {
  const [first] = covers;
  if (!first) return <PlaylistCover className={className} />;
  if (covers.length < 4) return <CoverTile src={first} className={className} />;
  return (
    <span aria-hidden className={`grid shrink-0 grid-cols-2 overflow-hidden bg-muted ${className}`}>
      {covers.map((src, index) => (
        <MusicImage key={index} src={src} alt="" className="size-full object-cover" />
      ))}
    </span>
  );
}
