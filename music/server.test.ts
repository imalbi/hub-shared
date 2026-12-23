import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createDeviceSockets, createNodeSockets } from '../../apps/server/src/core/auth.ts';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { createFiles } from '../../apps/server/src/core/files.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createCapabilityRegistry, type DiscoveredDeps } from '../../apps/server/src/core/module.ts';
import { assistantActions } from '../../apps/server/src/core/assistant.ts';
import { listActions } from '../../apps/server/src/core/registry.ts';
import { router } from '../../apps/server/src/core/trpc.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { createMusicModule } from './server.ts';
import { buildServer } from './test-server.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { calls, wiring } from './test-wiring.ts';

void test('public playlist rejects invalid ids before YouTube is called', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const response = await app.inject(
    '/trpc/music.publicPlaylist?input=' + encodeURIComponent(JSON.stringify({ id: '../bad' })),
  );
  assert.equal(response.statusCode, 400);
});

void test('public playlist play and save answer 503 without the YouTube error text', async (t) => {
  const youtube = {
    ...wiring.youtube,
    async playlist(): Promise<never> {
      throw new Error('upstream detail 1234');
    },
  };
  const app = buildServer({ dbPath: ':memory:', music: { ...wiring, youtube }, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  for (const path of ['playPublicPlaylist', 'savePublicPlaylist']) {
    const response = await app.inject({
      method: 'POST',
      url: `/trpc/music.${path}`,
      payload: { id: 'PLabc' },
      headers: { 'content-type': 'application/json' },
    });
    assert.equal(response.statusCode, 503, path);
    assert.equal(response.body.includes('upstream detail'), false, path);
  }
});

void test('playlists keep dense positions when songs are reordered and removed', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const mutate = (name: string, payload: object) => app.inject({ method: 'POST', url: `/trpc/music.${name}`, payload });
  const created = await mutate('createPlaylist', { name: 'Mix' });
  assert.equal(created.statusCode, 200);
  const playlistId = created.json().result.data.id;
  for (const [id, title] of [
    ['abcdefghijk', 'First'],
    ['00000000001', 'Second'],
    ['00000000002', 'Third'],
  ]) {
    assert.equal((await mutate('addToPlaylist', { playlistId, id, title, artist: 'Artist' })).statusCode, 200);
  }
  const initial = (
    await app.inject('/trpc/music.playlist?input=' + encodeURIComponent(JSON.stringify({ id: playlistId })))
  ).json().result.data.songs;
  const [first, second, third] = initial;
  assert.equal(
    (await mutate('movePlaylistSong', { playlistId, itemId: third.itemId, toItemId: first.itemId })).statusCode,
    200,
  );
  assert.equal((await mutate('removePlaylistSong', { playlistId, itemId: first.itemId })).statusCode, 200);
  // A stale browser action must never remove the row now occupying the old position.
  assert.equal((await mutate('removePlaylistSong', { playlistId, itemId: first.itemId })).statusCode, 404);
  assert.equal(
    (await mutate('movePlaylistSong', { playlistId, itemId: second.itemId, toItemId: first.itemId })).statusCode,
    404,
  );
  const list = await app.inject('/trpc/music.playlist?input=' + encodeURIComponent(JSON.stringify({ id: playlistId })));
  assert.deepEqual(
    list.json().result.data.songs.map(({ id, position }: { id: string; position: number }) => [id, position]),
    [
      ['00000000002', 0],
      ['00000000001', 1],
    ],
  );
});

void test('artist rejects invalid channel ids before accessing YouTube', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const response = await app.inject('/trpc/music.artist?input=' + encodeURIComponent(JSON.stringify({ id: 'bad' })));
  assert.equal(response.statusCode, 400);
});

void test('artist returns opaque art URLs for its banner and album art and keeps top songs for playback', async (t) => {
  calls.commands.length = 0;
  const webpBytes = Buffer.from('524946460400000057454250', 'hex');
  const app = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: {
      run: createFakeDesktop(),
      fetch: async () => new Response(webpBytes),
    },
  });
  t.after(() => app.close());
  const response = await app.inject(
    '/trpc/music.artist?input=' + encodeURIComponent(JSON.stringify({ id: 'UCabcdefghijklmnopqrstuv' })),
  );
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.includes('ytimg.com'), false);
  assert.equal(response.body.includes('data:'), false);
  const data = response.json().result.data;
  assert.match(data.banner ?? '', /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  assert.match(data.albums[0].cover ?? '', /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  const bannerRes = await app.inject(data.banner);
  assert.equal(bannerRes.statusCode, 200);
  assert.deepEqual(bannerRes.rawPayload, webpBytes);
  const albumRes = await app.inject(data.albums[0].cover);
  assert.equal(albumRes.statusCode, 200);
  assert.deepEqual(albumRes.rawPayload, webpBytes);
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  assert.equal((await app.inject('/trpc/music.queue')).json().result.data.current.title, 'Artist song');
});

void test('search and play validate and conceal remote artwork', async (t) => {
  calls.queries.length = 0;
  calls.commands.length = 0;
  const imageCommands: string[][] = [];
  const fakeDesktop = createFakeDesktop();
  const app = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: {
      run: (bin, args, options) => {
        if (bin === 'magick') imageCommands.push(args);
        return fakeDesktop(bin, args, options);
      },
      fetch: async () => new Response(Buffer.from('524946460400000057454250', 'hex')),
    },
  });
  t.after(() => app.close());
  calls.commands.push(['loadfile']);
  const resumed = await app.inject('/trpc/music.state');
  assert.equal(resumed.json().result.data.playing.id, 'abcdefghijk');
  assert.equal(resumed.json().result.data.playing.title, 'Song');
  calls.commands.length = 0;
  const search = await app.inject(
    '/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: '  a song  ' })),
  );
  assert.equal(search.statusCode, 200);
  assert.deepEqual(calls.queries, ['  a song  ']);
  assert.equal(search.body.includes('i.ytimg.com'), false);
  assert.equal(search.body.includes('data:'), false);
  const searchCover = search.json().result.data[0].cover;
  assert.match(searchCover ?? '', /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  assert.equal((await app.inject(searchCover)).statusCode, 200);
  assert.deepEqual(imageCommands, []);
  const play = (id: string) =>
    app.inject({
      method: 'POST',
      url: '/trpc/music.play',
      headers: { 'content-type': 'application/json' },
      payload: { id },
    });
  assert.equal((await play('bad')).statusCode, 400);
  assert.deepEqual(calls.commands, []);
  assert.equal((await play('abcdefghijk')).statusCode, 200);
  assert.deepEqual(
    calls.commands.filter((command) => command[0] === 'loadfile'),
    [
      ['loadfile', 'https://music.youtube.com/watch?v=abcdefghijk', 'replace', -1, { 'force-media-title': 'Song' }],
      ['loadfile', 'https://music.youtube.com/watch?v=00000000001', 'append', -1, { 'force-media-title': 'Brano 2' }],
    ],
  );
  // A paused mpv keeps its pause across loadfile, so play must also resume.
  assert.ok(
    calls.commands.some((command) => command[0] === 'set_property' && command[1] === 'pause' && command[2] === false),
  );
  const state = await app.inject('/trpc/music.state');
  assert.equal(state.json().result.data.available, true);
  assert.equal(state.json().result.data.playing.id, 'abcdefghijk');
});

void test('favorites toggle twice and retain metadata without the network', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const song = { id: 'abcdefghijk', title: 'Song', artist: 'Artist' };
  const toggle = () => app.inject({ method: 'POST', url: '/trpc/music.toggleFavorite', payload: song });
  assert.equal((await toggle()).statusCode, 200);
  const first = await app.inject('/trpc/music.favorites');
  assert.deepEqual(
    first.json().result.data.map(({ id, title, artist }: typeof song) => ({ id, title, artist })),
    [song],
  );
  assert.equal((await toggle()).statusCode, 200);
  assert.deepEqual((await app.inject('/trpc/music.favorites')).json().result.data, []);
});

void test('history records only after 30 seconds of playback, excluding paused time', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let playback = 0;
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return playback;
      return wiring.ipc.request(command);
    },
  };
  const app = buildServer({ dbPath: ':memory:', music: { ...wiring, ipc }, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  const history = async () => (await app.inject('/trpc/music.history')).json().result.data;
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(await history(), []);
  playback = 30;
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await history()).length, 1);
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal((await history()).length, 1);
});

void test('recent lists each song once, newest first, with tile cover addresses and no image download', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const fetched: string[] = [];
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { ...wiring, ipc },
    deps: {
      run: createFakeDesktop(),
      fetch: async (url) => {
        fetched.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
        return new Response(Buffer.from('524946460400000057454250', 'hex'));
      },
    },
  });
  t.after(() => app.close());
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  for (let listen = 0; listen < 2; listen++) {
    await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  assert.equal((await app.inject('/trpc/music.history')).json().result.data.length, 2);
  fetched.splice(0);
  const recentRes = await app.inject('/trpc/music.recent');
  assert.equal(recentRes.statusCode, 200);
  assert.equal(recentRes.body.includes('data:'), false);
  assert.ok(Buffer.byteLength(recentRes.body) < 20_000);
  assert.equal(fetched.length, 0);
  const recent = recentRes.json().result.data;
  assert.deepEqual(recent, [
    { id: 'abcdefghijk', title: 'Song', artist: 'Artist', cover: '/m/music/cover/abcdefghijk?size=tile' },
  ]);
  const coverRes = await app.inject(recent[0].cover);
  assert.equal(coverRes.statusCode, 200);
  assert.ok(fetched.includes('https://i.ytimg.com/cover'));
});

void test('history returns the latest 200 plays, newest first', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const app = buildServer({ dbPath: ':memory:', music: { ...wiring, ipc }, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  for (let listen = 0; listen < 205; listen++) {
    await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
    t.mock.timers.tick(30000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  const rows: { playedAt: number }[] = (await app.inject('/trpc/music.history')).json().result.data;
  assert.equal(rows.length, 200);
  assert.deepEqual(
    rows.map((row) => row.playedAt),
    rows.map((row) => row.playedAt).toSorted((a, b) => b - a),
  );
});

void test('a recent song with no stored cover asks YouTube for its artwork once and keeps it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  calls.covers.length = 0;
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const youtube = {
    ...wiring.youtube,
    async search() {
      return { songs: [{ id: 'abcdefghijk', title: 'Song', artists: [{ name: 'Artist' }] }], dropped: 0 };
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: { run: createFakeDesktop(), fetch: async () => new Response(Buffer.from('524946460400000057454250', 'hex')) },
  });
  t.after(() => app.close());
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const first = (await app.inject('/trpc/music.recent')).json().result.data;
  assert.equal(first[0].cover, '/m/music/cover/abcdefghijk?size=tile');
  await app.inject('/trpc/music.recent');
  assert.deepEqual(calls.covers, ['abcdefghijk']);
});

void test('skipping before 30 seconds leaves the song out of history', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const app = buildServer({ dbPath: ':memory:', music: { ...wiring, ipc }, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(29000);
  await app.inject({ method: 'POST', url: '/trpc/music.skip', payload: {} });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual((await app.inject('/trpc/music.history')).json().result.data, []);
});

void test('the playlist list reports each count and up to four covers from the first songs', async (t) => {
  const app = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: {
      run: createFakeDesktop(),
      fetch: async () => new Response(Buffer.from('524946460400000057454250', 'hex')),
    },
  });
  t.after(() => app.close());
  const mutate = (name: string, payload: object) => app.inject({ method: 'POST', url: `/trpc/music.${name}`, payload });
  const empty = (await mutate('createPlaylist', { name: 'Vuota' })).json().result.data.id;
  const full = (await mutate('createPlaylist', { name: 'Piena' })).json().result.data.id;
  for (let i = 0; i < 6; i++)
    await mutate('addToPlaylist', { playlistId: full, id: String(i).padStart(11, '0'), title: `S${i}`, artist: '' });
  const rows: { id: number; count: number; covers: string[] }[] = (await app.inject('/trpc/music.playlists')).json()
    .result.data;
  const own = (id: number) => rows.find((row) => row.id === id);
  assert.deepEqual([own(empty)?.count, own(empty)?.covers], [0, []]);
  assert.equal(own(full)?.count, 6);
  assert.deepEqual(own(full)?.covers, [
    '/m/music/cover/00000000000',
    '/m/music/cover/00000000001',
    '/m/music/cover/00000000002',
    '/m/music/cover/00000000003',
  ]);
  // The open playlist gives every row its own cover address, never inline bytes or the remote URL.
  const opened = await app.inject('/trpc/music.playlist?input=' + encodeURIComponent(JSON.stringify({ id: full })));
  const songs: { id: string; cover: string | null }[] = opened.json().result.data.songs;
  assert.equal(songs.length, 6);
  assert.ok(songs.every((song) => song.cover === `/m/music/cover/${song.id}`));
  assert.equal(opened.body.includes('data:'), false);
  assert.equal(opened.body.includes('ytimg.com'), false);
});

void test('the queue points at each cover instead of carrying it, so a long one still fits the PC link', async (t) => {
  const app = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: { run: createFakeDesktop(), fetch: async () => new Response(Buffer.from('524946460400000057454250', 'hex')) },
  });
  t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  const answer = await app.inject('/trpc/music.queue');
  assert.equal(answer.json().result.data.current.cover, '/m/music/cover/abcdefghijk');
  assert.equal(answer.body.includes('data:image'), false);
});

void test('the queue names the song a radio started from, and no seed after a playlist', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const mutate = (name: string, payload: object) => app.inject({ method: 'POST', url: `/trpc/music.${name}`, payload });
  const seed = async () => (await app.inject('/trpc/music.queue')).json().result.data.seed;
  assert.equal(await seed(), null);
  await mutate('play', { id: 'abcdefghijk' });
  assert.equal((await seed()).id, 'abcdefghijk');
  await mutate('playPublicPlaylist', { id: 'PLexample' });
  // The fake list has one song, so radio follows it: the seed is that song.
  assert.equal((await seed()).id, 'abcdefghijk');
});

void test('stop halts mpv, empties the queue and adds nothing to history', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  const before = calls.commands.length;
  const res = await app.inject({ method: 'POST', url: '/trpc/music.stop', payload: {} });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(
    calls.commands.slice(before).map((command) => command[0]),
    ['stop', 'playlist-clear'],
  );
  const queue = (await app.inject('/trpc/music.queue')).json().result.data;
  assert.equal(queue.current, null);
  assert.deepEqual(queue.upcoming, []);
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual((await app.inject('/trpc/music.history')).json().result.data, []);
});

void test('suggestions returns empty when history is empty and enforces auth', async (t) => {
  let searchCalls = 0;
  let relatedCalls = 0;
  const youtube = {
    ...wiring.youtube,
    async searchArtists() {
      searchCalls++;
      return wiring.youtube.searchArtists();
    },
    async relatedArtists() {
      relatedCalls++;
      return wiring.youtube.relatedArtists();
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { ...wiring, youtube },
    deps: { run: createFakeDesktop() },
    isLoopback: () => false,
  });
  t.after(() => app.close());
  assert.equal((await app.inject('/trpc/music.suggestions')).statusCode, 401);

  const loopbackApp = buildServer({
    dbPath: ':memory:',
    music: { ...wiring, youtube },
    deps: { run: createFakeDesktop() },
  });
  t.after(() => loopbackApp.close());
  await loopbackApp.inject({
    method: 'POST',
    url: '/trpc/music.toggleFavorite',
    payload: { id: 'FAV00000001', title: 'Fav', artist: 'Artist' },
  });
  const response = await loopbackApp.inject('/trpc/music.suggestions');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().result.data, { again: [], radios: [], similar: null });
  assert.equal(searchCalls, 0);
  assert.equal(relatedCalls, 0);
});

void test('M5: suggestions returns similar null on failing getArtist, search failure, or non-matching artist', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 10, 20, 12, 0, 0) });
  let mode: 'throw-related' | 'throw-search' | 'no-match' = 'throw-related';
  let searchCalls = 0;
  let relatedCalls = 0;
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const youtube = {
    ...wiring.youtube,
    async searchArtists() {
      searchCalls++;
      if (mode === 'throw-search') throw new Error('search failed');
      if (mode === 'no-match') return [{ id: 'UC0000000000000000000099', name: 'Different Artist' }];
      return [{ id: 'UCabcdefghijklmnopqrstuv', name: 'Artist' }];
    },
    async relatedArtists() {
      relatedCalls++;
      throw new Error('getArtist failed');
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: { run: createFakeDesktop(), fetch: async () => new Response(Buffer.from('524946460400000057454250', 'hex')) },
  });
  t.after(() => app.close());

  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await app.inject({
    method: 'POST',
    url: '/trpc/music.toggleFavorite',
    payload: { id: 'FAV00000001', title: 'Fav Song', artist: 'Other Artist' },
  });

  const modes: Array<'throw-related' | 'throw-search' | 'no-match'> = ['throw-related', 'throw-search', 'no-match'];
  for (const nextMode of modes) {
    mode = nextMode;
    searchCalls = 0;
    relatedCalls = 0;
    const response = await app.inject('/trpc/music.suggestions');
    assert.equal(response.statusCode, 200, nextMode);
    const data = response.json().result.data;
    assert.equal(data.similar, null, nextMode);
    assert.equal(data.again.length, 1, nextMode);
    assert.equal(data.radios.length, 1, nextMode);
    assert.equal(data.radios[0].artist, 'Artist', nextMode);
    assert.equal(searchCalls, 1, nextMode);
    if (nextMode !== 'throw-related') assert.equal(relatedCalls, 0, nextMode);
  }
});

void test('M6: suggestions caches related artists for 6 hours, caps at 6 and returns cover addresses under 20 KB without fetching images', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 10, 20, 12, 0, 0) });
  let searchCalls = 0;
  let relatedCalls = 0;
  const fetched: string[] = [];
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const youtube = {
    ...wiring.youtube,
    async searchArtists() {
      searchCalls++;
      return [{ id: 'UCabcdefghijklmnopqrstuv', name: 'Artist' }];
    },
    async relatedArtists() {
      relatedCalls++;
      return Array.from({ length: 8 }, (_, index) => ({
        id: `UC000000000000000000000${index}`,
        name: `Similar ${index}`,
        cover: `https://lh3.googleusercontent.com/similar-${index}`,
      }));
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: {
      run: createFakeDesktop(),
      fetch: async (url) => {
        fetched.push(typeof url === 'string' ? url : url instanceof URL ? url.href : url.url);
        return new Response(Buffer.from('524946460400000057454250', 'hex'));
      },
    },
  });
  t.after(() => app.close());

  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  await app.inject({
    method: 'POST',
    url: '/trpc/music.toggleFavorite',
    payload: { id: 'FAV00000001', title: 'Fav Song', artist: 'Other Artist' },
  });
  fetched.length = 0;

  const first = await app.inject('/trpc/music.suggestions');
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.includes('googleusercontent.com'), false);
  assert.equal(first.body.includes('ytimg.com'), false);
  assert.equal(first.body.includes('data:'), false);
  assert.ok(Buffer.byteLength(first.body) < 20_000);
  assert.deepEqual(fetched, []);
  const firstData = first.json().result.data;
  assert.equal(firstData.again[0].cover, '/m/music/cover/FAV00000001?size=tile');
  assert.equal(firstData.radios[0].seed.cover, '/m/music/cover/abcdefghijk?size=tile');
  assert.equal(firstData.similar.of, 'Artist');
  assert.equal(firstData.similar.artists.length, 6);
  const artists: { cover: string | null }[] = firstData.similar.artists;
  for (const artist of artists) {
    assert.match(artist.cover ?? '', /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  }
  assert.equal(searchCalls, 1);
  assert.equal(relatedCalls, 1);

  t.mock.timers.tick(5 * 60 * 60 * 1000);
  const second = await app.inject('/trpc/music.suggestions');
  assert.equal(second.statusCode, 200);
  assert.deepEqual(second.json().result.data.similar, firstData.similar);
  assert.equal(searchCalls, 1);
  assert.equal(relatedCalls, 1);

  t.mock.timers.tick(2 * 60 * 60 * 1000);
  const third = await app.inject('/trpc/music.suggestions');
  assert.equal(third.statusCode, 200);
  assert.equal(searchCalls, 2);
  assert.equal(relatedCalls, 2);
});

void test('GET /m/music/cover/:id enforces auth/origin, caches binary covers, falls back and returns 404 when off', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 10, 20, 12, 0, 0) });
  const webpBytes = Buffer.from('524946460400000057454250', 'hex');
  const fetched: string[] = [];
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const youtube = {
    ...wiring.youtube,
    async search(query: string) {
      if (query === 'stored404') {
        return {
          songs: [
            {
              id: 'stored40401',
              title: 'Stored 404',
              artists: [{ name: 'Artist' }],
              cover: 'https://lh3.googleusercontent.com/missing-stored=w60-h60-l90-rj',
            },
          ],
          dropped: 0,
        };
      }
      return {
        songs: [
          {
            id: 'abcdefghijk',
            title: 'Song',
            artists: [{ name: 'Artist' }],
            cover: 'https://lh3.googleusercontent.com/art=w60-h60-l90-rj',
          },
        ],
        dropped: 0,
      };
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: {
      run: createFakeDesktop(),
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        fetched.push(url);
        if (url.includes('missing-stored') || url.includes('missing0001')) return new Response(null, { status: 404 });
        return new Response(webpBytes);
      },
    },
  });
  t.after(() => app.close());

  assert.equal(
    (await app.inject({ url: '/m/music/cover/abcdefghijk', headers: { host: 'evil.example' } })).statusCode,
    421,
  );
  assert.equal((await app.inject('/m/music/cover/bad')).statusCode, 400);
  assert.equal((await app.inject({ url: '/m/music/cover/abcdefghijk', remoteAddress: '192.0.2.2' })).statusCode, 401);
  assert.equal(
    (await app.inject({ url: '/m/music/cover/abcdefghijk', headers: { origin: 'https://evil.example' } })).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ url: '/m/music/cover/abcdefghijk', headers: { 'sec-fetch-site': 'cross-site' } })).statusCode,
    403,
  );

  // Record two tracks in history: one with working stored cover, one with 404 stored cover.
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));

  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'stored404' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'stored40401' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  fetched.length = 0;

  const hit = await app.inject('/m/music/cover/abcdefghijk');
  assert.equal(hit.statusCode, 200);
  assert.match(hit.headers['content-type'] ?? '', /^image\/webp/);
  assert.equal(hit.headers['x-content-type-options'], 'nosniff');
  assert.equal(hit.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(hit.headers['cache-control'], 'private, max-age=86400');
  assert.deepEqual(hit.rawPayload, webpBytes);
  assert.deepEqual(fetched, ['https://lh3.googleusercontent.com/art=w226-h226-l90-rj']);

  // Cached on second request.
  const cached = await app.inject('/m/music/cover/abcdefghijk');
  assert.equal(cached.statusCode, 200);
  assert.deepEqual(cached.rawPayload, webpBytes);
  assert.equal(fetched.length, 1);

  // Track with no history falls back to mqdefault.jpg.
  const noHistory = await app.inject('/m/music/cover/nohist00001');
  assert.equal(noHistory.statusCode, 200);
  assert.equal(fetched.at(-1), 'https://i.ytimg.com/vi/nohist00001/mqdefault.jpg');

  // Track whose stored history cover returns 404 falls back to mqdefault.jpg.
  const storedFallback = await app.inject('/m/music/cover/stored40401');
  assert.equal(storedFallback.statusCode, 200);
  assert.deepEqual(fetched.slice(-2), [
    'https://lh3.googleusercontent.com/missing-stored=w226-h226-l90-rj',
    'https://i.ytimg.com/vi/stored40401/mqdefault.jpg',
  ]);

  // Unavailable upstream cover returns 404 without long-lived cache.
  const unavailable = await app.inject('/m/music/cover/missing0001');
  assert.equal(unavailable.statusCode, 404);
  assert.equal(unavailable.headers['cache-control'], 'no-store');

  // Tile size serves larger artwork (w544-h544 / hqdefault.jpg) and rejects unknown size values.
  assert.equal((await app.inject('/m/music/cover/abcdefghijk?size=')).statusCode, 400);
  assert.equal((await app.inject('/m/music/cover/abcdefghijk?size=large')).statusCode, 400);
  assert.equal((await app.inject('/m/music/cover/abcdefghijk?size=tile&size=tile')).statusCode, 400);
  const tileHit = await app.inject('/m/music/cover/abcdefghijk?size=tile');
  assert.equal(tileHit.statusCode, 200);
  assert.equal(tileHit.headers['cache-control'], 'private, max-age=86400');
  assert.equal(tileHit.headers['x-content-type-options'], 'nosniff');
  assert.equal(tileHit.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(fetched.at(-1), 'https://lh3.googleusercontent.com/art=w544-h544-l90-rj');
  const tileNoHistory = await app.inject('/m/music/cover/nohist00001?size=tile');
  assert.equal(tileNoHistory.statusCode, 200);
  assert.equal(fetched.at(-1), 'https://i.ytimg.com/vi/nohist00001/hqdefault.jpg');

  // Disabled music module returns 404.
  const offApp = buildServer({
    dbPath: ':memory:',
    deps: { run: createFakeDesktop() },
    config: { ...emptyConfig, modulesOff: ['music'] },
  });
  t.after(() => offApp.close());
  assert.equal((await offApp.inject('/m/music/cover/abcdefghijk')).statusCode, 404);
  assert.equal((await offApp.inject(`/m/music/art/${'A'.repeat(22)}`)).statusCode, 404);
});

void test('M2: GET /m/music/art/:id serves only server-issued opaque ids, enforces security headers, rejects unknown ids without fetching, and bounds memory', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.UTC(2026, 10, 20, 12, 0, 0) });
  const webpBytes = Buffer.from('524946460400000057454250', 'hex');
  const fetched: string[] = [];
  let artCounter = 0;
  const ipc = {
    ...wiring.ipc,
    async request(command: (string | number | boolean)[]) {
      if (command[1] === 'playback-time') return 30;
      return wiring.ipc.request(command);
    },
  };
  const youtube = {
    ...wiring.youtube,
    async relatedArtists() {
      return [
        {
          id: 'UC0000000000000000000001',
          name: 'Similar Artist',
          cover: 'https://lh3.googleusercontent.com/similar-art',
        },
      ];
    },
    async search() {
      artCounter++;
      return {
        songs: [
          {
            id: 'abcdefghijk',
            title: `Song ${artCounter}`,
            artists: [{ name: 'Artist' }],
            cover: `https://lh3.googleusercontent.com/item-${artCounter}`,
          },
        ],
        dropped: 0,
      };
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: {
      run: createFakeDesktop(),
      fetch: async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        fetched.push(url);
        return new Response(webpBytes);
      },
    },
  });
  t.after(() => app.close());

  const unknownPath = `/m/music/art/${'A'.repeat(22)}`;
  assert.equal((await app.inject({ url: unknownPath, headers: { host: 'evil.example' } })).statusCode, 421);
  assert.equal((await app.inject('/m/music/art/short')).statusCode, 400);
  assert.equal((await app.inject({ url: unknownPath, remoteAddress: '192.0.2.2' })).statusCode, 401);
  assert.equal((await app.inject({ url: unknownPath, headers: { origin: 'https://evil.example' } })).statusCode, 403);
  assert.equal((await app.inject({ url: unknownPath, headers: { 'sec-fetch-site': 'cross-site' } })).statusCode, 403);
  const unknown = await app.inject(
    `${unknownPath}?url=${encodeURIComponent('https://lh3.googleusercontent.com/evil')}`,
  );
  assert.equal(unknown.statusCode, 404);
  assert.equal(unknown.headers['cache-control'], 'no-store');
  assert.equal(fetched.length, 0);

  // Seed history so suggestions hands out a similar-artist art id.
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'song' })));
  await app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  t.mock.timers.tick(30000);
  await new Promise<void>((resolve) => setImmediate(resolve));
  const suggestions = (await app.inject('/trpc/music.suggestions')).json().result.data;
  const artPath: string = suggestions.similar.artists[0].cover;
  assert.match(artPath, /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  assert.equal(fetched.length, 0);

  const hit = await app.inject(artPath);
  assert.equal(hit.statusCode, 200);
  assert.match(hit.headers['content-type'] ?? '', /^image\/webp/);
  assert.equal(hit.headers['cache-control'], 'private, max-age=86400');
  assert.equal(hit.headers['x-content-type-options'], 'nosniff');
  assert.equal(hit.headers['cross-origin-resource-policy'], 'same-origin');
  assert.deepEqual(hit.rawPayload, webpBytes);
  assert.deepEqual(fetched, ['https://lh3.googleusercontent.com/similar-art']);

  // Evict the oldest id after handing out more than 2000 distinct art URLs.
  for (let i = 0; i < 2005; i++) {
    await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: `q${i}` })));
  }
  fetched.splice(0);
  const evicted = await app.inject(artPath);
  assert.equal(evicted.statusCode, 404);
  assert.equal(evicted.headers['cache-control'], 'no-store');
  assert.equal(fetched.length, 0);

  // A fresh server instance (restart) forgets all prior opaque ids and fetches nothing.
  const freshApp = buildServer({
    dbPath: ':memory:',
    music: { youtube, ipc },
    deps: {
      run: createFakeDesktop(),
      fetch: async (input) => {
        fetched.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
        return new Response(webpBytes);
      },
    },
  });
  t.after(() => freshApp.close());
  const restarted = await freshApp.inject(artPath);
  assert.equal(restarted.statusCode, 404);
  assert.equal(restarted.headers['cache-control'], 'no-store');
  assert.equal(fetched.length, 0);
});

void test('catalog actions retain their registry metadata and input schemas', async (t) => {
  const app = buildServer({ dbPath: ':memory:', deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const response = await app.inject('/trpc/registry.list');
  assert.equal(response.statusCode, 200);
  const actions: {
    path: string;
    kind: string;
    label: string;
    description: string;
    danger: boolean;
    schema: unknown;
  }[] = response.json().result.data;
  const own = actions.filter((action) => action.path.startsWith('music.'));
  assert.deepEqual(own.map((action) => action.path).toSorted(), [
    'music.addToPlaylist',
    'music.createPlaylist',
    'music.deletePlaylist',
    'music.movePlaylistSong',
    'music.play',
    'music.playByName',
    'music.playPlaylist',
    'music.playPublicPlaylist',
    'music.playSongs',
    'music.removePlaylistSong',
    'music.renamePlaylist',
    'music.savePublicPlaylist',
    'music.setVolume',
    'music.skip',
    'music.stop',
    'music.toggleFavorite',
  ]);
  for (const action of own) {
    assert.equal(action.kind, 'mutation');
    assert.ok(action.label.trim(), action.path);
    assert.ok(action.description.trim(), action.path);
    assert.equal(typeof action.danger, 'boolean', action.path);
    assert.ok('schema' in action, action.path);
  }
});

void test('deleting a playlist requires explicit confirmation', async (t) => {
  const app = buildServer({ dbPath: ':memory:', deps: { run: createFakeDesktop() } });
  t.after(() => app.close());
  const call = (input: object) => app.inject({ method: 'POST', url: '/trpc/music.deletePlaylist', payload: input });
  assert.equal((await call({ id: 999 })).statusCode, 412);
  assert.equal((await call({ id: 999, confirmed: false })).statusCode, 412);
  assert.equal((await call({ id: 999, confirmed: true })).statusCode, 404);
});

void test('a hanging radio refill cannot block stop or restore a stopped queue', async (t) => {
  let release: ((songs: Awaited<ReturnType<typeof wiring.youtube.upNext>>) => void) | undefined;
  const waiting = new Promise<Awaited<ReturnType<typeof wiring.youtube.upNext>>>((resolve) => {
    release = resolve;
  });
  const app = buildServer({
    dbPath: ':memory:',
    music: {
      ...wiring,
      youtube: { ...wiring.youtube, upNext: () => waiting },
    },
    deps: { run: createFakeDesktop() },
  });
  t.after(() => app.close());
  const play = app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id: 'abcdefghijk' } });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const stopped = await Promise.race([
    app.inject({ method: 'POST', url: '/trpc/music.stop', payload: {} }),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 200)),
  ]);
  release?.(await wiring.youtube.upNext());
  await play;
  assert.ok(stopped, 'stop must not wait for YouTube');
  assert.equal(stopped.statusCode, 200);
  assert.equal((await app.inject('/trpc/music.queue')).json().result.data.current, null);
});

void test('artist requests larger Google art with a capped fallback and never proxies other hosts', async (t) => {
  const fetched: string[] = [];
  const banner = 'https://lh3.googleusercontent.com/artist=w60-h60';
  const app = buildServer({
    dbPath: ':memory:',
    music: {
      ...wiring,
      youtube: {
        ...wiring.youtube,
        async artist() {
          return { name: 'Artist', banner, songs: [], albums: [{ title: 'Album', cover: 'https://example.org/art' }] };
        },
      },
    },
    deps: {
      run: createFakeDesktop(),
      fetch: async (url) => {
        const source = url instanceof Request ? url.url : url.toString();
        fetched.push(source);
        const bytes = Buffer.alloc(source.includes('w1080') ? 256 * 1024 + 1 : 12);
        Buffer.from('524946460400000057454250', 'hex').copy(bytes);
        return new Response(bytes);
      },
    },
  });
  t.after(() => app.close());
  const response = await app.inject(
    '/trpc/music.artist?input=' + encodeURIComponent(JSON.stringify({ id: 'UCabcdefghijklmnopqrstuv' })),
  );
  assert.equal(response.statusCode, 200);
  const data = response.json().result.data;
  assert.match(data.banner ?? '', /^\/m\/music\/art\/[A-Za-z0-9_-]{16,64}$/);
  assert.equal(data.albums[0].cover, null);
  assert.deepEqual(fetched, []);
  const bannerRes = await app.inject(data.banner);
  assert.equal(bannerRes.statusCode, 200);
  assert.deepEqual(fetched, [banner.replace('w60-h60', 'w1080-h1080'), banner]);
  assert.match(bannerRes.headers['content-type'] ?? '', /^image\/webp/);
});

void test('saved playlist exposes cached duration and leaves unknown duration absent', async (t) => {
  const app = buildServer({
    dbPath: ':memory:',
    music: {
      ...wiring,
      youtube: {
        ...wiring.youtube,
        async search() {
          return { dropped: 0, songs: [{ id: 'abcdefghijk', title: 'Known', artists: [], seconds: 123 }] };
        },
      },
    },
    deps: { run: createFakeDesktop(), fetch: async () => new Response('', { status: 404 }) },
  });
  t.after(() => app.close());
  await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'Known' })));
  const created = await app.inject({
    method: 'POST',
    url: '/trpc/music.createPlaylist',
    payload: { name: 'Durations' },
  });
  const id = created.json().result.data.id;
  for (const songId of ['abcdefghijk', '00000000001'])
    await app.inject({
      method: 'POST',
      url: '/trpc/music.addToPlaylist',
      payload: { playlistId: id, id: songId, title: 'Song', artist: '' },
    });
  const result = await app.inject('/trpc/music.playlist?input=' + encodeURIComponent(JSON.stringify({ id })));
  assert.equal(result.json().result.data.songs[0].seconds, 123);
  assert.equal(result.json().result.data.songs[1].seconds, undefined);
});

void test('playByName plays a single match in Hub music, asks on multiple matches, reports none, and leaves browser media untouched', async (t) => {
  calls.commands.length = 0;
  const desktop = createFakeDesktop();
  const playerctlCalls: string[][] = [];
  let matches: Array<{ id: string; title: string; artists: { name: string }[] }> = [
    { id: 'unethical01', title: 'UNETHICAL', artists: [{ name: 'Faouzia' }] },
  ];
  const app = buildServer({
    dbPath: ':memory:',
    config: { ...emptyConfig, assistant: { ...emptyConfig.assistant, enabled: true } },
    music: {
      ...wiring,
      youtube: {
        ...wiring.youtube,
        async search() {
          return { dropped: 0, songs: matches };
        },
      },
    },
    deps: {
      run: async (bin, args, options) => {
        if (bin === 'playerctl') playerctlCalls.push([bin, ...args]);
        return desktop(bin, args, options);
      },
      fetch: async () =>
        Response.json({
          usage: { prompt_tokens: 420 },
          choices: [
            {
              message: {
                content: '',
                tool_calls: [
                  { function: { name: 'music_playByName', arguments: JSON.stringify({ query: 'UNETHICAL' }) } },
                ],
              },
            },
          ],
        }),
    },
  });
  t.after(() => app.close());

  const one = (
    await app.inject({ method: 'POST', url: '/trpc/assistant.ask', payload: { text: 'riproduci UNETHICAL' } })
  ).json().result.data;
  assert.match(one.text ?? '', /UNETHICAL/);
  assert.equal(one.clarification, undefined);
  assert.ok(
    calls.commands.some(
      (cmd) =>
        cmd[0] === 'loadfile' && cmd[1] === 'https://music.youtube.com/watch?v=unethical01' && cmd[2] === 'replace',
    ),
  );

  calls.commands.length = 0;
  matches = [
    { id: 'unethical01', title: 'UNETHICAL', artists: [{ name: 'Faouzia' }] },
    { id: 'unethical02', title: 'UNETHICAL (Live)', artists: [{ name: 'Faouzia' }] },
  ];
  const two = (
    await app.inject({ method: 'POST', url: '/trpc/assistant.ask', payload: { text: 'riproduci UNETHICAL' } })
  ).json().result.data;
  assert.match(two.clarification ?? '', /UNETHICAL/);
  assert.match(two.clarification ?? '', /UNETHICAL \(Live\)/);
  assert.equal(
    calls.commands.some((cmd) => cmd[0] === 'loadfile'),
    false,
  );

  matches = [];
  const zero = (
    await app.inject({ method: 'POST', url: '/trpc/assistant.ask', payload: { text: 'riproduci UNETHICAL' } })
  ).json().result.data;
  assert.match(zero.text ?? '', /Nessun brano trovato/);
  assert.equal(zero.clarification, undefined);
  assert.equal(
    calls.commands.some((cmd) => cmd[0] === 'loadfile'),
    false,
  );

  assert.deepEqual(playerctlCalls, []);
});

void test('playback and player-state actions declare meta.runsOn capability:desktop while library actions stay local', () => {
  const noop = () => undefined;
  const silentLog: DiscoveredDeps['log'] = {
    level: 'info',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => silentLog,
  };
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const mod = createMusicModule(wiring).create({
    config: undefined,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.reject(new Error('unexpected fetch')),
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
    capabilities: createCapabilityRegistry(),
    trackJob: () => ({ id: 'job', log: () => {}, finish: () => {} }),
    seedSchedule: () => {},
  });
  try {
    // oxlint-disable-next-line no-underscore-dangle -- tRPC exposes procedure metadata only through _def
    const procedures: unknown = mod.router._def.procedures;
    const readRunsOn = (action: string) => {
      const proc: unknown = Reflect.get(Object(procedures), action);
      // oxlint-disable-next-line no-underscore-dangle -- tRPC exposes procedure metadata only through _def
      const def: unknown = proc && typeof proc === 'function' && '_def' in proc ? proc._def : undefined;
      const meta: unknown = def && typeof def === 'object' && 'meta' in def ? def.meta : undefined;
      return meta && typeof meta === 'object' && 'runsOn' in meta ? meta.runsOn : undefined;
    };
    const allActions = Object.keys(Object(procedures));
    const capabilityActions = allActions.filter((action) => readRunsOn(action) === 'capability:desktop').toSorted();
    assert.deepEqual(capabilityActions, [
      'onQueue',
      'playByName',
      'playPublicPlaylist',
      'playSongs',
      'queue',
      'setVolume',
      'skip',
      'state',
      'stop',
    ]);
    for (const action of [
      'play',
      'playPlaylist',
      'playlists',
      'playlist',
      'createPlaylist',
      'renamePlaylist',
      'deletePlaylist',
      'addToPlaylist',
      'removePlaylistSong',
      'movePlaylistSong',
      'favorites',
      'toggleFavorite',
      'history',
      'recent',
      'suggestions',
      'search',
      'searchPlaylists',
      'publicPlaylist',
      'savePublicPlaylist',
      'artist',
    ]) {
      assert.equal(readRunsOn(action), undefined, action);
    }
  } finally {
    mod.close?.();
    db.$client.close();
    coreDb.$client.close();
  }
});

void test('primary node without a desktop peer refuses playback and player state with Peer node offline while library stays editable', async (t) => {
  calls.commands.length = 0;
  const app = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: { run: createFakeDesktop() },
    config: { ...emptyConfig, server: { ...emptyConfig.server, role: 'primary' } },
  });
  t.after(() => app.close());

  for (const path of ['queue', 'state']) {
    const response = await app.inject(`/trpc/music.${path}`);
    assert.equal(response.statusCode, 412, path);
    assert.equal(response.json().error.message, 'Peer node offline', path);
  }
  const mutations: Array<[string, object]> = [
    ['play', { id: 'abcdefghijk' }],
    ['playByName', { query: 'UNETHICAL' }],
    ['playPublicPlaylist', { id: 'PLabc' }],
    ['playSongs', { songs: [{ id: 'abcdefghijk', title: 'Song', artist: 'Artist' }] }],
    ['skip', {}],
    ['stop', {}],
    ['setVolume', { volume: 40 }],
  ];
  for (const [path, payload] of mutations) {
    const response = await app.inject({ method: 'POST', url: `/trpc/music.${path}`, payload });
    assert.equal(response.statusCode, 412, path);
    assert.equal(response.json().error.message, 'Peer node offline', path);
  }
  assert.deepEqual(calls.commands, []);

  const created = await app.inject({
    method: 'POST',
    url: '/trpc/music.createPlaylist',
    payload: { name: 'Server Mix' },
  });
  assert.equal(created.statusCode, 200);
  const playlistId: number = created.json().result.data.id;
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/trpc/music.addToPlaylist',
        payload: { playlistId, id: 'abcdefghijk', title: 'Song', artist: 'Artist' },
      })
    ).statusCode,
    200,
  );
  const offlinePlaylistPlay = await app.inject({
    method: 'POST',
    url: '/trpc/music.playPlaylist',
    payload: { id: playlistId },
  });
  assert.equal(offlinePlaylistPlay.statusCode, 412);
  assert.equal(offlinePlaylistPlay.json().error.message, 'Peer node offline');
  assert.equal(
    (
      await app.inject({
        method: 'POST',
        url: '/trpc/music.renamePlaylist',
        payload: { id: playlistId, name: 'Renamed Mix' },
      })
    ).statusCode,
    200,
  );
  const listed = await app.inject('/trpc/music.playlists');
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().result.data[0].name, 'Renamed Mix');

  const fav = await app.inject({
    method: 'POST',
    url: '/trpc/music.toggleFavorite',
    payload: { id: 'abcdefghijk', title: 'Song', artist: 'Artist' },
  });
  assert.equal(fav.statusCode, 200);
  const favorites = await app.inject('/trpc/music.favorites');
  assert.equal(favorites.statusCode, 200);
  assert.equal(favorites.json().result.data[0].id, 'abcdefghijk');

  const search = await app.inject('/trpc/music.search?input=' + encodeURIComponent(JSON.stringify({ query: 'Song' })));
  assert.equal(search.statusCode, 200);
});

void test('primary playPlaylist and play read server db and forward songs via invokeAction without touching local ipc', async () => {
  const noop = () => undefined;
  const silentLog: DiscoveredDeps['log'] = {
    level: 'info',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => silentLog,
  };
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const jobs = createJobRunner(coreDb, streamSpawn, 1);
  const files = createFiles();
  const invoked: Array<{ action: string; input: unknown }> = [];
  let ipcCalls = 0;
  const mod = createMusicModule({
    ...wiring,
    ipc: {
      events: wiring.ipc.events,
      async request() {
        ipcCalls++;
        throw new Error('local ipc must not run on primary');
      },
      close() {},
    },
  }).create({
    config: undefined,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.reject(new Error('unexpected fetch')),
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
    capabilities: createCapabilityRegistry(),
    trackJob: jobs.track,
    seedSchedule: () => {},
    invokeAction: async (action, input) => {
      invoked.push({ action, input });
      return undefined;
    },
  });
  try {
    const caller = mod.router.createCaller({
      db: coreDb,
      run: createFakeDesktop(),
      jobs,
      config: emptyConfig,
      files,
      sockets: createDeviceSockets(),
      nodeSockets: createNodeSockets(),
      client: { kind: 'loopback' },
      remoteAddress: '127.0.0.1',
      restart: () => false,
    });
    const created = await caller.createPlaylist({ name: 'Server Playlist' });
    await caller.addToPlaylist({
      playlistId: created.id,
      id: 'pltrack0001',
      title: 'Server Track 1',
      artist: 'Artist 1',
    });
    await caller.addToPlaylist({
      playlistId: created.id,
      id: 'pltrack0002',
      title: 'Server Track 2',
      artist: 'Artist 2',
    });

    await caller.playPlaylist({ id: created.id });
    assert.deepEqual(invoked, [
      {
        action: 'music.playSongs',
        input: {
          songs: [
            { id: 'pltrack0001', title: 'Server Track 1', artist: 'Artist 1' },
            { id: 'pltrack0002', title: 'Server Track 2', artist: 'Artist 2' },
          ],
        },
      },
    ]);

    invoked.length = 0;
    await caller.toggleFavorite({ id: 'favtrack001', title: 'Fav Track', artist: 'Fav Artist' });
    await caller.play({ id: 'favtrack001' });
    assert.deepEqual(invoked, [
      {
        action: 'music.playSongs',
        input: {
          songs: [{ id: 'favtrack001', title: 'Fav Track', artist: 'Fav Artist' }],
        },
      },
    ]);
    assert.equal(ipcCalls, 0);
  } finally {
    mod.close?.();
    jobs.close();
    await files.close();
    db.$client.close();
    coreDb.$client.close();
  }
});

void test('recordPlayed inserts a history row, validates input, and stays hidden from user tool lists', async (t) => {
  const app = buildServer({ dbPath: ':memory:', music: wiring, deps: { run: createFakeDesktop() } });
  t.after(() => app.close());

  const badId = await app.inject({
    method: 'POST',
    url: '/trpc/music.recordPlayed',
    headers: { 'content-type': 'application/json' },
    payload: { id: 'bad', title: 'Song', artist: 'Artist', cover: null, playedAt: 1_700_000_000_000 },
  });
  assert.equal(badId.statusCode, 400);

  const badPlayedAt = await app.inject({
    method: 'POST',
    url: '/trpc/music.recordPlayed',
    headers: { 'content-type': 'application/json' },
    payload: { id: 'abcdefghijk', title: 'Song', artist: 'Artist', cover: null, playedAt: -1 },
  });
  assert.equal(badPlayedAt.statusCode, 400);

  const okRes = await app.inject({
    method: 'POST',
    url: '/trpc/music.recordPlayed',
    headers: { 'content-type': 'application/json' },
    payload: {
      id: 'abcdefghijk',
      title: 'Recorded Song',
      artist: 'Recorded Artist',
      cover: 'https://i.ytimg.com/cover.jpg',
      playedAt: 1_700_000_000_000,
    },
  });
  assert.equal(okRes.statusCode, 200);

  const historyRows = (await app.inject('/trpc/music.history')).json().result.data;
  assert.deepEqual(historyRows, [
    {
      id: 'abcdefghijk',
      title: 'Recorded Song',
      artist: 'Recorded Artist',
      cover: 'https://i.ytimg.com/cover.jpg',
      playedAt: 1_700_000_000_000,
    },
  ]);

  const noop = () => {};
  const silentLog: DiscoveredDeps['log'] = {
    level: 'silent',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => silentLog,
  };
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const jobs = createJobRunner(coreDb, streamSpawn, 1);
  const mod = createMusicModule(wiring).create({
    config: undefined,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.resolve(new Response(Buffer.from('524946460400000057454250', 'hex'))),
    log: silentLog,
    zones: new Set(),
    focusHistory: createFocusHistory(coreDb),
    desktopNotify: () => true,
    capabilities: createCapabilityRegistry(),
    trackJob: jobs.track,
    seedSchedule: () => {},
  });
  try {
    const wrapped = router({ music: mod.router });
    const palettePaths = listActions(wrapped)
      .filter((action) => !action.pageOnly)
      .map((action) => action.path);
    const assistantPaths = assistantActions(wrapped).map((action) => action.path);
    assert.equal(palettePaths.includes('music.recordPlayed'), false);
    assert.equal(assistantPaths.includes('music.recordPlayed'), false);
  } finally {
    mod.close?.();
    jobs.close();
    db.$client.close();
    coreDb.$client.close();
  }
});

void test('30s timer delegates to reportToPrimary when connected and falls back to local insert otherwise', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const noop = () => {};
  const silentLog: DiscoveredDeps['log'] = {
    level: 'silent',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => silentLog,
  };

  async function runCase(reportToPrimary?: (action: string, input?: unknown) => boolean) {
    const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
    const coreDb = openDb(':memory:');
    const jobs = createJobRunner(coreDb, streamSpawn, 1);
    const files = createFiles();
    const ipc = {
      ...wiring.ipc,
      async request(command: (string | number | boolean)[]) {
        if (command[1] === 'playback-time') return 30;
        return wiring.ipc.request(command);
      },
    };
    const mod = createMusicModule({ ...wiring, ipc }).create({
      config: undefined,
      db,
      run: createFakeDesktop(),
      fetch: () => Promise.resolve(new Response(Buffer.from('524946460400000057454250', 'hex'))),
      log: silentLog,
      zones: new Set(),
      focusHistory: createFocusHistory(coreDb),
      desktopNotify: () => true,
      capabilities: createCapabilityRegistry(),
      trackJob: jobs.track,
      seedSchedule: () => {},
      ...(reportToPrimary ? { reportToPrimary } : {}),
    });
    try {
      const caller = mod.router.createCaller({
        db: coreDb,
        run: createFakeDesktop(),
        jobs,
        config: emptyConfig,
        files,
        sockets: createDeviceSockets(),
        nodeSockets: createNodeSockets(),
        client: { kind: 'loopback' },
        remoteAddress: '127.0.0.1',
        restart: () => false,
      });
      await caller.search({ query: 'song' });
      await caller.play({ id: 'abcdefghijk' });
      t.mock.timers.tick(30000);
      await new Promise<void>((resolve) => setImmediate(resolve));
      return await caller.history();
    } finally {
      mod.close?.();
      jobs.close();
      await files.close();
      db.$client.close();
      coreDb.$client.close();
    }
  }

  const reported: Array<{ action: string; input: unknown }> = [];
  const connectedHistory = await runCase((action, input) => {
    reported.push({ action, input });
    return true;
  });
  assert.deepEqual(connectedHistory, []);
  assert.equal(reported.length, 1);
  assert.equal(reported[0]?.action, 'music.recordPlayed');
  assert.deepEqual(reported[0]?.input, {
    id: 'abcdefghijk',
    title: 'Song',
    artist: 'Artist',
    cover: 'https://i.ytimg.com/cover',
    playedAt: Date.now(),
  });

  const fallbackReported: Array<{ action: string; input: unknown }> = [];
  const disconnectedHistory = await runCase((action, input) => {
    fallbackReported.push({ action, input });
    return false;
  });
  assert.equal(fallbackReported.length, 1);
  assert.equal(disconnectedHistory.length, 1);
  assert.equal(disconnectedHistory[0]?.id, 'abcdefghijk');

  const standaloneHistory = await runCase(undefined);
  assert.equal(standaloneHistory.length, 1);
  assert.equal(standaloneHistory[0]?.id, 'abcdefghijk');
});
