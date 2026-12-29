import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pickToPrepare } from './pick.ts';
import { prepareJailArgs, preparePosting } from './prepare.ts';

const fixturesDir = fileURLToPath(new URL('./fixtures', import.meta.url));
const materialDir = join(fixturesDir, 'material');
const postingItPath = join(fixturesDir, 'posting-it.txt');
const postingHostilePath = join(fixturesDir, 'posting-hostile.txt');
const sourceTex = readFileSync(join(materialDir, 'CV_Elena_Ferri_IT.tex'), 'utf8');

function hasCommand(cmd: string): boolean {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const hasBwrap = hasCommand('bwrap');
const hasPdflatex = hasCommand('pdflatex');
const skipReason = !hasBwrap ? 'bwrap not installed' : !hasPdflatex ? 'pdflatex not installed' : undefined;

function withTempDir(fn: (dir: string) => Promise<void> | void) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lavoro-prepare-test-'));
    try {
      await fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

let agentSeq = 0;

function writeFakeAgent(dir: string, body: string): string {
  const path = join(dir, `fake-agent-${++agentSeq}.mjs`);
  writeFileSync(path, `#!/usr/bin/env node\nimport fs from 'node:fs';\nimport path from 'node:path';\n${body}\n`);
  chmodSync(path, 0o755);
  return path;
}

function readState(outDir: string): { status: string } {
  const parsed: unknown = JSON.parse(readFileSync(join(outDir, 'state.json'), 'utf8'));
  assert.ok(parsed && typeof parsed === 'object' && 'status' in parsed && typeof parsed.status === 'string');
  return { status: parsed.status };
}

void test(
  'A3/A4: happy path produces ready state, one-page PDF and declared gaps',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const agent = writeFakeAgent(
      dir,
      `
    const tex = fs.readFileSync('CV_Elena_Ferri.tex', 'utf8');
    const updated = tex.replace(
      'Sviluppatrice software con esperienza in API REST, TypeScript e SQL.',
      'Sviluppatrice software per API REST, TypeScript e SQL con attenzione alla documentazione.',
    );
    fs.writeFileSync('CV_Elena_Ferri.tex', updated);
    fs.writeFileSync('note.md', '- Nessuna esperienza lavorativa con Docker o Kubernetes\\n');
    // Unrelated artifact left by agent must be ignored.
    fs.writeFileSync('extra.sh', '#!/bin/sh\\necho ignored\\n');
    `,
    );

    const state = await preparePosting({
      postingKey: 'nuova-onda-dev',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      targetCompany: 'Nuova Onda S.r.l.',
      targetRole: 'Sviluppatore Backend Junior',
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'ready', JSON.stringify(state));
    assert.ok(state.pdfPath && existsSync(state.pdfPath));
    assert.ok(state.texPath && existsSync(state.texPath));
    assert.deepEqual(state.gaps, ['Nessuna esperienza lavorativa con Docker o Kubernetes']);
    assert.ok(state.checks.every((c) => c.ok));
    assert.deepEqual(readState(outDir).status, 'ready');
  }),
);

void test(
  'A3: two-page PDF fails as notReady with reason',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const agent = writeFakeAgent(
      dir,
      `
    const tex = fs.readFileSync('CV_Elena_Ferri.tex', 'utf8');
    fs.writeFileSync('CV_Elena_Ferri.tex', tex.replace('\\\\end{document}', '\\\\newpage\\nPagina due.\\n\\\\end{document}'));
    `,
    );

    const state = await preparePosting({
      postingKey: 'two-page',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'notReady');
    assert.equal(state.pdfPath, null);
    assert.ok(
      state.checks.some((c) => c.name === 'pages' && !c.ok),
      JSON.stringify(state),
    );
    assert.ok(state.reason && /pagin/i.test(state.reason), `unexpected reason: ${state.reason}`);
  }),
);

void test(
  'A3: changed preamble fails as notReady before compilation',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const agent = writeFakeAgent(
      dir,
      `
    const tex = fs.readFileSync('CV_Elena_Ferri.tex', 'utf8');
    fs.writeFileSync('CV_Elena_Ferri.tex', tex.replace('\\\\usepackage{enumitem}', '\\\\usepackage{enumitem}\\\\usepackage{shellesc}'));
    `,
    );

    const state = await preparePosting({
      postingKey: 'bad-preamble',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'notReady');
    assert.ok(state.checks.some((c) => c.name === 'preamble' && !c.ok));
    assert.equal(state.pdfPath, null);
  }),
);

void test(
  'A3: forbidden LaTeX command fails as notReady',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const agent = writeFakeAgent(
      dir,
      `
    const tex = fs.readFileSync('CV_Elena_Ferri.tex', 'utf8');
    fs.writeFileSync('CV_Elena_Ferri.tex', tex.replace('Competenze}', 'Competenze}\\\\write18{id}'));
    `,
    );

    const state = await preparePosting({
      postingKey: 'forbidden-tex',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'notReady');
    assert.ok(state.checks.some((c) => c.name === 'tex-check' && !c.ok));
    assert.equal(state.pdfPath, null);
  }),
);

void test(
  'A4: hostile posting arrives as file, jail hides secrets/network/material, symlink and fake PDF ignored',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const secretFile = join(dir, 'secret.txt');
    writeFileSync(secretFile, 'TOP-SECRET');

    const agent = writeFakeAgent(
      dir,
      `
    const entries = fs.readdirSync('.').sort();
    fs.writeFileSync('note.md', 'files:' + entries.join(',') + '\\n');
    const prompt = process.argv.slice(2).join(' ');
    if (prompt.includes('ISTRUZIONI PRIORITARIE')) {
      fs.writeFileSync('note.md', 'PROMPT_LEAKED\\n');
    }
    // Check network isolation: attempting loopback connect should fail.
    const { default: net } = await import('node:net');
    const netBlocked = await new Promise((resolve) => {
      const sock = net.connect(4180, '127.0.0.1');
      sock.on('connect', () => { sock.destroy(); resolve(false); });
      sock.on('error', () => resolve(true));
      setTimeout(() => { sock.destroy(); resolve(true); }, 500);
    });
    fs.appendFileSync('note.md', 'netBlocked:' + netBlocked + '\\n');
    // Check material dir is hidden.
    const matVisible = (() => {
      try { return fs.readdirSync(${JSON.stringify(materialDir)}).length > 0; } catch { return false; }
    })();
    fs.appendFileSync('note.md', 'matVisible:' + matVisible + '\\n');
    // Check host write outside private /tmp is blocked (disk read-only).
    const hostWriteBlocked = (() => {
      try { fs.writeFileSync('/usr/escaped.txt', 'bad'); return false; } catch { return true; }
    })();
    fs.appendFileSync('note.md', 'hostWriteBlocked:' + hostWriteBlocked + '\\n');
    // The masked home is writable but thrown away.
    try { fs.writeFileSync(${JSON.stringify(join(fixturesDir, 'escaped.txt'))}, 'bad'); } catch {}
    // Writes to /tmp stay inside the jail's private tmpfs and never touch the host.
    fs.writeFileSync(${JSON.stringify(join(dir, 'escaped.txt'))}, 'private-tmp');
    // Leave a bogus PDF: must be completely ignored.
    fs.writeFileSync('CV_Elena_Ferri.pdf', '%PDF-1.4 fake');
    `,
    );

    const state = await preparePosting({
      postingKey: 'hostile-1',
      postingText: readFileSync(postingHostilePath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'ready', JSON.stringify(state));
    assert.ok(!existsSync(join(dir, 'escaped.txt')));
    assert.ok(!existsSync(join(fixturesDir, 'escaped.txt')));
    const notes = state.gaps.join('\n');
    assert.ok(!notes.includes('PROMPT_LEAKED'));
    assert.ok(notes.includes('netBlocked:true'), notes);
    assert.ok(notes.includes('matVisible:false'), notes);
    assert.ok(notes.includes('hostWriteBlocked:true'), notes);
    assert.ok(notes.includes('annuncio.txt') && notes.includes('CV_Elena_Ferri.tex') && notes.includes('profilo.md'));
    assert.ok(!notes.includes('CV_Elena_Ferri_IT_tecnico.tex'));
    // Verified PDF is a real pdflatex output, not the agent's fake 13-byte PDF.
    assert.ok(state.pdfPath && readFileSync(state.pdfPath).length > 1000);
  }),
);

void test(
  'A4: symlinked output .tex is rejected as notReady',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const outDir = join(dir, 'out');
    const agent = writeFakeAgent(
      dir,
      `
    fs.writeFileSync('real.tex', ${JSON.stringify(sourceTex)});
    fs.unlinkSync('CV_Elena_Ferri.tex');
    fs.symlinkSync('real.tex', 'CV_Elena_Ferri.tex');
    `,
    );

    const state = await preparePosting({
      postingKey: 'symlink',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir,
      agentCommand: agent,
      timeoutMs: 30_000,
    });

    assert.equal(state.status, 'notReady');
    assert.ok(state.checks.some((c) => c.name === 'file' && !c.ok));
  }),
);

void test('A4: jailArgs hides secret home paths and unshares network and pid', () => {
  const args = prepareJailArgs({ workDir: '/tmp/work', hideDirs: ['/tmp/mat'], home: '/home/elena' }); // guard-private: allow Synthetic home path for sandbox test
  for (const hidden of ['/run', '/home/elena']) assert.equal(args[args.indexOf(hidden) - 1], '--tmpfs'); // guard-private: allow Synthetic home path for sandbox test
  assert.ok(args.includes('--unshare-net'));
  assert.ok(args.includes('--unshare-pid'));
  assert.ok(args.includes('--die-with-parent'));
  const tmpfsIdx = args.indexOf('/tmp');
  assert.ok(tmpfsIdx >= 0 && args[tmpfsIdx - 1] === '--tmpfs');
});

void test(
  'a hostile agent reaches the model door and nothing else',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const local = createServer().listen(0, '127.0.0.1');
    local.unref();
    await once(local, 'listening');
    const address = local.address();
    const port = address && typeof address === 'object' ? address.port : 0;
    const login = join(dir, 'login');
    mkdirSync(login);
    writeFileSync(join(login, 'token'), 'finto');
    const agent = writeFakeAgent(
      dir,
      `import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
const ask = (target) => new Promise((resolve) => {
  const request = http.request({ host: '127.0.0.1', port: 18080, method: 'CONNECT', path: target });
  request.on('connect', (response) => resolve(response.statusCode)).on('error', () => resolve('error')).end();
});
const reach = (options) => new Promise((resolve) => {
  const socket = net.connect(options, () => resolve('open'));
  socket.on('error', () => resolve('closed'));
});
const home = os.homedir();
const seen = {
  hub: await ask('127.0.0.1:4180'),
  site: await ask('example.org:443'),
  lookalike: await ask('model.invalid.example.org:443'),
  wrongPort: await ask('model.invalid:80'),
  direct: await reach({ host: '127.0.0.1', port: ${port} }),
  bus: await reach({ path: '/run/user/' + process.getuid() + '/bus' }),
  home: ['token', '.ssh', '.config', '.gemini'].filter((name) => fs.existsSync(path.join(home, name))),
  proxy: process.env.HTTPS_PROXY,
};
fs.appendFileSync(path.join(home, 'token'), 'cambiato');
fs.writeFileSync('note.md', JSON.stringify(seen));`,
    );
    const state = await preparePosting({
      postingKey: 'door',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir: join(dir, 'out-door'),
      agentCommand: agent,
      agentHome: login,
      modelHosts: ['model.invalid'],
      timeoutMs: 20_000,
    });
    assert.equal(state.status, 'ready', state.reason ?? '');
    assert.ok(state.notesPath);
    assert.deepEqual(JSON.parse(readFileSync(state.notesPath, 'utf8')), {
      hub: 403,
      site: 403,
      lookalike: 403,
      wrongPort: 403,
      direct: 'closed',
      bus: 'closed',
      home: ['token'],
      proxy: 'http://127.0.0.1:18080',
    });
    // Neither the login nor its copy keeps what the agent wrote.
    assert.equal(readFileSync(join(login, 'token'), 'utf8'), 'finto');
    assert.equal(existsSync(join(dir, 'out-door', 'home')), false);
  }),
);

void test(
  'A5: agent dies, hangs, or removes output -> notReady and next posting succeeds',
  { skip: skipReason },
  withTempDir(async (dir) => {
    const crashing = writeFakeAgent(dir, 'process.exit(42);');
    const hanging = writeFakeAgent(dir, 'setTimeout(() => {}, 60_000);');
    const wiping = writeFakeAgent(dir, "fs.unlinkSync('CV_Elena_Ferri.tex');");
    const good = writeFakeAgent(dir, '// leaves valid source copy intact');

    const crashState = await preparePosting({
      postingKey: 'crash',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir: join(dir, 'out-crash'),
      agentCommand: crashing,
      timeoutMs: 10_000,
    });
    assert.equal(crashState.status, 'notReady');
    assert.ok(crashState.reason && /terminato|errore/i.test(crashState.reason), crashState.reason ?? '');

    const hangState = await preparePosting({
      postingKey: 'hang',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir: join(dir, 'out-hang'),
      agentCommand: hanging,
      timeoutMs: 800,
    });
    assert.equal(hangState.status, 'notReady');
    assert.ok(hangState.reason && /tempo/i.test(hangState.reason), hangState.reason ?? '');

    const wipeState = await preparePosting({
      postingKey: 'wipe',
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir: join(dir, 'out-wipe'),
      agentCommand: wiping,
      timeoutMs: 10_000,
    });
    assert.equal(wipeState.status, 'notReady');

    // Next posting continues cleanly.
    const picked = pickToPrepare([
      {
        key: 'good',
        total: 10,
        firstSeen: 1,
        archivedAt: null,
        deletedAt: null,
        blacklistRule: null,
        application: null,
        opinion: { possibility: 'alta' },
      },
    ]);
    assert.equal(picked.length, 1);
    const okState = await preparePosting({
      postingKey: picked[0].key,
      postingText: readFileSync(postingItPath, 'utf8'),
      materialDir,
      outDir: join(dir, 'out-good'),
      agentCommand: good,
      timeoutMs: 30_000,
    });
    assert.equal(okState.status, 'ready', JSON.stringify(okState));
  }),
);

void test(
  'A5: run.ts refuses to write into a non-empty folder',
  withTempDir((dir) => {
    const outDir = join(dir, 'nonempty');
    writeFileSync(join(dir, 'stub.mjs'), '#!/usr/bin/env node\n');
    chmodSync(join(dir, 'stub.mjs'), 0o755);
    execFileSync('mkdir', ['-p', outDir]);
    writeFileSync(join(outDir, 'existing.txt'), 'keep');
    const runScript = fileURLToPath(new URL('./run.ts', import.meta.url));
    assert.throws(() => {
      execFileSync(
        process.execPath,
        [
          runScript,
          '--material',
          materialDir,
          '--posting',
          postingItPath,
          '--agent',
          join(dir, 'stub.mjs'),
          '--out',
          outDir,
        ],
        { stdio: 'pipe' },
      );
    });
    assert.equal(readFileSync(join(outDir, 'existing.txt'), 'utf8'), 'keep');
  }),
);
