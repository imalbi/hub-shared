import type { ReactNode } from 'react';
import { HeartIcon } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SwipeActions } from '@/components/ui/swipe-actions.tsx';
import { toast } from '@/components/ui/toast-stack.tsx';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { IconButton } from '@/components/ui/button.tsx';

type Track = { id: string; title: string; artists: { name: string }[] };

const UNDO_MS = 8000;

export function useFavorite(song: Track) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const favorites = useQuery(trpc.favorites.queryOptions());
  const toggle = useMutation(
    trpc.toggleFavorite.mutationOptions({
      onSuccess: () => client.invalidateQueries({ queryKey: trpc.favorites.queryKey() }),
      onError: () => toast.error(m.music_change_failed()),
    }),
  );
  return {
    selected: favorites.data?.some((item) => item.id === song.id) ?? false,
    disabled: toggle.isPending || !favorites.isSuccess,
    toggle: () =>
      toggle.mutateAsync({
        id: song.id,
        title: song.title,
        artist: song.artists.map((artist) => artist.name).join(', '),
      }),
  };
}

export function Favorite({ song }: { song: Track }) {
  const { selected, disabled, toggle } = useFavorite(song);
  return (
    <IconButton
      label={m.music_favorite({ title: song.title })}
      className="text-foreground!"
      aria-pressed={selected}
      disabled={disabled}
      onClick={() => void toggle().catch(() => undefined)}
    >
      <HeartIcon aria-hidden="true" weight={selected ? 'fill' : 'regular'} />
    </IconButton>
  );
}

/** Phone: swiping a song left adds it to the favourites or takes it out; the heart in the row stays the button. */
export function SwipeFavorite({ song, children }: { song: Track; children: ReactNode }) {
  const { selected, disabled, toggle } = useFavorite(song);
  const said = (added: boolean) => (added ? m.music_favorite_added : m.music_favorite_removed)({ title: song.title });
  return (
    <SwipeActions
      label={song.title}
      surfaceClassName=""
      keyboardButton={false}
      action={{
        id: 'favorite',
        label: selected ? m.music_swipe_remove() : m.music_swipe_add(),
        icon: <HeartIcon aria-hidden="true" weight={selected ? 'fill' : 'regular'} />,
        onAction: async () => {
          if (disabled) throw new Error('Favourites not ready');
          await toggle();
          toast(said(!selected), {
            id: 'music-favorite-undo',
            duration: UNDO_MS,
            action: { label: m.music_undo(), onClick: () => void toggle().catch(() => undefined) },
          });
        },
      }}
      statusText={{
        done: (label) => said(label === m.music_swipe_add()),
        failed: () => m.music_change_failed(),
      }}
    >
      {children}
    </SwipeActions>
  );
}
