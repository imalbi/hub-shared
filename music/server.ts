import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { and, asc, count, desc, eq, isNotNull, sql } from '../../apps/server/src/core/module-db.ts';
import { favorites, history, playlists, playlistSongs, queueState, settings } from './schema.ts';
import { createLiveHub } from '../../apps/server/src/core/live.ts';
import { emptyQueue, PLAYED_LIMIT, queueReducer } from './queue.ts';
import { defineModule, TRPCError, z } from '../../apps/server/src/core/module.ts';
import { protectedProcedure, router } from '../../apps/server/src/core/trpc.ts';
import { registerMusicCoverRoute, type CoverImage, type CoverSize } from './cover-route.ts';
import { createMpvIpc } from './mpv-ipc.ts';
import { computeSuggestions, matchArtist, normalizeArtistName } from './suggestions.ts';
import { createYouTube, type RelatedArtist, type Song } from './youtube.ts';

type YouTube = ReturnType<typeof createYouTube>;

const storedSong = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
  title: z.string(),
  artists: z.array(z.object({ name: z.string(), id: z.string().optional() })),
  album: z.string().optional(),
  seconds: z.number().optional(),
  cover: z.string().optional(),
});
// The queue as `setQueue` writes it; anything else on disk is ignored.
const storedQueue = z.object({
  current: storedSong.nullable(),
  seed: storedSong.nullable(),
  upcoming: z.array(storedSong),
  played: z.array(z.string()).transform((ids) => ids.slice(-PLAYED_LIMIT)),
  errors: z.number(),
});
type Ipc = Pick<ReturnType<typeof createMpvIpc>, 'request' | 'close' | 'events'>;

const pageUrl = (id: string | undefined) => `https://music.youtube.com/watch?v=${id}`;
const streamScript = fileURLToPath(new URL('./hub-stream.lua', import.meta.url));
const STREAM_CACHE_MAX = 8;
const STREAM_MARGIN_MS = 10 * 60 * 1000;
const STREAM_FAIL_COOLDOWN_MS = 10 * 60 * 1000;
const STREAM_FAIL_MAX = 200;

function parseStreamExpiryMs(address: string): number | null {
  const raw = URL.parse(address)?.searchParams.get('expire');
  if (!raw || !/^\d+$/.test(raw)) return null;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? seconds * 1000 : null;
}
/** Hub knows the title before YouTube answers; without this mpv shows the address until then. */
const loadSong = (song: Song, how: 'replace' | 'append') => [
  'loadfile',
  pageUrl(song.id),
  how,
  -1,
  { 'force-media-title': song.title },
];

export function createMusicModule(options: { youtube?: YouTube; ipc?: Ipc; streamWaitMs?: number } = {}) {
  return defineModule({
    name: 'music',
    benefit: 'ricerca, playlist e riproduzione di musica',
    personalData: { label: 'Musica', holds: 'Ascolti, preferiti e playlist' },
    migrations: fileURLToPath(new URL('./drizzle', import.meta.url)),
    create({ db, run, fetch, log, invokeAction, reportToPrimary }) {
      const youtube = options.youtube ?? createYouTube(fetch);
      const ipc =
        options.ipc ??
        createMpvIpc(join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`, 'hub-music.sock'));
      const songs = new Map<string, Song>();
      const covers = new Map<string, CoverImage | null>();
      // Addresses only, no bytes: more than the longest list a page shows at once.
      const ART_SOURCES_MAX = 2000;
      // Bounded opaque-id map: only server-discovered YouTube URLs can be fetched via /m/music/art/:id.
      const artSources = new Map<string, { key: string; sources: string[] }>();
      const artIds = new Map<string, string>();
      function isAllowedCoverUrl(source: string): URL | null {
        let url: URL;
        try {
          url = new URL(source);
        } catch {
          return null;
        }
        if (url.protocol !== 'https:' || !/(^|\.)(ytimg\.com|googleusercontent\.com)$/.test(url.hostname)) return null;
        return url;
      }
      function songCoverUrl(id: string) {
        return `/m/music/cover/${encodeURIComponent(id)}`;
      }
      function tileCoverUrl(id: string) {
        return `/m/music/cover/${encodeURIComponent(id)}?size=tile`;
      }
      function registerArt(rawSources: readonly string[]): string | null {
        const sources = rawSources.filter((source) => isAllowedCoverUrl(source) !== null);
        if (sources.length === 0) return null;
        const key = sources.join('\n');
        const existing = artIds.get(key);
        if (existing) {
          const entry = artSources.get(existing);
          if (entry) {
            artSources.delete(existing);
            artSources.set(existing, entry);
          }
          return `/m/music/art/${existing}`;
        }
        if (artSources.size >= ART_SOURCES_MAX) {
          const oldest = artSources.entries().next().value;
          if (oldest !== undefined) {
            artSources.delete(oldest[0]);
            artIds.delete(oldest[1].key);
          }
        }
        const id = randomBytes(16).toString('base64url');
        artSources.set(id, { key, sources });
        artIds.set(key, id);
        return `/m/music/art/${id}`;
      }
      async function readArtById(id: string): Promise<CoverImage | null> {
        const entry = artSources.get(id);
        if (!entry) return null;
        for (const candidate of entry.sources) {
          const image = await coverImage(candidate);
          if (image) return image;
        }
        return null;
      }
      async function coverImage(source?: string): Promise<CoverImage | null> {
        if (!source) return null;
        if (covers.has(source)) return covers.get(source) ?? null;
        const url = isAllowedCoverUrl(source);
        if (!url) return null;
        let result: CoverImage | null = null;
        try {
          const response = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'error' });
          if (response.ok && !(Number(response.headers.get('content-length')) > 2 * 1024 * 1024) && response.body) {
            const reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            let tooLarge = false;
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              size += value.byteLength;
              if (size > 2 * 1024 * 1024) {
                await reader.cancel();
                tooLarge = true;
                break;
              }
              chunks.push(value);
            }
            if (!tooLarge) {
              const bytes = Buffer.concat(chunks);
              const mime = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
                ? 'image/png'
                : bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
                  ? 'image/jpeg'
                  : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP'
                    ? 'image/webp'
                    : null;
              // Search thumbnails are already small (60x60), so the checked bytes pass through unchanged.
              if (mime && bytes.length <= 256 * 1024) result = { mime, bytes };
            }
          }
        } catch {
          /* Transient network/timeout failure: do not cache null so later requests can recover. */
          return null;
        }
        // A cover is about 10 KB; keep the cache bounded on a server that runs for weeks.
        if (covers.size >= 500) {
          const oldest = covers.keys().next().value;
          if (oldest !== undefined) covers.delete(oldest);
        }
        covers.set(source, result);
        return result;
      }
      async function cover(source?: string) {
        const image = await coverImage(source);
        return image ? `data:${image.mime};base64,${image.bytes.toString('base64')}` : null;
      }
      function knownSeconds(id: string) {
        return songs.get(id)?.seconds;
      }
      function registerArtistCover(source?: string) {
        if (!source) return null;
        const larger = source.replace(/=w\d+-h\d+/, '=w1080-h1080');
        return registerArt(larger !== source ? [larger, source] : [source]);
      }
      async function readCoverById(id: string, size?: CoverSize): Promise<CoverImage | null> {
        const stored = db
          .select({ cover: history.cover })
          .from(history)
          .where(and(eq(history.id, id), isNotNull(history.cover)))
          .orderBy(desc(history.playedAt))
          .limit(1)
          .get()?.cover;
        const googleSize = size === 'tile' ? '=w544-h544' : '=w226-h226';
        const fallbackFile = size === 'tile' ? 'hqdefault.jpg' : 'mqdefault.jpg';
        if (stored) {
          const fromHistory = await coverImage(stored.replace(/=w\d+-h\d+/, googleSize));
          if (fromHistory) return fromHistory;
        }
        return coverImage(`https://i.ytimg.com/vi/${id}/${fallbackFile}`);
      }
      async function artworkOf(id: string) {
        try {
          return await youtube.cover(id);
        } catch {
          /* No artwork is a tile with a note, not an error. */
          return undefined;
        }
      }
      function publicSong(song: Song) {
        return { ...song, cover: registerArt(song.cover ? [song.cover] : []) };
      }
      const SIMILAR_TTL_MS = 6 * 60 * 60 * 1000;
      const SIMILAR_CACHE_MAX = 50;
      const similarCache = new Map<string, { at: number; artists: RelatedArtist[] }>();
      async function similarFor(artistName: string) {
        const key = normalizeArtistName(artistName);
        if (!key) return null;
        const now = Date.now();
        const cached = similarCache.get(key);
        let related: RelatedArtist[];
        if (cached && now - cached.at < SIMILAR_TTL_MS) {
          related = cached.artists;
        } else {
          try {
            const found = matchArtist(await youtube.searchArtists(artistName), artistName);
            related = found ? (await youtube.relatedArtists(found.id)).slice(0, 6) : [];
            if (!similarCache.has(key) && similarCache.size >= SIMILAR_CACHE_MAX) {
              const oldest = similarCache.keys().next().value;
              if (oldest !== undefined) similarCache.delete(oldest);
            }
            similarCache.set(key, { at: now, artists: related });
          } catch {
            // Transient YouTube failures do not poison the cache and still return the local suggestions.
            return null;
          }
        }
        if (related.length === 0) return null;
        const artists = related.map((artist) => ({
          id: artist.id,
          name: artist.name,
          cover: registerArt(artist.cover ? [artist.cover] : []),
        }));
        return { of: artistName, artists };
      }
      let queue = emptyQueue;
      function setQueue(next: typeof queue) {
        queue = next;
        // Kept on disk: mpv outlives a restart of Hub and holds only the next song, so without it the music stops.
        const value = JSON.stringify(next);
        db.insert(queueState)
          .values({ id: 1, value })
          .onConflictDoUpdate({ target: queueState.id, set: { value } })
          .run();
      }
      /** After a restart of Hub: take back the stored queue when mpv is still playing its current or next song. */
      async function restoreQueue() {
        if (queue.current) return;
        const row = db.select().from(queueState).where(eq(queueState.id, 1)).get();
        if (!row) return;
        const stored = storedQueue.safeParse(JSON.parse(row.value));
        if (!stored.success || !stored.data.current) return;
        const [path, position, count] = await Promise.all([
          ipc.request(['get_property', 'path']).catch(() => null),
          ipc.request(['get_property', 'playlist-pos']).catch(() => null),
          ipc.request(['get_property', 'playlist-count']).catch(() => null),
        ]);
        if (typeof position !== 'number' || position < 0) return;
        let restored = stored.data;
        if (path !== pageUrl(restored.current?.id)) {
          if (path !== pageUrl(restored.upcoming[0]?.id)) return;
          restored = queueReducer(restored, { type: 'advance', error: false });
        }
        queue = restored;
        currentPos = position;
        const next =
          typeof count === 'number' && count > position + 1
            ? await ipc.request(['get_property', `playlist/${position + 1}/filename`]).catch(() => null)
            : null;
        appended = next === pageUrl(queue.upcoming[0]?.id) ? (queue.upcoming[0]?.id ?? null) : null;
        for (const song of [queue.current, ...queue.upcoming]) if (song) songs.set(song.id, song);
        armHistory();
        await live.notify();
        await appendNext();
      }
      let generation = 0;
      let operations = Promise.resolve();
      /** Covers by address, never inline: 37 songs with their images were 4.4 MB, and the PC link carries 1 MiB a message. */
      function queuedSong(song: Song) {
        return { ...song, cover: songCoverUrl(song.id) };
      }
      async function publicQueue() {
        const snapshot = queue;
        return {
          current: snapshot.current ? queuedSong(snapshot.current) : null,
          seed: snapshot.seed ? { id: snapshot.seed.id, title: snapshot.seed.title } : null,
          upcoming: snapshot.upcoming.map(queuedSong),
          errors: snapshot.errors,
        };
      }
      const live = createLiveHub(publicQueue, null);
      let refilling: number | undefined;
      function refill() {
        if (!queue.current || queue.upcoming.length >= 3 || refilling === generation) return;
        const version = generation;
        refilling = version;
        const seed = queue.upcoming.at(-1)?.id ?? queue.current.id;
        // Remote work must not occupy the serialized player commands, especially stop.
        void youtube
          .upNext(seed)
          .then((next) =>
            schedule(async () => {
              if (version !== generation || !queue.current) return;
              setQueue(
                queueReducer(queue, {
                  type: 'refill',
                  songs: next.filter((song) => /^[A-Za-z0-9_-]{11}$/.test(song.id)),
                }),
              );
              await live.notify();
              await appendNext(false);
            }),
          )
          .catch(() => log.warn('Music radio unavailable'))
          .finally(() => {
            if (refilling === version) refilling = undefined;
          });
      }
      // One row per song, its latest play: the same song can also come back under another video id.
      function latestPlays(limit: number) {
        const ids = new Set<string>();
        const names = new Set<string>();
        const rows = db.select().from(history).orderBy(desc(history.playedAt)).all();
        const latest = rows.filter((row) => {
          const name = JSON.stringify([row.title, row.artist]).toLowerCase();
          const repeated = ids.has(row.id) || names.has(name);
          ids.add(row.id);
          names.add(name);
          return !repeated;
        });
        return latest.slice(0, limit);
      }

      let historyTimer: ReturnType<typeof setTimeout> | undefined;
      let historyGeneration = 0;
      function insertHistory(row: {
        id: string;
        title: string;
        artist: string;
        cover: string | null;
        playedAt: number;
      }) {
        db.insert(history).values(row).run();
        // History grows unbounded otherwise: every read (page, suggestions) then scans more and more.
        db.run(
          sql`delete from history where rowid not in (select rowid from history order by played_at desc, rowid desc limit 2000)`,
        );
      }
      function recordPlayed(track: Song) {
        const entry = {
          id: track.id,
          title: track.title,
          artist: track.artists.map((artist) => artist.name).join(', '),
          cover: track.cover ?? null,
          playedAt: Date.now(),
        };
        if (reportToPrimary?.('music.recordPlayed', entry)) return;
        insertHistory(entry);
      }
      function cancelHistory() {
        historyGeneration++;
        clearTimeout(historyTimer);
      }
      function armHistory() {
        cancelHistory();
        const song = queue.current;
        if (!song) return;
        const track = song;
        const version = historyGeneration;
        function check(delay: number) {
          historyTimer = setTimeout(() => {
            void ipc
              .request(['get_property', 'playback-time'])
              .then((time) => {
                if (version !== historyGeneration || queue.current !== track) return;
                if (typeof time === 'number' && time >= 30) {
                  recordPlayed(track);
                } else check(typeof time === 'number' ? Math.max(1000, (30 - time) * 1000) : 30000);
                return undefined;
              })
              .catch(() => {
                if (version === historyGeneration) check(30000);
              });
          }, delay);
        }
        check(30000);
      }
      let pendingError = false;
      let appended: string | null = null;
      // mpv's playlist index of the current song: its own start-file must never advance the queue, even when the
      // next song has the same URL (a playlist can hold one song twice in a row).
      let currentPos = -1;
      async function appendNext(requestRefill = true) {
        if (!queue.current) return;
        if (requestRefill) refill();
        const next = queue.upcoming[0];
        if (next && appended !== next.id) {
          await ipc.request(loadSong(next, 'append'));
          appended = next.id;
        }
        void pumpStreams();
      }
      type CachedStream = { address: string; expiresAtMs: number; artist: string };
      let streamScriptVersion = 1;
      const streamCache = new Map<string, CachedStream>();
      const streamFailures = new Map<string, number>();
      let prewarmQueue: string[] = [];
      let prewarmGeneration = 0;
      let pumping = false;
      let prepared: string | null = null;

      function isStreamValid(entry: CachedStream | undefined, now = Date.now()): entry is CachedStream {
        return entry !== undefined && entry.expiresAtMs - now >= STREAM_MARGIN_MS;
      }
      function pruneStreamCache(now = Date.now()) {
        for (const [key, entry] of streamCache) {
          if (!isStreamValid(entry, now)) streamCache.delete(key);
        }
      }
      function cacheStream(id: string, entry: CachedStream, protectId?: string) {
        const now = Date.now();
        pruneStreamCache(now);
        streamCache.delete(id);
        streamCache.set(id, entry);
        while (streamCache.size > STREAM_CACHE_MAX) {
          let removed = false;
          for (const key of streamCache.keys()) {
            if (key !== protectId && key !== id) {
              streamCache.delete(key);
              removed = true;
              break;
            }
          }
          if (!removed) break;
        }
      }
      function isInFailCooldown(id: string, now = Date.now()) {
        const failedAt = streamFailures.get(id);
        if (failedAt === undefined) return false;
        if (now - failedAt < STREAM_FAIL_COOLDOWN_MS) return true;
        streamFailures.delete(id);
        return false;
      }
      function recordStreamFailure(id: string) {
        if (streamFailures.size >= STREAM_FAIL_MAX) {
          const oldest = streamFailures.keys().next().value;
          if (oldest !== undefined) streamFailures.delete(oldest);
        }
        streamFailures.set(id, Date.now());
      }
      async function syncStreamScriptVersion() {
        if (streamScriptVersion >= 2) return streamScriptVersion;
        const version = await ipc.request(['get_property', 'user-data/hub-stream-version']).catch(() => null);
        streamScriptVersion = typeof version === 'number' ? version : 1;
        return streamScriptVersion;
      }
      async function sendStreamMessage(id: string, address: string, artist: string, pinned: boolean) {
        const message = ['script-message', 'hub-stream', pageUrl(id), address, artist];
        if (pinned && streamScriptVersion >= 2) message.push('next');
        await ipc.request(message);
      }
      function nextNeedsPrepare() {
        const song = queue.upcoming[0];
        if (!song || prepared === song.id || isInFailCooldown(song.id)) return null;
        return song;
      }
      /** The address mpv would ask yt-dlp for, checked: mpv cannot fall back from one that does not answer. */
      async function streamAddress(
        id: string,
        isCancelled: () => boolean = () => queue.upcoming[0]?.id !== id,
      ): Promise<{ address: string; expiresAtMs: number | null } | 'cancelled' | null> {
        const found = await run('yt-dlp', ['--no-warnings', '-f', 'bestaudio', '-g', '--', pageUrl(id)], {
          timeoutMs: 20_000,
        });
        const url = URL.parse(found.stdout.trim());
        if (found.code !== 0 || url?.protocol !== 'https:' || !url.hostname.endsWith('.googlevideo.com')) return null;
        const expiresAtMs = parseStreamExpiryMs(url.href);
        for (let attempt = 0; attempt < 3; attempt++) {
          // YouTube refuses a new address (403) for its first 3 to 5 seconds.
          await new Promise((resolve) => setTimeout(resolve, options.streamWaitMs ?? 5000));
          if (isCancelled()) return 'cancelled';
          const answer = await fetch(url, {
            headers: { range: 'bytes=0-1' },
            redirect: 'error',
            signal: AbortSignal.timeout(5000),
          });
          await answer.body?.cancel();
          if (answer.status === 206) return { address: url.href, expiresAtMs };
        }
        return null;
      }
      /** Optional speed: queue's next song always runs first; any failure leaves the song to mpv's own yt-dlp. */
      async function pumpStreams() {
        if (pumping) return;
        pumping = true;
        try {
          while (true) {
            const next = nextNeedsPrepare();
            if (next) {
              try {
                const artist = next.artists.map(({ name }) => name).join(', ');
                const cached = streamCache.get(next.id);
                let resolved: { address: string; expiresAtMs: number | null } | 'cancelled' | null;
                if (isStreamValid(cached)) {
                  resolved = { address: cached.address, expiresAtMs: cached.expiresAtMs };
                } else {
                  resolved = await streamAddress(next.id);
                }
                if (resolved === 'cancelled') continue;
                if (resolved) {
                  if (resolved.expiresAtMs !== null) {
                    cacheStream(
                      next.id,
                      { address: resolved.address, expiresAtMs: resolved.expiresAtMs, artist },
                      next.id,
                    );
                  }
                  await sendStreamMessage(next.id, resolved.address, artist, true);
                  prepared = next.id;
                } else {
                  recordStreamFailure(next.id);
                }
              } catch {
                recordStreamFailure(next.id);
                log.warn('Next song not prepared');
              }
              continue;
            }
            const id = prewarmQueue.shift();
            if (!id) break;
            const gen = prewarmGeneration;
            if ((await syncStreamScriptVersion()) < 2) {
              prewarmQueue = [];
              break;
            }
            if (gen !== prewarmGeneration) continue;
            if (id === queue.upcoming[0]?.id || isStreamValid(streamCache.get(id)) || isInFailCooldown(id)) continue;
            try {
              const resolved = await streamAddress(id, () => gen !== prewarmGeneration || nextNeedsPrepare() !== null);
              if (resolved === 'cancelled') {
                // The queue's next song passed in front: this one waits its turn again.
                if (gen === prewarmGeneration) prewarmQueue.unshift(id);
                continue;
              }
              if (!resolved) {
                recordStreamFailure(id);
                continue;
              }
              const artist =
                songs
                  .get(id)
                  ?.artists.map(({ name }) => name)
                  .join(', ') ?? '';
              if (resolved.expiresAtMs !== null) {
                cacheStream(
                  id,
                  { address: resolved.address, expiresAtMs: resolved.expiresAtMs, artist },
                  queue.upcoming[0]?.id,
                );
              }
              // Also when the page is gone: a held address is not asked again, so mpv must have it.
              await sendStreamMessage(id, resolved.address, artist, false);
            } catch {
              recordStreamFailure(id);
              log.warn('Track not prewarmed');
            }
          }
        } finally {
          pumping = false;
        }
        // Work arrived while finishing the loop: drain it right away.
        if (nextNeedsPrepare() !== null || prewarmQueue.length > 0) void pumpStreams();
      }
      async function loadStreamScript() {
        const loaded = await ipc.request(['get_property', 'user-data/hub-stream']).catch(() => false);
        if (loaded !== true) await ipc.request(['load-script', streamScript]);
        await syncStreamScriptVersion();
      }
      function schedule(operation: () => Promise<void>) {
        const result = operations.then(operation);
        // A failed command must not poison later commands; its caller handles the rejection.
        operations = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      }
      async function followStart() {
        if (!queue.current) return;
        const position = await ipc.request(['get_property', 'playlist-pos']);
        if (typeof position !== 'number' || position < 0 || position === currentPos) return;
        let path = await ipc.request(['get_property', 'path']).catch(() => null);
        if (path !== pageUrl(queue.upcoming[0]?.id))
          path = await ipc.request(['get_property', `playlist/${position}/filename`]);
        if (path === pageUrl(queue.upcoming[0]?.id)) {
          setQueue(queueReducer(queue, { type: 'advance', error: pendingError }));
          currentPos = position;
          pendingError = false;
          appended = null;
          armHistory();
          await live.notify();
          await appendNext();
        }
      }
      async function followEnd(reason: unknown) {
        if ((reason === 'eof' || reason === 'error') && queue.current && !appended && !queue.upcoming.length) {
          setQueue(queueReducer(queue, { type: 'advance', error: reason === 'error' }));
          pendingError = false;
          await live.notify();
          return;
        }
        if (reason === 'error') {
          pendingError = true;
          if (queue.current && queue.errors >= 2) {
            setQueue(queueReducer(queue, { type: 'advance', error: true }));
            appended = null;
            currentPos = -1;
            await ipc.request(['stop']);
            await ipc.request(['playlist-clear']);
            await live.notify();
          }
        } else if (reason === 'eof' || reason === 'stop') pendingError = false;
      }
      function savedVolume() {
        return db.select().from(settings).where(eq(settings.key, 'volume')).get()?.value;
      }
      function onEvent(event: unknown) {
        if (!event || typeof event !== 'object' || !('event' in event)) return;
        if (event.event === 'hub-connected') {
          // A fresh or restarted mpv comes up at its own 100: put the remembered volume back.
          const volume = savedVolume();
          if (volume !== undefined)
            void ipc.request(['set_property', 'volume', volume]).catch(() => log.warn('Music volume not restored'));
          // A fresh mpv has no address yet.
          prepared = null;
          streamScriptVersion = 1;
          streamCache.clear();
          void schedule(loadStreamScript).catch(() => log.warn('Music stream script not loaded'));
          void schedule(restoreQueue).catch(() => log.warn('Music queue not restored'));
        } else if (event.event === 'start-file')
          void schedule(followStart).catch(() => log.warn('Music player unavailable while advancing'));
        else if (event.event === 'end-file' && 'reason' in event) {
          cancelHistory();
          void schedule(() => followEnd(event.reason)).catch(() =>
            log.warn('Music player unavailable while advancing'),
          );
        }
      }
      ipc.events.on('event', onEvent);
      const playlistId = z.number().int().positive();
      const publicPlaylistId = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/);
      const itemId = z.number().int().positive();
      const songInput = z.object({
        id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
        title: z.string().min(1).max(500),
        artist: z.string().max(500),
      });
      function getPlaylist(id: number) {
        const playlist = db.select().from(playlists).where(eq(playlists.id, id)).get();
        if (!playlist) throw new TRPCError({ code: 'NOT_FOUND', message: 'Playlist not found' });
        return {
          ...playlist,
          songs: db
            .select()
            .from(playlistSongs)
            .where(eq(playlistSongs.playlistId, id))
            .orderBy(playlistSongs.position)
            .all(),
        };
      }
      function replacePlaylistSongs(id: number, rows: ReturnType<typeof getPlaylist>['songs']) {
        db.transaction((tx) => {
          tx.delete(playlistSongs).where(eq(playlistSongs.playlistId, id)).run();
          if (rows.length)
            tx.insert(playlistSongs)
              .values(rows.map((row, index) => ({ ...row, position: index })))
              .run();
        });
      }
      /** YouTube failures reach the client as one short message, never the library's own text. */
      async function publicList(id: string) {
        try {
          return await youtube.playlist(id);
        } catch {
          throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Playlist unavailable' });
        }
      }
      async function playSongs(tracks: Song[]) {
        const first = tracks[0];
        if (!first) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Playlist is empty' });
        await schedule(async () => {
          try {
            await ipc.request(['get_property', 'idle-active']);
          } catch {
            const started = await run('systemctl', ['--user', 'start', 'hub-music']);
            if (started.code !== 0)
              throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
            let ready = false;
            for (let attempt = 0; attempt < 10; attempt++) {
              try {
                await ipc.request(['get_property', 'idle-active']);
                ready = true;
                break;
              } catch {
                await new Promise((resolve) => setTimeout(resolve, 100));
              }
            }
            if (!ready) throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
          }
          try {
            currentPos = 0;
            await ipc.request(loadSong(first, 'replace'));
            await ipc.request(['set_property', 'pause', false]);
            generation++;
            appended = null;
            pendingError = false;
            setQueue(queueReducer(queue, { type: 'load', songs: tracks }));
            for (const song of tracks) songs.set(song.id, song);
            armHistory();
            await live.notify();
            await appendNext();
          } catch {
            throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
          }
        });
      }
      return {
        router: router({
          playlists: protectedProcedure.query(() => {
            const rows = db.select().from(playlists).orderBy(desc(playlists.createdAt)).all();
            return rows.map((row) => {
              const total = db
                .select({ n: count() })
                .from(playlistSongs)
                .where(eq(playlistSongs.playlistId, row.id))
                .get()?.n;
              const first = db
                .select({ id: playlistSongs.id })
                .from(playlistSongs)
                .where(eq(playlistSongs.playlistId, row.id))
                .orderBy(asc(playlistSongs.position))
                .limit(4)
                .all();
              return { ...row, count: total ?? 0, covers: first.map((song) => songCoverUrl(song.id)) };
            });
          }),
          findPlaylists: protectedProcedure
            .meta({
              label: 'Cerca playlist',
              description:
                'List saved music playlists matching an optional name filter (or all saved playlists when omitted), returning id, name and track count.',
              pageOnly: true,
              assistantRead: true,
            })
            .input(z.object({ query: z.string().trim().max(200).optional() }).default({}))
            .query(({ input }) => {
              const needle = input.query?.toLowerCase() ?? '';
              const rows = db.select().from(playlists).orderBy(desc(playlists.createdAt)).all();
              const matched = needle ? rows.filter((row) => row.name.toLowerCase().includes(needle)) : rows;
              return {
                total: matched.length,
                playlists: matched.slice(0, 20).map((row) => ({
                  id: row.id,
                  name: row.name,
                  count:
                    db.select({ n: count() }).from(playlistSongs).where(eq(playlistSongs.playlistId, row.id)).get()
                      ?.n ?? 0,
                })),
              };
            }),
          searchPlaylists: protectedProcedure
            .input(z.object({ query: z.string().min(1).max(200) }))
            .query(async ({ input }) => {
              try {
                return (await youtube.searchPlaylists(input.query)).filter(
                  (item) => publicPlaylistId.safeParse(item.id).success,
                );
              } catch {
                throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Playlist search unavailable' });
              }
            }),
          publicPlaylist: protectedProcedure.input(z.object({ id: publicPlaylistId })).query(async ({ input }) => {
            try {
              const list = await youtube.playlist(input.id);
              const valid = list.songs.filter((song) => songInput.shape.id.safeParse(song.id).success);
              return { title: list.title, songs: valid.map(publicSong) };
            } catch {
              throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Playlist unavailable' });
            }
          }),
          playPublicPlaylist: protectedProcedure
            .meta({
              label: 'Riproduci playlist pubblica',
              description: 'Play a public playlist',
              runsOn: 'capability:desktop',
            })
            .input(z.object({ id: publicPlaylistId }))
            .mutation(async ({ input }) => {
              const list = await publicList(input.id);
              return playSongs(list.songs.filter((song) => songInput.shape.id.safeParse(song.id).success));
            }),
          savePublicPlaylist: protectedProcedure
            .meta({ label: 'Salva playlist', description: 'Save a public playlist' })
            .input(z.object({ id: publicPlaylistId }))
            .mutation(async ({ input }) => {
              const list = await publicList(input.id);
              const name = z.string().trim().min(1).max(200).catch('Playlist').parse(list.title);
              const valid = list.songs.filter(
                (song) =>
                  songInput.safeParse({
                    id: song.id,
                    title: song.title,
                    artist: song.artists.map((artist) => artist.name).join(', '),
                  }).success,
              );
              return db.transaction((tx) => {
                const created = tx.insert(playlists).values({ name, createdAt: Date.now() }).returning().get();
                if (valid.length)
                  tx.insert(playlistSongs)
                    .values(
                      valid.map((song, index) => ({
                        playlistId: created.id,
                        position: index,
                        id: song.id,
                        title: song.title,
                        artist: song.artists.map((artist) => artist.name).join(', '),
                        addedAt: Date.now(),
                      })),
                    )
                    .run();
                return created;
              });
            }),
          playlist: protectedProcedure.input(z.object({ id: playlistId })).query(({ input }) => {
            const playlist = getPlaylist(input.id);
            return {
              ...playlist,
              songs: playlist.songs.map((song) => ({
                ...song,
                seconds: knownSeconds(song.id),
                cover: songCoverUrl(song.id),
              })),
            };
          }),
          playSongs: protectedProcedure
            .meta({
              label: 'Riproduci brani',
              description: 'Play a list of tracks',
              runsOn: 'capability:desktop',
            })
            .input(z.object({ songs: z.array(songInput).min(1).max(500) }))
            .mutation(({ input }) =>
              playSongs(
                input.songs.map((song) => {
                  const cached = songs.get(song.id);
                  return {
                    ...(cached?.album !== undefined && { album: cached.album }),
                    ...(cached?.seconds !== undefined && { seconds: cached.seconds }),
                    ...(cached?.cover !== undefined && { cover: cached.cover }),
                    id: song.id,
                    title: song.title,
                    artists: song.artist ? [{ name: song.artist }] : [],
                  };
                }),
              ),
            ),
          playPlaylist: protectedProcedure
            .meta({ label: 'Riproduci playlist', description: 'Play a playlist' })
            .input(z.object({ id: playlistId }))
            .mutation(async ({ input }) => {
              const rows = getPlaylist(input.id).songs;
              if (rows.length === 0) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Playlist is empty' });
              if (invokeAction) {
                await invokeAction('music.playSongs', {
                  songs: rows.map(({ id, title, artist }) => ({ id, title, artist })),
                });
                return;
              }
              await playSongs(
                rows.map((song) => ({
                  id: song.id,
                  title: song.title,
                  artists: song.artist ? [{ name: song.artist }] : [],
                })),
              );
            }),
          createPlaylist: protectedProcedure
            .meta({ label: 'Crea playlist', description: 'Create a playlist' })
            .input(z.object({ name: z.string().trim().min(1).max(200) }))
            .mutation(({ input }) =>
              db.insert(playlists).values({ name: input.name, createdAt: Date.now() }).returning().get(),
            ),
          renamePlaylist: protectedProcedure
            .meta({ label: 'Rinomina playlist', description: 'Rename a playlist' })
            .input(z.object({ id: playlistId, name: z.string().trim().min(1).max(200) }))
            .mutation(({ input }) => {
              getPlaylist(input.id);
              db.update(playlists).set({ name: input.name }).where(eq(playlists.id, input.id)).run();
            }),
          deletePlaylist: protectedProcedure
            .meta({ label: 'Elimina playlist', description: 'Delete a playlist', danger: true })
            .input(z.object({ id: playlistId, confirmed: z.literal(true) }))
            .mutation(({ input }) => {
              getPlaylist(input.id);
              db.delete(playlists).where(eq(playlists.id, input.id)).run();
            }),
          addToPlaylist: protectedProcedure
            .meta({ label: 'Aggiungi a playlist', description: 'Add a track to a playlist' })
            .input(songInput.extend({ playlistId }))
            .mutation(({ input }) => {
              const list = getPlaylist(input.playlistId);
              db.insert(playlistSongs)
                .values({ ...input, position: list.songs.length, addedAt: Date.now() })
                .run();
            }),
          removePlaylistSong: protectedProcedure
            .meta({ label: 'Rimuovi brano', description: 'Remove a playlist track' })
            .input(z.object({ playlistId, itemId }))
            .mutation(({ input }) => {
              const rows = getPlaylist(input.playlistId).songs;
              const index = rows.findIndex((row) => row.itemId === input.itemId);
              if (index < 0) throw new TRPCError({ code: 'NOT_FOUND' });
              rows.splice(index, 1);
              replacePlaylistSongs(input.playlistId, rows);
            }),
          movePlaylistSong: protectedProcedure
            .meta({ label: 'Sposta brano', description: 'Reorder a playlist track' })
            .input(z.object({ playlistId, itemId, toItemId: itemId }))
            .mutation(({ input }) => {
              const rows = getPlaylist(input.playlistId).songs;
              const from = rows.findIndex((row) => row.itemId === input.itemId);
              const to = rows.findIndex((row) => row.itemId === input.toItemId);
              if (from < 0 || to < 0) throw new TRPCError({ code: 'NOT_FOUND' });
              const [row] = rows.splice(from, 1);
              if (row) rows.splice(to, 0, row);
              replacePlaylistSongs(input.playlistId, rows);
            }),
          favorites: protectedProcedure.query(() => db.select().from(favorites).orderBy(desc(favorites.addedAt)).all()),
          history: protectedProcedure.query(() => latestPlays(200)),
          recordPlayed: protectedProcedure
            .meta({
              label: 'Registra ascolto',
              description: 'Record a played track in history',
              nodeReport: true,
              pageOnly: true,
            })
            .input(
              z.object({
                id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
                title: z.string().min(1).max(500),
                artist: z.string().max(500),
                cover: z.string().max(2048).nullable(),
                playedAt: z.number().int().nonnegative(),
              }),
            )
            .mutation(({ input }) => {
              insertHistory(input);
            }),
          /** The last five distinct songs with their covers, for the Ascolta tiles. */
          recent: protectedProcedure.query(async () => {
            return Promise.all(
              latestPlays(5).map(async ({ id, title, artist, cover: stored }) => {
                // Rows from before the cover column ask YouTube once for the song's artwork and keep it.
                const source = stored ?? (await artworkOf(id));
                if (!stored && source) db.update(history).set({ cover: source }).where(eq(history.id, id)).run();
                return {
                  id,
                  title,
                  artist,
                  cover: tileCoverUrl(id),
                };
              }),
            );
          }),
          suggestions: protectedProcedure.query(async () => {
            const allFavorites = db.select().from(favorites).all();
            const recentHistory = db.select().from(history).orderBy(desc(history.playedAt)).limit(500).all();
            const computed = computeSuggestions(allFavorites, recentHistory, Date.now());
            const similar = computed.topArtist ? await similarFor(computed.topArtist) : null;
            return {
              again: computed.again.map((song) => ({
                ...song,
                cover: tileCoverUrl(song.id),
              })),
              radios: computed.radios.map(({ artist, seed }) => ({
                artist,
                seed: {
                  ...seed,
                  cover: tileCoverUrl(seed.id),
                },
              })),
              similar,
            };
          }),
          toggleFavorite: protectedProcedure
            .meta({ label: 'Preferito', description: 'Toggle a favorite track' })
            .input(
              z.object({
                id: z.string().regex(/^[A-Za-z0-9_-]{11}$/),
                title: z.string().min(1).max(500),
                artist: z.string().max(500),
              }),
            )
            .mutation(({ input }) => {
              const existing = db.select().from(favorites).where(eq(favorites.id, input.id)).get();
              if (existing) db.delete(favorites).where(eq(favorites.id, input.id)).run();
              else
                db.insert(favorites)
                  .values({ ...input, addedAt: Date.now() })
                  .run();
            }),
          queue: protectedProcedure.meta({ runsOn: 'capability:desktop' }).query(publicQueue),
          onQueue: protectedProcedure
            .meta({ runsOn: 'capability:desktop' })
            .subscription(({ signal }) => live.subscribe(signal)),
          artist: protectedProcedure
            .input(z.object({ id: z.string().regex(/^UC[A-Za-z0-9_-]{22}$/) }))
            .query(async ({ input }) => {
              try {
                const artist = await youtube.artist(input.id);
                for (const song of artist.songs) songs.set(song.id, song);
                return {
                  ...artist,
                  banner: registerArtistCover(artist.banner),
                  songs: artist.songs.map(publicSong),
                  albums: artist.albums.map((album) => ({
                    ...album,
                    cover: registerArt(album.cover ? [album.cover] : []),
                  })),
                };
              } catch {
                throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music artist unavailable' });
              }
            }),
          skip: protectedProcedure
            .meta({ label: 'Salta brano', description: 'Skip to the next radio track', runsOn: 'capability:desktop' })
            .mutation(async () => {
              await schedule(async () => {
                try {
                  cancelHistory();
                  await ipc.request(['playlist-next']);
                  await ipc.request(['set_property', 'pause', false]);
                } catch {
                  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
                }
              });
            }),
          stop: protectedProcedure
            .meta({
              label: 'Ferma musica',
              description: 'Stop the music and clear the radio or playlist queue',
              runsOn: 'capability:desktop',
            })
            .mutation(async () => {
              await schedule(async () => {
                try {
                  cancelHistory();
                  // A refill or a late append of the old queue must not start the music again.
                  generation++;
                  appended = null;
                  currentPos = -1;
                  setQueue(queueReducer(queue, { type: 'stop' }));
                  await ipc.request(['stop']);
                  await ipc.request(['playlist-clear']);
                  await live.notify();
                } catch {
                  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
                }
              });
            }),
          search: protectedProcedure.input(z.object({ query: z.string().min(1).max(200) })).query(async ({ input }) => {
            try {
              const result = await youtube.search(input.query);
              if (result.dropped) log.warn({ dropped: result.dropped }, 'Music search dropped incomplete songs');
              for (const song of result.songs) songs.set(song.id, song);
              return result.songs.map(publicSong);
            } catch {
              throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music search unavailable' });
            }
          }),
          prepare: protectedProcedure
            .meta({
              label: 'Prepara brani',
              description: 'Resolve stream addresses ahead for up to three visible track ids',
              palette: false,
              assistant: false,
              runsOn: 'capability:desktop',
            })
            .input(z.object({ ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{11}$/)).max(3) }))
            .mutation(({ input }) => {
              prewarmGeneration++;
              prewarmQueue = [...new Set(input.ids)];
              void pumpStreams();
            }),
          play: protectedProcedure
            .meta({
              label: 'Riproduci brano',
              description: 'Play a YouTube Music track by video id',
            })
            .input(z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{11}$/) }))
            .mutation(async ({ input }) => {
              const saved =
                db.select().from(favorites).where(eq(favorites.id, input.id)).get() ??
                db.select().from(history).where(eq(history.id, input.id)).orderBy(desc(history.playedAt)).get();
              const song =
                songs.get(input.id) ??
                (saved
                  ? { id: saved.id, title: saved.title, artists: saved.artist ? [{ name: saved.artist }] : [] }
                  : { id: input.id, title: input.id, artists: [] });
              if (invokeAction) {
                await invokeAction('music.playSongs', {
                  songs: [
                    {
                      id: song.id,
                      title: (song.title.trim() || song.id).slice(0, 500),
                      artist: song.artists
                        .map((artist) => artist.name)
                        .join(', ')
                        .slice(0, 500),
                    },
                  ],
                });
                return;
              }
              await playSongs([song]);
            }),
          playByName: protectedProcedure
            .meta({
              label: 'Riproduci per nome',
              description:
                'Search YouTube Music by song title or artist and play it in Hub music player only (never browser media). Plays immediately on a single match; returns candidate matches when ambiguous or none when not found.',
              runsOn: 'capability:desktop',
            })
            .input(z.object({ query: z.string().trim().min(1).max(200) }))
            .mutation(async ({ input }) => {
              let result;
              try {
                result = await youtube.search(input.query);
              } catch {
                throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music search unavailable' });
              }
              if (result.dropped) log.warn({ dropped: result.dropped }, 'Music search dropped incomplete songs');
              const valid = result.songs.filter((song) => songInput.shape.id.safeParse(song.id).success);
              for (const song of valid) songs.set(song.id, song);
              const summarize = (song: (typeof valid)[number]) => ({
                id: song.id,
                title: song.title,
                artist: song.artists.map((artist) => artist.name).join(', '),
              });
              const first = valid[0];
              if (!first) return { status: 'none' as const, query: input.query, matches: [] };
              if (valid.length === 1) {
                await playSongs([first]);
                return { status: 'playing' as const, song: summarize(first) };
              }
              return { status: 'multiple' as const, query: input.query, matches: valid.slice(0, 5).map(summarize) };
            }),
          setVolume: protectedProcedure
            .meta({
              label: 'Volume musica',
              description: 'Set the music volume (0 to 100), not the system volume',
              runsOn: 'capability:desktop',
            })
            .input(z.object({ volume: z.number().int().min(0).max(100) }))
            .mutation(async ({ input }) => {
              await schedule(async () => {
                try {
                  await ipc.request(['set_property', 'volume', input.volume]);
                  db.insert(settings)
                    .values({ key: 'volume', value: input.volume })
                    .onConflictDoUpdate({ target: settings.key, set: { value: input.volume } })
                    .run();
                } catch {
                  throw new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Music player unavailable' });
                }
              });
            }),
          state: protectedProcedure.meta({ runsOn: 'capability:desktop' }).query(async () => {
            try {
              const idle = await ipc.request(['get_property', 'idle-active']);
              const level = await ipc.request(['get_property', 'volume']).catch(() => null);
              const volume = typeof level === 'number' ? Math.round(level) : null;
              if (idle === true) return { available: true, volume, playing: null };
              const path = await ipc.request(['get_property', 'path']);
              let id: string | null = null;
              try {
                const url = typeof path === 'string' ? new URL(path) : null;
                if (url?.hostname === 'music.youtube.com') id = url.searchParams.get('v');
              } catch {
                return { available: true, volume, playing: null };
              }
              const song = id ? songs.get(id) : undefined;
              // Keep state inline: runsOn capability:desktop crosses the PC link, where peer memory is separate.
              if (song) return { available: true, volume, playing: { ...song, cover: await cover(song.cover) } };
              if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) return { available: true, volume, playing: null };
              const title = await ipc.request(['get_property', 'media-title']);
              const metadata = await ipc.request(['get_property', 'metadata']).catch(() => null);
              if (typeof title !== 'string' || !title) return { available: true, volume, playing: null };
              const artist = metadata && typeof metadata === 'object' && 'artist' in metadata ? metadata.artist : null;
              return {
                available: true,
                volume,
                playing: { id, title, artists: typeof artist === 'string' ? [{ name: artist }] : [], cover: null },
              };
            } catch {
              return { available: false, volume: null, playing: null };
            }
          }),
        }),
        routes: (scope) => registerMusicCoverRoute(scope, readCoverById, readArtById),
        close: () => {
          generation++;
          prewarmGeneration++;
          prewarmQueue = [];
          cancelHistory();
          ipc.events.off('event', onEvent);
          ipc.close();
        },
      };
    },
  });
}
export const musicModule = createMusicModule();

export default musicModule;
