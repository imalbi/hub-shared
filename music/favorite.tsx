import { HeartIcon } from '@phosphor-icons/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/components/ui/toast-stack.tsx';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { IconButton } from '@/components/ui/button.tsx';

type Track = { id: string; title: string; artists: { name: string }[] };

export function Favorite({ song }: { song: Track }) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const favorites = useQuery(trpc.favorites.queryOptions());
  const toggle = useMutation(
    trpc.toggleFavorite.mutationOptions({
      onSuccess: () => client.invalidateQueries({ queryKey: trpc.favorites.queryKey() }),
      onError: () => toast.error(m.music_change_failed()),
    }),
  );
  const selected = favorites.data?.some((item) => item.id === song.id) ?? false;
  return (
    <IconButton
      label={m.music_favorite({ title: song.title })}
      className="text-foreground!"
      aria-pressed={selected}
      disabled={toggle.isPending || !favorites.isSuccess}
      onClick={() =>
        toggle.mutate({ id: song.id, title: song.title, artist: song.artists.map((artist) => artist.name).join(', ') })
      }
    >
      <HeartIcon aria-hidden="true" weight={selected ? 'fill' : 'regular'} />
    </IconButton>
  );
}
