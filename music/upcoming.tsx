import { useSubscription } from '@trpc/tanstack-react-query';
import { isPeerOfflineError } from '../../apps/web/src/lib/peer-error.ts';
import { useDesktopOffline } from './parts.tsx';
import { useMusicTRPC } from './use-music.ts';
export function UpcomingTracks() {
  const trpc = useMusicTRPC();
  const desktopOffline = useDesktopOffline();
  const queueSub = useSubscription(trpc.onQueue.subscriptionOptions(undefined, { enabled: !desktopOffline }));
  const pcOffline = desktopOffline || isPeerOfflineError(queueSub.error);
  const upcoming = pcOffline ? [] : (queueSub.data?.upcoming.slice(0, 3) ?? []);
  if (upcoming.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-col gap-3xs">
      <p className="text-caps text-muted-foreground">{'Prossimi'}</p>
      <ul className="flex min-w-0 flex-col gap-3xs">
        {upcoming.map((song, index) => {
          const artist = song.artists.map((item) => item.name).join(', ');
          return (
            <li key={`${song.id}-${index}`} className="truncate text-body">
              {song.title}
              {artist && <span className="text-muted-foreground"> · {artist}</span>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
