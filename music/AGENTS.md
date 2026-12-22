# Music (server)

- Music is a catalog module. `test-server.ts` injects the module definition and scoped routes into the core test server with fake YouTube/mpv dependencies. `package.json` and the module lockfile own `youtubei.js`.
- Music follows mpv's `start-file` and keeps one upcoming song in its playlist; the IPC fake must emit playlist events for skip to update the queue. `followStart` ignores the start-file of mpv's current index (`currentPos`): a playlist can hold one song twice in a row, so matching the next song by URL alone advanced the queue on the first copy's own start (23f). YouTube calls that a mutation awaits go through a wrapper that answers 503 with a fixed message (`publicList`), never the library's text.
- Music volume is mpv's own `volume` property: `music.setVolume` (zod int 0..100, `schedule`d, 503 on IPC failure) sets it, `music.state` reports `volume` (null when mpv is unreachable). mpv allows up to 130 (`--volume-max`) but Hub's slider is 0..100. The system volume stays in the `audio` module. Fakes (`test-wiring.ts`, `e2e/root/music/server.ts`) keep a volume; the private fake owns its state.
- `music.suggestions` computes Riascolta and Radio da purely from local `favorites` and `history` (`suggestions.ts`; returns empty lists when `history` is empty), resolves Simili a via `youtube.ts` (`searchArtists` + `mapRelated`, tested against `fixtures/artist.json`), caches related artists in-memory per normalized artist for 6 hours (capped at 50 entries, errors uncached and yielding `similar: null`), and proxies all covers.
- `GET /m/music/cover/:id` (`cover-route.ts`, mounted by the module routes hook) serves binary covers (latest stored `history.cover` at `w226-h226`, fallback `mqdefault.jpg`) from the shared `covers` binary cache (`CoverImage`) with `nosniff`, `Cross-Origin-Resource-Policy: same-origin`, `Sec-Fetch-Site: cross-site` refusal, and loopback/device auth; when `music` is off it answers 404.
- `music.queue` and `music.onQueue` name each cover by that address, never as a data URI: they cross the PC link, which carries 1 MiB a message, and 37 songs with inline covers were 4.4 MB (2026-12-22: Media on the phone loaded forever). Anything else with `runsOn: capability:desktop` must stay small too.

# Music (web)

- Media music uses `favorite.tsx` for the current song and list rows; its three-view `ButtonGroup` in `search.tsx` is the extension point for playlists.
- Musica page (step 48, `page.tsx`): one fill surface, responsive library column (`clamp(10rem, 22vw, 21rem)`) and one content view split by a dashed line, no inner panel (zone-pages exempts Media from the panel count). View state is local (`library`, `playlistId`, `artistId`, `query`); a library entry clears search and artist. `SongRow` plays through a stretched title button (`after:inset-0`), everything else on the row sits at `z-10`. Shared pieces live in `parts.tsx` (no imports of other music files, to avoid import cycles with `songs.tsx` and `add-to-playlist.tsx`). Tailwind v4 adds `content` to `after:` itself: the token guard rejects `after:content-['']` and `aria-[...]` variants, use a conditional class.
- `SavedSongs` (Preferiti and Cronologia in `page.tsx`) passes `/m/music/cover/:id` to `CoverTile` (`lazy`), keeping `music.favorites` and `music.history` JSON lightweight and falling back to the note icon when a lazy cover 404s; the generic `/m` proxy handles development and preview.
- Ascolta (`listen.tsx`, step 79): renders `"Per te"` from `music.suggestions` above recent songs with three 6-column `ListenTile` rows (`Riascolta`, `Radio da`, `Simili a`), omitting any empty row and hiding the section when history is empty; `Listen` owns the pane's single `overflow-y-auto` scroller above `pb-2xl`.

- `ui.tsx` contributes the Media fill tab, floating player and large-widget `mediaUpcoming` content; core Media supplies its fallback when no module contributes a tab. `e2e/root/music` owns all Music IPC/YouTube/artwork fixtures, with no live network or desktop commands.

- `server.test.ts` preserves registry metadata/schema coverage for all Music mutations and rejects playlist deletion without explicit confirmation. Core router counts exclude Music.

- `mpv-ipc.ts` connects on startup and retries idle disconnects; close cancels retries. Radio refill runs outside the serialized player queue and applies only within its generation. Playlist edits address persistent `itemId` values (including duplicate songs), never positions; preserve those IDs when rewriting dense positions.

- Large list scrollers in `page.tsx`, `listen.tsx`, `search.tsx`, `playlists.tsx` and `artist.tsx` own stable gutters. Right-column scrollers use `-mr-lg pr-xl` so the scrollbar sits on the outer Media surface edge while content keeps the same inset; keep left/library column scrollers with `pr-xs`. Keep the outer Media surface unclipped for its floating player; rectangular inner lists need no rounded mask. `e2e/pane-layout.spec.ts` walks every large view at three desktop sizes.

- `e2e/music-layout.spec.ts` explicitly stops the Music queue before the playlist baseline: functional playlist tests leave a current song, and live queue updates bypass query mocks. Keep the seeded-current-song regression and reset; do not rebaseline contaminated player actions.

- Artist song rows reduce their gaps below 1920 px so the title button retains usable width alongside duration and actions at 1440 px (`e2e/149c.spec.ts`). `music-for-you` is an opt-in Panoramica widget, capped at four rows; it adds no Deck placement.

- Musica has no spacer row: its floating player sits at the bottom; the ball starts by the rail, so the top right of the content is free. Used by Musica: `MusicPlayer` is `absolute -bottom-touch left-1/2 w-5/6 -translate-x-1/2` against the surface (the page root is a fragment, not `relative`), and the float surface has no bottom padding: each list scroller carries `pb-dock-clear-player`, so the lists run to the surface's bottom edge under the player and their last row still scrolls clear of it (owner, 2026-12-02).

- The Music PageSurface remains `float`, unlike plain scrolling or multi-pane fill surfaces.
- Under 48rem `MusicPage` is one column: Ascolta holds the full player (`player-phone.tsx`, volume always visible), every other view the small one above the bottom pill. Per te and editing playlists stay on the desk.
