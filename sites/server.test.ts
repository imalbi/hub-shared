import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import { buildServer } from '../../apps/server/src/server.ts';
import { createFakeDesktop } from '../../apps/server/src/testing/fake-desktop.ts';

void test('state exposes the results of injected site checks', async (t) => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    urls.push(url);
    return new Response(null, { status: url.endsWith('/down') ? 503 : 200 });
  };
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['sites'],
    deps: { run: createFakeDesktop(), fetch: fetcher },
    config: {
      ...emptyConfig,
      modules: {
        sites: [
          { name: 'Primo', url: 'https://example.com/up' },
          { name: 'Secondo', url: 'https://example.com/down' },
        ],
      },
    },
  });
  t.after(() => app.close());
  const configured = await app.inject({ method: 'GET', url: '/trpc/sites.configured' });
  assert.deepEqual(configured.json(), { result: { data: true } });
  const response = await app.inject({ method: 'GET', url: '/trpc/sites.state' });
  assert.equal(response.statusCode, 200);
  const result: unknown = response.json();
  assert.ok(result && typeof result === 'object' && 'result' in result);
  const output = JSON.stringify(result);
  assert.match(output, /Primo/);
  assert.match(output, /Secondo/);
  assert.match(output, /503/);
  assert.deepEqual(urls.toSorted(), ['https://example.com/down', 'https://example.com/up']);
});

void test('a paired phone learns whether Siti is on, never a name or an address', async (t) => {
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [fileURLToPath(new URL('../', import.meta.url))],
    onlyModules: ['sites'],
    deps: { run: createFakeDesktop(), fetch: async () => new Response(null, { status: 200 }) },
    config: { ...emptyConfig, modules: { sites: [{ name: 'Invented', url: 'https://example.com/up' }] } },
  });
  t.after(() => app.close());
  const code = (await app.inject({ method: 'POST', url: '/trpc/pairing.createCode', payload: {} })).json().result.data
    .code;
  const LAN = '192.0.2.31';
  const pair = await app.inject({
    method: 'POST',
    url: '/trpc/pairing.redeem',
    remoteAddress: LAN,
    payload: { code, deviceName: 'Phone' },
  });
  const headers = { authorization: `Bearer ${pair.json().result.data.token}` };
  const configured = await app.inject({ url: '/trpc/sites.configured', remoteAddress: LAN, headers });
  assert.deepEqual(configured.json(), { result: { data: true } });
  for (const path of ['sites.state']) {
    const denied = await app.inject({ url: `/trpc/${path}`, remoteAddress: LAN, headers });
    assert.equal(denied.statusCode, 403, path);
    assert.ok(!/Invented|example\.com/.test(denied.body));
  }
  assert.equal((await app.inject('/trpc/sites.state')).statusCode, 200);
});

void test('an agent saves public site URLs while invalid destinations leave settings untouched', async (t) => {
  const { createSettingsRouter } = await import('../../apps/server/src/core/settings-router.ts');
  const { createModuleStates } = await import('../../apps/server/src/core/module-states.ts');
  const { createFiles } = await import('../../apps/server/src/core/files.ts');
  const { createJobRunner } = await import('../../apps/server/src/core/jobs.ts');
  const { streamSpawn } = await import('../../apps/server/src/core/exec.ts');
  const { createDeviceSockets } = await import('../../apps/server/src/core/auth.ts');
  const { openDb } = await import('../../apps/server/src/db/index.ts');
  const { sitesModule } = await import('./server.ts');
  const dir = await mkdtemp(join(tmpdir(), 'hub-sites-settings-'));
  const path = join(dir, 'config.json');
  await writeFile(path, JSON.stringify({ modules: { sites: [] }, unrelated: 'keep' }));
  const db = openDb(':memory:');
  const files = createFiles();
  const jobs = createJobRunner(db, streamSpawn, 2);
  t.after(async () => {
    jobs.close();
    await files.close();
    db.$client.close();
    await rm(dir, { recursive: true, force: true });
  });
  const states = createModuleStates();
  states.set({
    name: 'sites',
    kind: 'private',
    status: 'on',
    configPath: ['modules', 'sites'],
    schema: sitesModule.config,
  });
  const caller = createSettingsRouter({ states, configPath: path }).createCaller({
    db,
    files,
    jobs,
    run: createFakeDesktop(),
    config: emptyConfig,
    client: { kind: 'agent', agentId: 1, name: 'Test' },
    remoteAddress: '',
    sockets: createDeviceSockets(),
    restart: () => false,
  });
  const value = [{ name: 'Public', url: 'https://example.com' }];
  assert.equal((await caller.save({ module: 'sites', value })).ok, true);
  const saved = await readFile(path, 'utf8');
  assert.deepEqual(JSON.parse(saved).modules.sites, value);
  assert.equal(JSON.parse(saved).unrelated, 'keep');
  for (const url of [
    'http://127.0.0.1',
    'http://localhost',
    'https://example.com:8443',
    'https://user:pass@example.com',
    'file:///tmp/test',
  ]) {
    assert.equal((await caller.save({ module: 'sites', value: [{ name: 'Invalid', url }] })).ok, false, url);
    assert.equal(await readFile(path, 'utf8'), saved);
  }
});
