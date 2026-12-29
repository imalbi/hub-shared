import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import { useMusicTRPC } from './use-music.ts';

/**
 * The music-only volume (mpv's own, not the system's): read from `music.state`, written on release. `songId` is the
 * queue's current song: a new one means mpv is up, so the volume is read again (a first read with mpv down left it
 * null and the slider disabled until a reload, when the song was started from the palette, a playlist or the deck).
 */
export function useMusicVolume(songId: string | undefined, pcOffline = false) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const state = useQuery({ ...trpc.state.queryOptions(), enabled: !pcOffline, retry: false });
  const { refetch } = state;
  useEffect(() => {
    if (!songId || pcOffline) return;
    // Without data yet, `refetch` joins the read already on its way, which may have found mpv down: drop that one first.
    void client.cancelQueries({ queryKey: trpc.state.queryKey() }).then(() => refetch());
  }, [songId, pcOffline, refetch, client, trpc]);
  const set = useMutation(
    trpc.setVolume.mutationOptions({
      meta: { inlineError: true },
      onSuccess: (_, { volume }) =>
        client.setQueryData(trpc.state.queryKey(), (old) => (old ? { ...old, volume } : old)),
    }),
  );
  return { volume: state.data?.volume ?? null, set: (volume: number) => set.mutateAsync({ volume }) };
}
