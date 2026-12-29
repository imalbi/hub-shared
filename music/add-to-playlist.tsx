import { EmptyState } from '../../apps/web/src/components/ui/empty-state.tsx';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MusicNotesIcon, PlusIcon } from '@phosphor-icons/react';
import { Popover } from '@/components/ui/popover.tsx';
import { Input } from '@/components/ui/input.tsx';
import { toast } from '@/components/ui/toast-stack.tsx';
import { createDraftStore, useDraft } from '@/lib/drafts.ts';
import { useMusicTRPC } from './use-music.ts';
import { m } from './copy.ts';
import { PlaylistCover } from './parts.tsx';
import { Button, IconButton } from '@/components/ui/button.tsx';

type Track = { id: string; title: string; artists: { name: string }[] };

// The popover unmounts on Esc and a tap outside: the name waits here.
const nameDrafts = createDraftStore<string>();

/** One field and a button that create a playlist, in the library column and at the foot of the add popover. */
export function NewPlaylist({ onCreated }: { onCreated?: (id: number) => void }) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const draft = useDraft(nameDrafts, 'new', '');
  const name = draft.value;
  const create = useMutation(
    trpc.createPlaylist.mutationOptions({
      meta: { inlineError: true },
      onSuccess: (list) => {
        draft.clear();
        void client.invalidateQueries({ queryKey: trpc.playlists.queryKey() });
        onCreated?.(list.id);
      },
    }),
  );
  return (
    <form
      className="flex flex-wrap gap-xs"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) create.mutate({ name });
      }}
    >
      <Input
        aria-label={m.music_playlist_name()}
        placeholder={m.music_playlist_new()}
        value={name}
        onValueChange={draft.set}
        className="min-w-0 flex-1"
      />
      <Button type="submit" disabled={!name.trim() || create.isPending}>
        {m.music_playlist_make()}
      </Button>
      {create.isError && (
        <p role="alert" className="w-full px-sm text-caption text-danger">
          {m.music_playlist_error()}
        </p>
      )}
    </form>
  );
}

export function AddToPlaylistContent({
  song,
  close,
  showHeader = true,
}: {
  song: Track;
  close: () => void;
  showHeader?: boolean;
}) {
  const trpc = useMusicTRPC();
  const client = useQueryClient();
  const lists = useQuery(trpc.playlists.queryOptions());
  const add = useMutation(
    trpc.addToPlaylist.mutationOptions({
      // `playlists` too: its rows show the count and the first covers.
      onSuccess: () =>
        Promise.all([
          client.invalidateQueries({ queryKey: trpc.playlist.queryKey() }),
          client.invalidateQueries({ queryKey: trpc.playlists.queryKey() }),
        ]),
      // The popover or sheet is already closed: only a toast can say it.
      onError: () => toast.error(m.music_change_failed()),
    }),
  );
  const addTo = (playlistId: number) =>
    add.mutate({
      playlistId,
      id: song.id,
      title: song.title,
      artist: song.artists.map((artist) => artist.name).join(', '),
    });
  return (
    <div className="flex flex-col gap-2xs">
      {showHeader && (
        <p className="px-sm py-xs text-label text-muted-foreground">{m.music_playlist_add({ title: song.title })}</p>
      )}
      {lists.data?.length === 0 && (
        <EmptyState
          variant="compact"
          icon={<MusicNotesIcon className="size-icon-lg" aria-hidden="true" />}
          title={m.music_playlist_empty()}
        />
      )}
      {lists.data?.map((list) => (
        <button
          type="button"
          key={list.id}
          className="flex h-touch items-center gap-sm rounded-lg px-sm text-left text-body hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => {
            addTo(list.id);
            close();
          }}
        >
          <PlaylistCover className="size-xl rounded-sm" />
          {list.name}
        </button>
      ))}
      <div className="mt-xs border-t border-dashed border-border pt-sm">
        <NewPlaylist
          onCreated={(id) => {
            addTo(id);
            close();
          }}
        />
      </div>
    </div>
  );
}

export function AddToPlaylist({ song }: { song: Track }) {
  return (
    <Popover
      label={m.music_playlist_add_label()}
      align="end"
      trigger={
        <IconButton className="text-foreground!" label={m.music_playlist_add({ title: song.title })}>
          <PlusIcon aria-hidden="true" />
        </IconButton>
      }
    >
      {({ close }) => <AddToPlaylistContent song={song} close={close} />}
    </Popover>
  );
}
