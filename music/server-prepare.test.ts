import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { assistantActions } from '../../apps/server/src/core/assistant.ts';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import { listActions } from '../../apps/server/src/core/registry.ts';
import { router } from '../../apps/server/src/core/trpc.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';
import { createMpvIpc, type MpvCommand } from './mpv-ipc.ts';
import { createFocusHistory } from '../../apps/server/src/core/focus-history.ts';
import { createJobRunner } from '../../apps/server/src/core/jobs.ts';
import { createCapabilityRegistry, type DiscoveredDeps } from '../../apps/server/src/core/module.ts';
import { streamSpawn } from '../../apps/server/src/core/exec.ts';
import { openDb } from '../../apps/server/src/db/index.ts';
import { createMusicModule } from './server.ts';
import { buildServer } from './test-server.ts';
import { wiring } from './test-wiring.ts';

const execFileAsync = promisify(execFile);
const url = (id: string) => `https://music.youtube.com/watch?v=${id}`;
const luaPath = fileURLToPath(new URL('./hub-stream.lua', import.meta.url));

const waitFor = async (check: () => boolean, timeoutMs = 1500) => {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > timeoutMs) throw new Error('Timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
};

type Deps = NonNullable<Parameters<typeof buildServer>[0]['deps']>;

async function makeFixture(
  t: import('node:test').TestContext,
  options: {
    scriptVersion?: number | null;
    ytDlp?: (id: string) => Promise<{ stdout: string; stderr: string; code: number }>;
    fetch?: typeof fetch;
    streamWaitMs?: number;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), 'music-prepare-'));
  const sockPath = join(dir, 'socket');
  const commands: MpvCommand[] = [];
  const ytdlpCalls: string[] = [];
  const fetchCalls: string[] = [];
  let playlist: string[] = [];
  let position = -1;
  let volume = 72;
  let client: Socket | undefined;

  const event = (value: object) => client?.write(JSON.stringify(value) + '\n');

  const server = createServer((socket) => {
    client = socket;
    socket.on('error', () => {});
    let buffer = '';
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const req: { command: MpvCommand; request_id: number } = JSON.parse(line);
        const cmd = req.command;
        commands.push(cmd);
        let data: unknown = null;
        if (cmd[0] === 'loadfile' && typeof cmd[1] === 'string') {
          if (cmd[2] === 'replace') {
            playlist = [cmd[1]];
            position = 0;
            event({ event: 'start-file' });
          } else playlist.push(cmd[1]);
        } else if (cmd[0] === 'set_property' && cmd[1] === 'volume' && typeof cmd[2] === 'number') {
          volume = cmd[2];
        } else if (cmd[0] === 'get_property') {
          if (cmd[1] === 'idle-active') data = position < 0;
          if (cmd[1] === 'volume') data = volume;
          if (cmd[1] === 'playlist-pos') data = position;
          if (cmd[1] === 'path') data = playlist[position] ?? null;
          if (cmd[1] === `playlist/${position}/filename`) data = playlist[position] ?? null;
          if (cmd[1] === 'user-data/hub-stream') data = true;
          if (cmd[1] === 'user-data/hub-stream-version') data = options.scriptVersion ?? null;
        }
        socket.write(JSON.stringify({ request_id: req.request_id, error: 'success', data }) + '\n');
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(sockPath, resolve));

  const ipc = createMpvIpc(sockPath);
  const desktop = createFakeDesktop();
  const futureExpire = () => Math.floor(Date.now() / 1000) + 3600;
  const deps: Deps = {
    run: async (bin, args, runOpts) => {
      if (bin !== 'yt-dlp') return desktop(bin, args, runOpts);
      const id = (args.at(-1) ?? '').slice(-11);
      ytdlpCalls.push(id);
      if (options.ytDlp) return options.ytDlp(id);
      return {
        stdout: `https://rr1.googlevideo.com/play?song=${id}&expire=${futureExpire()}\n`,
        stderr: '',
        code: 0,
      };
    },
    fetch: async (input, init) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      fetchCalls.push(href);
      if (options.fetch) return options.fetch(input, init);
      return new Response(null, { status: 206 });
    },
  };
  const app = buildServer({
    dbPath: ':memory:',
    music: { youtube: wiring.youtube, ipc, streamWaitMs: options.streamWaitMs ?? 1 },
    deps,
  });
  await app.ready();
  t.after(async () => {
    await app.close();
    client?.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(dir, { recursive: true, force: true });
  });
  const prepare = (ids: string[]) => app.inject({ method: 'POST', url: '/trpc/music.prepare', payload: { ids } });
  const play = (id: string) => app.inject({ method: 'POST', url: '/trpc/music.play', payload: { id } });
  const queue = async () => (await app.inject('/trpc/music.queue')).json().result.data;
  const state = async () => (await app.inject('/trpc/music.state')).json().result.data;
  const streamMessages = () => commands.filter((cmd) => cmd[0] === 'script-message');
  const connected = () => ipc.events.emit('event', { event: 'hub-connected' });
  return {
    app,
    commands,
    ytdlpCalls,
    fetchCalls,
    prepare,
    play,
    queue,
    state,
    streamMessages,
    connected,
    get volume() {
      return volume;
    },
  };
}

void test('hub-stream.lua keeps 8 entries, prunes expired ones and never evicts the pinned next song', async () => {
  const script = `
    local props = {}
    local handlers = {}
    local hooks = {}
    mp = {
      register_script_message = function(name, fn) handlers[name] = fn end,
      add_hook = function(name, _prio, fn) hooks[name] = fn end,
      set_property_bool = function(k, v) props[k] = v end,
      set_property_number = function(k, v) props[k] = v end,
      set_property = function(k, v) props[k] = v end,
      get_property = function(k) return props[k] end,
    }
    dofile(${JSON.stringify(luaPath)})
    assert(props['user-data/hub-stream'] == true, 'legacy flag missing')
    assert(props['user-data/hub-stream-version'] == 2, 'version flag missing')

    local now = os.time()
    local future = now + 3600
    local expired = now + 100

    local function load(page)
      props['path'] = page
      props['stream-open-filename'] = nil
      hooks['on_load']()
      return props['stream-open-filename']
    end

    -- Pin next song, then add 9 more songs (total 10 > 8 cap).
    handlers['hub-stream']('p-next', 'https://rr1.googlevideo.com/v?expire=' .. future .. '&id=next', 'NextArtist', 'next')
    for i = 1, 9 do
      handlers['hub-stream']('p-' .. i, 'https://rr1.googlevideo.com/v?expire=' .. future .. '&id=' .. i, '')
    end
    local nextEdl = load('p-next')
    assert(nextEdl and nextEdl:find('artist=%%10%%NextArtist'), 'pinned next song was evicted or lost artist')
    assert(load('p-1') == nil, 'oldest non-pinned entry should be evicted')
    assert(load('p-2') == nil, 'second oldest non-pinned entry should be evicted')
    local lastEdl = load('p-9')
    assert(lastEdl and not lastEdl:find('artist='), 'empty artist should not emit empty tag')

    -- Expired entry is ignored and pruned.
    handlers['hub-stream']('p-exp', 'https://rr1.googlevideo.com/v?expire=' .. expired .. '&id=exp', 'Old')
    assert(load('p-exp') == nil, 'expired entry must not be used')

    -- Legacy 3-argument call still works.
    handlers['hub-stream']('p-leg', 'https://rr1.googlevideo.com/v?expire=' .. future .. '&id=leg', 'LegArtist')
    local legEdl = load('p-leg')
    assert(legEdl and legEdl:find('artist=%%9%%LegArtist'), 'legacy 3-arg call failed')
    print('LUA_OK')
  `;
  const { stdout } = await execFileAsync('lua', ['-e', script]);
  assert.equal(stdout.trim(), 'LUA_OK');
});

void test('music.prepare validates up to 3 11-char ids, stays out of palette and assistant, and uses desktop capability', async (t) => {
  const f = await makeFixture(t, { scriptVersion: 2 });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));
  assert.equal((await f.prepare(['a', 'b', 'c', 'd'])).statusCode, 400);
  assert.equal((await f.prepare(['short'])).statusCode, 400);
  assert.equal((await f.prepare(['id000000001', 'id000000002', 'id000000003', 'id000000004'])).statusCode, 400);
  assert.equal((await f.prepare(['id000000001'])).statusCode, 200);
  await waitFor(() => f.streamMessages().length === 1);

  const registry: Array<{ path: string; palette: boolean; assistant: boolean; runsOn?: string }> = (
    await f.app.inject({ method: 'GET', url: '/trpc/registry.list' })
  ).json().result.data;
  const entry = registry.find((action) => action.path === 'music.prepare');
  assert.ok(entry, 'music.prepare should exist in registry metadata');
  assert.equal(entry.palette, false);
  assert.equal(entry.assistant, false);
  assert.equal(entry.runsOn, 'capability:desktop');

  const primary = buildServer({
    dbPath: ':memory:',
    music: wiring,
    deps: { run: createFakeDesktop() },
    config: { ...emptyConfig, server: { ...emptyConfig.server, role: 'primary' } },
  });
  t.after(() => primary.close());
  const offlineRes = await primary.inject({
    method: 'POST',
    url: '/trpc/music.prepare',
    payload: { ids: ['id000000001'] },
  });
  assert.equal(offlineRes.statusCode, 412);
  assert.equal(offlineRes.json().error.message, 'Peer node offline');
});

void test('music.prepare is excluded from assistantActions and palette filter', async (t) => {
  const f = await makeFixture(t, { scriptVersion: 2 });
  const registry: Array<{ path: string; palette: boolean; assistant: boolean }> = (
    await f.app.inject({ method: 'GET', url: '/trpc/registry.list' })
  ).json().result.data;
  const entry = registry.find((action) => action.path === 'music.prepare');
  assert.ok(entry);
  assert.equal(entry.palette, false);
  assert.equal(entry.assistant, false);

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
  const db = openDb(':memory:');
  const coreDb = openDb(':memory:');
  const jobs = createJobRunner(coreDb, streamSpawn, 1);
  const mod = createMusicModule(wiring).create({
    config: undefined,
    db,
    run: createFakeDesktop(),
    fetch: () => Promise.resolve(new Response(null, { status: 206 })),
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
    assert.equal(listActions(wrapped).find((a) => a.path === 'music.prepare')?.palette, false);
    assert.equal(
      assistantActions(wrapped).some((a) => a.path === 'music.prepare'),
      false,
    );
  } finally {
    mod.close?.();
    jobs.close();
    db.$client.close();
    coreDb.$client.close();
  }
});

void test('normal page visit prepares at most 3 songs one at a time without touching queue, volume, or playback', async (t) => {
  let concurrent = 0;
  let maxConcurrent = 0;
  const f = await makeFixture(t, {
    scriptVersion: 2,
    ytDlp: async (id) => {
      concurrent++;
      maxConcurrent = Math.max(maxConcurrent, concurrent);
      await new Promise((resolve) => setTimeout(resolve, 15));
      concurrent--;
      return {
        stdout: `https://rr1.googlevideo.com/play?song=${id}&expire=${Math.floor(Date.now() / 1000) + 3600}\n`,
        stderr: '',
        code: 0,
      };
    },
  });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  assert.equal((await f.prepare(['song0000001', 'song0000002', 'song0000003'])).statusCode, 200);
  await waitFor(() => f.streamMessages().length === 3);

  assert.equal(f.ytdlpCalls.length, 3);
  assert.equal(maxConcurrent, 1);
  assert.equal(f.volume, 72);
  assert.equal((await f.queue()).current, null);
  assert.equal((await f.state()).playing, null);

  // Asking the same 3 songs again reuses valid held addresses (0 more yt-dlp calls).
  assert.equal((await f.prepare(['song0000001', 'song0000002', 'song0000003'])).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(f.ytdlpCalls.length, 3);
});

void test('failed song is not retried for 10 minutes', async (t) => {
  const realNow = Date.now;
  let fakeNow = realNow();
  Date.now = () => fakeNow;
  t.after(() => {
    Date.now = realNow;
  });

  const f = await makeFixture(t, {
    scriptVersion: 2,
    ytDlp: async () => ({ stdout: '', stderr: 'failed', code: 1 }),
  });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  assert.equal((await f.prepare(['bad00000001'])).statusCode, 200);
  await waitFor(() => f.ytdlpCalls.length === 1);

  // Immediate retry and retry after 9 min do nothing.
  assert.equal((await f.prepare(['bad00000001'])).statusCode, 200);
  fakeNow += 9 * 60 * 1000;
  assert.equal((await f.prepare(['bad00000001'])).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(f.ytdlpCalls.length, 1);

  // After 10 min cooldown it is allowed again.
  fakeNow += 61 * 1000;
  assert.equal((await f.prepare(['bad00000001'])).statusCode, 200);
  await waitFor(() => f.ytdlpCalls.length === 2);
});

void test('next queue song goes first and reuses a prewarmed address with next pin', async (t) => {
  const f = await makeFixture(t, {
    scriptVersion: 2,
    streamWaitMs: 30,
  });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  // Prewarm song 00000000001 (which radio will return as upcoming[0]).
  assert.equal((await f.prepare(['00000000001'])).statusCode, 200);
  await waitFor(() => f.streamMessages().length === 1);
  assert.equal(f.ytdlpCalls.length, 1);

  // Playing abcdefghijk triggers radio with upcoming[0] = 00000000001: reuses cache, pins 'next', no extra yt-dlp.
  assert.equal((await f.play('abcdefghijk')).statusCode, 200);
  await waitFor(() => f.streamMessages().some((cmd) => cmd[2] === url('00000000001') && cmd[5] === 'next'));
  assert.equal(f.ytdlpCalls.length, 1);
});

void test('leaving the page (empty prepare) drops waiting songs before yt-dlp runs', async (t) => {
  let releaseFirst: (() => void) | undefined;
  const f = await makeFixture(t, {
    scriptVersion: 2,
    ytDlp: async (id) => {
      if (id === 'drop0000001') {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return {
        stdout: `https://rr1.googlevideo.com/play?song=${id}&expire=${Math.floor(Date.now() / 1000) + 3600}\n`,
        stderr: '',
        code: 0,
      };
    },
  });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  assert.equal((await f.prepare(['drop0000001', 'drop0000002', 'drop0000003'])).statusCode, 200);
  await waitFor(() => f.ytdlpCalls.length === 1);

  assert.equal((await f.prepare([])).statusCode, 200);
  releaseFirst?.();
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(f.ytdlpCalls, ['drop0000001']);
});

void test('old mpv script (version 1) skips prewarm and keeps prepareNext on 3-arg script-message', async (t) => {
  const f = await makeFixture(t, { scriptVersion: null });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  assert.equal((await f.prepare(['old00000001', 'old00000002'])).statusCode, 200);
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(f.ytdlpCalls.length, 0);
  assert.equal(f.streamMessages().length, 0);

  assert.equal((await f.play('abcdefghijk')).statusCode, 200);
  await waitFor(() => f.streamMessages().length === 1);
  assert.equal(f.streamMessages()[0]?.length, 5);
});

void test('next queue song runs before waiting prewarm songs', async (t) => {
  let releaseFirst: (() => void) | undefined;
  const f = await makeFixture(t, {
    scriptVersion: 2,
    ytDlp: async (id) => {
      if (id === 'prew0000001' && !releaseFirst) {
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
      }
      return {
        stdout: `https://rr1.googlevideo.com/play?song=${id}&expire=${Math.floor(Date.now() / 1000) + 3600}\n`,
        stderr: '',
        code: 0,
      };
    },
  });
  f.connected();
  await waitFor(() => f.commands.some((cmd) => cmd[1] === 'user-data/hub-stream-version'));

  assert.equal((await f.prepare(['prew0000001', 'prew0000002', 'prew0000003'])).statusCode, 200);
  await waitFor(() => f.ytdlpCalls.length === 1);

  assert.equal((await f.play('abcdefghijk')).statusCode, 200);
  // The radio fills the queue after `play` answers.
  while ((await f.queue()).upcoming.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  releaseFirst?.();
  await waitFor(() => f.streamMessages().some((cmd) => cmd[2] === url('00000000001') && cmd[5] === 'next'));
  // Queue's next song (00000000001) ran immediately after prew0000001, ahead of prew0000002/3.
  assert.equal(f.ytdlpCalls[1], '00000000001');
  // The song it passed is not lost.
  await waitFor(() => f.streamMessages().some((cmd) => cmd[2] === url('prew0000001')));
});
