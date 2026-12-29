import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { emptyConfig } from '../../apps/server/src/core/config.ts';
import type { Run } from '../../apps/server/src/core/exec.ts';
import type { ModuleDefinition } from '../../apps/server/src/core/module.ts';
import { buildServer } from '../../apps/server/src/server.ts';
import { startNodePairFixture } from '../../apps/server/src/testing/node-pair-fixture.ts';
import { testProfile } from './harness.ts';
import { candidaturaClientArgs, createLavoroModule, postingId } from './server.ts';
import { wiring } from './test-wiring.ts';

process.env.NODE_ENV = 'test';

const here = (file: string) => pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), file)).href;
const throwingFetch: typeof fetch = () => {
  throw new Error('Lavoro desktop tests must not touch the network');
};

async function createSkillsFixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'hub-lavoro-desktop-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const folder = join(dir, 'cv-root');
  const cvDir = join(folder, 'candidature', 'acme-corp_platform-engineer');
  await mkdir(cvDir, { recursive: true });
  await writeFile(join(cvDir, 'cv.pdf'), '%PDF-1.4');
  const notePath = join(cvDir, 'colloquio-2026-12-10.md');
  await writeFile(notePath, '# Colloquio\n');
  await writeFile(join(dir, 'paths.local.json'), JSON.stringify({ folder }));
  return { dir, folder, cvDir, notePath };
}

async function serveDesktop(
  t: TestContext,
  skillsDir: string,
  { mcpConfigFile, mcpClient = 'claude' }: { mcpConfigFile?: string; mcpClient?: 'claude' | 'codex' } = {},
) {
  const root = await mkdtemp(join(tmpdir(), 'hub-lavoro-root-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'lavoro'));
  await writeFile(
    join(root, 'lavoro', 'server.ts'),
    `import { createLavoroModule } from ${JSON.stringify(here('server.ts'))};
     import { wiring } from ${JSON.stringify(here('test-wiring.ts'))};
     export default createLavoroModule(wiring);`,
  );
  wiring.sources = [];
  wiring.clock = undefined;
  wiring.lookup = undefined;
  wiring.llm = undefined;
  wiring.skillsDir = skillsDir;

  const calls: string[][] = [];
  const run: Run = async (bin, args) => {
    calls.push([bin, ...args]);
    return { stdout: '', stderr: '', code: 0 };
  };
  const app = buildServer({
    dbPath: ':memory:',
    moduleRoots: [root],
    onlyModules: ['lavoro'],
    deps: { run, fetch: throwingFetch },
    config: {
      ...emptyConfig,
      mcp: { ...emptyConfig.mcp, client: mcpClient },
      modules: {
        lavoro: testProfile((profile) => {
          if (mcpConfigFile !== undefined) Object.assign(profile, { candidatura: { mcpConfigFile } });
        }),
      },
    },
  });
  t.after(() => app.close());

  const post = (
    path: string,
    payload: unknown = {},
    opts: { headers?: Record<string, string>; remoteAddress?: string } = {},
  ) =>
    app.inject({
      method: 'POST',
      url: `/trpc/${path}`,
      ...(opts.remoteAddress && { remoteAddress: opts.remoteAddress }),
      headers: { 'content-type': 'application/json', ...opts.headers },
      payload: JSON.stringify(payload),
    });

  return { app, calls, post };
}

const OPEN_ARGS = ['--user', '--collect', '--quiet', 'xdg-open'];
const open = (target: string) => [['systemd-run', ...OPEN_ARGS, target]];

void test('B2: opening a folder or note never waits on xdg-open itself', async (t) => {
  const { dir, cvDir, notePath } = await createSkillsFixture(t);
  const { calls, post } = await serveDesktop(t, dir);
  assert.equal(
    (await post('lavoro.desktop.openCvFolder', { company: 'Acme Corp', title: 'Platform Engineer' })).statusCode,
    200,
  );
  assert.equal(
    (await post('lavoro.desktop.openPreparation', { company: 'Acme Corp', title: 'Platform Engineer' })).statusCode,
    200,
  );
  assert.deepEqual(calls, [...open(cvDir), ...open(notePath)]);
  assert.equal(
    calls.some(([bin]) => bin === 'xdg-open'),
    false,
  );
});

void test('A-T1: public desktop actions look up the posting and dispatch via invokeAction', async (t) => {
  const { dir, folder, cvDir, notePath } = await createSkillsFixture(t);
  const { calls, post } = await serveDesktop(t, dir);

  const saved = await post('lavoro.importSave', {
    job: {
      company: 'Acme Corp',
      title: 'Platform Engineer',
      url: 'https://example.invalid/jobs/platform-engineer',
    },
  });
  assert.equal(saved.statusCode, 200);
  const key: string = saved.json().result.data.key;

  assert.equal((await post('lavoro.openCvFolder', { key })).statusCode, 200);
  assert.equal((await post('lavoro.openPreparation', { key })).statusCode, 200);
  assert.equal((await post('lavoro.openCandidatura', { key })).statusCode, 200);

  const hubMcpUrl = `http://127.0.0.1:${Number(process.env.HUB_PORT ?? 4180) || 4180}/mcp`;
  assert.deepEqual(calls, [
    ...open(cvDir),
    ...open(notePath),
    [
      'systemd-run',
      '--user',
      '--collect',
      '--quiet',
      `--working-directory=${folder}`,
      'foot',
      `--working-directory=${folder}`,
      ...candidaturaClientArgs('claude', `/candidatura ${postingId(key)}`, hubMcpUrl),
    ],
  ]);
});

void test('A-T2: desktop.* procedures run from { company, title } with an empty jobs table', async (t) => {
  const { dir, folder, cvDir, notePath } = await createSkillsFixture(t);
  const { app, calls, post } = await serveDesktop(t, dir);

  const listed = (await app.inject('/trpc/lavoro.list')).json().result.data.jobs;
  assert.equal(listed.length, 0);

  const key = 'acme corp|platform engineer';
  assert.equal(
    (await post('lavoro.desktop.openCvFolder', { company: 'Acme Corp', title: 'Platform Engineer' })).statusCode,
    200,
  );
  assert.equal(
    (await post('lavoro.desktop.openPreparation', { company: 'Acme Corp', title: 'Platform Engineer' })).statusCode,
    200,
  );
  assert.equal(
    (await post('lavoro.desktop.openCandidatura', { key, company: 'Acme Corp', title: 'Platform Engineer' }))
      .statusCode,
    200,
  );

  const hubMcpUrl = `http://127.0.0.1:${Number(process.env.HUB_PORT ?? 4180) || 4180}/mcp`;
  assert.deepEqual(calls, [
    ...open(cvDir),
    ...open(notePath),
    [
      'systemd-run',
      '--user',
      '--collect',
      '--quiet',
      `--working-directory=${folder}`,
      'foot',
      `--working-directory=${folder}`,
      ...candidaturaClientArgs('claude', `/candidatura ${postingId(key)}`, hubMcpUrl),
    ],
  ]);
});

void test('A-T3: public desktop actions return NOT_FOUND for unknown key and spawn nothing', async (t) => {
  const { dir } = await createSkillsFixture(t);
  const { calls, post } = await serveDesktop(t, dir);

  for (const action of ['lavoro.openCvFolder', 'lavoro.openPreparation', 'lavoro.openCandidatura']) {
    const res = await post(action, { key: 'unknown|posting' });
    assert.equal(res.statusCode, 404, action);
  }
  assert.equal(calls.length, 0);
});

void test('A-T4: candidaturaClientArgs uses mcpConfigFile when set and keeps defaults when unset', () => {
  const prompt = '/candidatura 0123456789abcdef';
  const hubMcpUrl = 'http://127.0.0.1:4180/mcp';

  const withFile = candidaturaClientArgs('claude', prompt, hubMcpUrl, '/etc/hub/mcp-server.json');
  const mcpIdx = withFile.indexOf('--mcp-config');
  assert.notEqual(mcpIdx, -1);
  assert.equal(withFile[mcpIdx + 1], '/etc/hub/mcp-server.json');
  assert.equal(withFile.includes('--strict-mcp-config'), true);
  assert.equal(
    withFile.some((arg) => arg.includes(hubMcpUrl)),
    false,
  );

  const withoutFile = candidaturaClientArgs('claude', prompt, hubMcpUrl);
  const defaultMcpIdx = withoutFile.indexOf('--mcp-config');
  assert.equal(
    withoutFile[defaultMcpIdx + 1],
    JSON.stringify({ mcpServers: { hub: { type: 'http', url: hubMcpUrl } } }),
  );

  const codexArgs = candidaturaClientArgs('codex', prompt, hubMcpUrl, '/etc/hub/mcp-server.json');
  assert.equal(codexArgs[0], 'codex');
  assert.equal(
    codexArgs.some((arg) => arg.includes(hubMcpUrl)),
    true,
  );
});

void test('A-T5: desktop.* procedures are absent from registry.list and MCP tools/list', async (t) => {
  const { dir } = await createSkillsFixture(t);
  const { app, post } = await serveDesktop(t, dir);

  const registryRes = await app.inject('/trpc/registry.list');
  assert.equal(registryRes.statusCode, 200);
  const registryPaths: string[] = registryRes.json().result.data.map((a: { path: string }) => a.path);
  for (const path of [
    'lavoro.desktop.openCvFolder',
    'lavoro.desktop.openPreparation',
    'lavoro.desktop.openCandidatura',
  ]) {
    assert.equal(registryPaths.includes(path), false, `registry.list must omit ${path}`);
  }

  const made = await post('agents.create', { name: 'Desktop list check' });
  assert.equal(made.statusCode, 200);
  const agentToken: string = made.json().result.data.token;
  const mcpRes = await app.inject({
    method: 'POST',
    url: '/mcp',
    remoteAddress: '192.0.2.40',
    headers: { authorization: `Bearer ${agentToken}`, accept: 'application/json, text/event-stream' },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
  });
  assert.equal(mcpRes.statusCode, 200);
  const mcpToolNames: string[] = mcpRes.json().result.tools.map((tool: { name: string }) => tool.name);
  for (const path of [
    'lavoro.desktop.openCvFolder',
    'lavoro.desktop.openPreparation',
    'lavoro.desktop.openCandidatura',
  ]) {
    assert.equal(mcpToolNames.includes(path.replaceAll('.', '_')), false, `MCP tools/list must omit ${path}`);
  }
});

void test('B-T7: primary desktop actions invoke secondary desktop.* while secondary keeps jobs DB empty', async (t) => {
  const { dir, cvDir, notePath } = await createSkillsFixture(t);
  wiring.sources = [];
  wiring.clock = undefined;
  wiring.lookup = undefined;
  wiring.llm = undefined;
  wiring.skillsDir = dir;

  const baseMod = createLavoroModule(wiring);
  const lavoroForPair: ModuleDefinition = {
    ...baseMod,
    config: undefined,
    create: (deps) => baseMod.create({ ...deps, config: testProfile() }),
  };

  const fx = await startNodePairFixture(t, {
    testModules: [lavoroForPair],
    primaryFetch: throwingFetch,
    secondaryFetch: throwingFetch,
    secondaryRun: async () => ({ stdout: '', stderr: '', code: 0 }),
  });

  const saved = await fx.primaryCall('POST', 'lavoro.importSave', {
    job: {
      company: 'Acme Corp',
      title: 'Platform Engineer',
      url: 'https://example.invalid/jobs/cross-node',
    },
  });
  assert.equal(saved.ok, true);
  assert.ok(
    typeof saved.data === 'object' && saved.data !== null && 'key' in saved.data && typeof saved.data.key === 'string',
  );
  const key = saved.data.key;

  const secondarySettings = await fx.secondaryCall('GET', 'settings.modules');
  assert.equal(secondarySettings.ok, true);
  assert.ok(Array.isArray(secondarySettings.data));
  const lavoroState = secondarySettings.data.find(
    (item): item is { name: string; status: string; reason?: string } =>
      typeof item === 'object' &&
      item !== null &&
      'name' in item &&
      item.name === 'lavoro' &&
      'status' in item &&
      typeof item.status === 'string',
  );
  assert.deepEqual(
    { status: lavoroState?.status, reason: lavoroState?.reason },
    { status: 'off', reason: 'primary-node' },
  );

  const secondaryList = await fx.secondaryCall('GET', 'lavoro.list');
  assert.equal(secondaryList.ok, false);
  assert.equal(secondaryList.status, 404);
  assert.equal(secondaryList.code, 'NOT_FOUND');

  fx.primaryRunCalls.length = 0;
  fx.secondaryRunCalls.length = 0;

  assert.equal((await fx.primaryCall('POST', 'lavoro.openCvFolder', { key })).ok, true);
  assert.equal((await fx.primaryCall('POST', 'lavoro.openPreparation', { key })).ok, true);
  assert.equal((await fx.primaryCall('POST', 'lavoro.openCandidatura', { key })).ok, true);

  assert.equal(fx.primaryRunCalls.length, 0);
  assert.deepEqual(
    fx.secondaryRunCalls.map((call) => call.cmd),
    ['systemd-run', 'systemd-run', 'systemd-run'],
  );
  assert.deepEqual(fx.secondaryRunCalls[0]?.args, [...OPEN_ARGS, cvDir]);
  assert.deepEqual(fx.secondaryRunCalls[1]?.args, [...OPEN_ARGS, notePath]);
  assert.equal(fx.secondaryRunCalls[2]?.args.includes('foot'), true);
});

const MCP_CONFIG_FILE = '/etc/hub/mcp-server.json';
const expectedHubMcpUrl = () => `http://127.0.0.1:${Number(process.env.HUB_PORT ?? 4180) || 4180}/mcp`;

void test('C: openCandidatura through the node link uses mcpConfigFile when set (claude)', async (t) => {
  const { dir, folder } = await createSkillsFixture(t);
  wiring.sources = [];
  wiring.clock = undefined;
  wiring.lookup = undefined;
  wiring.llm = undefined;
  wiring.skillsDir = dir;

  const baseMod = createLavoroModule(wiring);
  const lavoroForPair: ModuleDefinition = {
    ...baseMod,
    config: undefined,
    create: (deps) =>
      baseMod.create({
        ...deps,
        config: testProfile((profile) => {
          Object.assign(profile, { candidatura: { mcpConfigFile: MCP_CONFIG_FILE } });
        }),
      }),
  };

  const fx = await startNodePairFixture(t, {
    testModules: [lavoroForPair],
    primaryFetch: throwingFetch,
    secondaryFetch: throwingFetch,
    secondaryRun: async () => ({ stdout: '', stderr: '', code: 0 }),
  });

  const saved = await fx.primaryCall('POST', 'lavoro.importSave', {
    job: {
      company: 'Beta Labs',
      title: 'Systems Engineer',
      url: 'https://example.invalid/jobs/systems-engineer',
    },
  });
  assert.equal(saved.ok, true);
  assert.ok(
    typeof saved.data === 'object' && saved.data !== null && 'key' in saved.data && typeof saved.data.key === 'string',
  );
  const key = saved.data.key;

  fx.primaryRunCalls.length = 0;
  fx.secondaryRunCalls.length = 0;

  assert.equal((await fx.primaryCall('POST', 'lavoro.openCandidatura', { key })).ok, true);
  assert.equal(fx.primaryRunCalls.length, 0);
  assert.equal(fx.secondaryRunCalls.length, 1);
  assert.equal(fx.secondaryRunCalls[0]?.cmd, 'systemd-run');
  assert.deepEqual(fx.secondaryRunCalls[0]?.args, [
    '--user',
    '--collect',
    '--quiet',
    `--working-directory=${folder}`,
    'foot',
    `--working-directory=${folder}`,
    ...candidaturaClientArgs('claude', `/candidatura ${postingId(key)}`, expectedHubMcpUrl(), MCP_CONFIG_FILE),
  ]);
});

void test('C: straight openCandidatura ignores mcpConfigFile and uses local /mcp (claude)', async (t) => {
  const { dir, folder } = await createSkillsFixture(t);
  const { calls, post } = await serveDesktop(t, dir, { mcpConfigFile: MCP_CONFIG_FILE, mcpClient: 'claude' });

  const saved = await post('lavoro.importSave', {
    job: {
      company: 'Gamma Inc',
      title: 'Backend Engineer',
      url: 'https://example.invalid/jobs/backend-engineer',
    },
  });
  assert.equal(saved.statusCode, 200);
  const key: string = saved.json().result.data.key;

  // Via openCandidatura (standalone/fallback invokes desktop.openCandidatura locally via invokeAction).
  assert.equal((await post('lavoro.openCandidatura', { key })).statusCode, 200);
  // Directly via desktop.openCandidatura from loopback.
  assert.equal(
    (await post('lavoro.desktop.openCandidatura', { key, company: 'Gamma Inc', title: 'Backend Engineer' })).statusCode,
    200,
  );
  // Directly via desktop.openCandidatura from a paired LAN owner-desk device (deviceId >= 1, not forwarded node link).
  const codeRes = await post('pairing.createCode', { scope: 'owner-desk' });
  assert.equal(codeRes.statusCode, 200);
  const code: string = codeRes.json().result.data.code;
  const redeemRes = await post('pairing.redeem', { code, deviceName: 'Owner Desk' }, { remoteAddress: '192.0.2.10' });
  assert.equal(redeemRes.statusCode, 200);
  const token: string = redeemRes.json().result.data.token;
  assert.equal(
    (
      await post(
        'lavoro.desktop.openCandidatura',
        { key, company: 'Gamma Inc', title: 'Backend Engineer' },
        { remoteAddress: '192.0.2.10', headers: { authorization: `Bearer ${token}` } },
      )
    ).statusCode,
    200,
  );

  const expected = [
    'systemd-run',
    '--user',
    '--collect',
    '--quiet',
    `--working-directory=${folder}`,
    'foot',
    `--working-directory=${folder}`,
    ...candidaturaClientArgs('claude', `/candidatura ${postingId(key)}`, expectedHubMcpUrl()),
  ];
  assert.deepEqual(calls, [expected, expected, expected]);
  for (const args of calls) {
    assert.equal(args.includes(MCP_CONFIG_FILE), false);
  }
});

void test('C: straight openCandidatura without mcpConfigFile uses local /mcp (claude)', async (t) => {
  const { dir, folder } = await createSkillsFixture(t);
  const { calls, post } = await serveDesktop(t, dir, { mcpClient: 'claude' });

  const saved = await post('lavoro.importSave', {
    job: {
      company: 'Delta Co',
      title: 'Frontend Engineer',
      url: 'https://example.invalid/jobs/frontend-engineer',
    },
  });
  assert.equal(saved.statusCode, 200);
  const key: string = saved.json().result.data.key;

  assert.equal((await post('lavoro.openCandidatura', { key })).statusCode, 200);
  assert.deepEqual(calls, [
    [
      'systemd-run',
      '--user',
      '--collect',
      '--quiet',
      `--working-directory=${folder}`,
      'foot',
      `--working-directory=${folder}`,
      ...candidaturaClientArgs('claude', `/candidatura ${postingId(key)}`, expectedHubMcpUrl()),
    ],
  ]);
});

void test('C: straight openCandidatura uses local /mcp for codex with and without mcpConfigFile', async (t) => {
  const { dir, folder } = await createSkillsFixture(t);
  const skillDir = join(dir, 'candidatura');
  await mkdir(skillDir, { recursive: true });
  const skillFile = join(skillDir, 'SKILL.md');
  await writeFile(skillFile, '# Candidatura\n');

  for (const mcpConfigFile of [MCP_CONFIG_FILE, undefined]) {
    const { calls, post } = await serveDesktop(t, dir, { mcpConfigFile, mcpClient: 'codex' });
    const saved = await post('lavoro.importSave', {
      job: {
        company: 'Epsilon Ltd',
        title: 'Data Engineer',
        url: 'https://example.invalid/jobs/data-engineer',
      },
    });
    assert.equal(saved.statusCode, 200);
    const key: string = saved.json().result.data.key;
    const prompt = `Leggi e segui le istruzioni nel file SKILL ${JSON.stringify(skillFile)}. Usa l'annuncio con id ${JSON.stringify(postingId(key))}.`;

    assert.equal((await post('lavoro.openCandidatura', { key })).statusCode, 200);
    assert.deepEqual(calls, [
      [
        'systemd-run',
        '--user',
        '--collect',
        '--quiet',
        `--working-directory=${folder}`,
        'foot',
        `--working-directory=${folder}`,
        ...candidaturaClientArgs('codex', prompt, expectedHubMcpUrl()),
      ],
    ]);
    assert.equal(calls[0]?.includes(MCP_CONFIG_FILE), false);
  }
});
