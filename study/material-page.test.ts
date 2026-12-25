import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Run } from '../../apps/server/src/core/exec.ts';
import { createPageReader, readMaterialPage } from './library.ts';

function setup(t: { after: (fn: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'hub-study-page-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'materiali');
  mkdirSync(join(dir, 'sub'), { recursive: true });
  writeFileSync(join(dir, 'sub', 'Felci.pdf'), 'x');
  writeFileSync(join(root, 'fuori.pdf'), 'x');
  symlinkSync(join(root, 'fuori.pdf'), join(dir, 'collegato.pdf'));
  return dir;
}

void test('reads one page of a listed PDF and runs pdftotext once', async (t) => {
  const dir = setup(t);
  let calls = 0;
  const run: Run = () => {
    calls += 1;
    return Promise.resolve({ stdout: 'Prima riga\nseconda riga\f\fTerza\f', stderr: '', code: 0 });
  };
  const reader = createPageReader(run);
  const read = (page: number) => readMaterialPage([dir], reader, { folder: 0, path: 'sub/Felci.pdf', page });
  assert.deepEqual(await read(1), { name: 'Felci.pdf', page: 1, pages: 3, text: 'Prima riga\nseconda riga' });
  assert.equal((await read(2)).text, '');
  assert.equal(calls, 1);
  await assert.rejects(read(4), { code: 'NOT_FOUND' });
});

void test('refuses what the library does not list', async (t) => {
  const dir = setup(t);
  const run: Run = () => assert.fail('must not run');
  const reader = createPageReader(run);
  for (const [folder, path] of [
    [0, '../fuori.pdf'],
    [0, 'sub/../sub/Felci.pdf'],
    [0, join(dir, 'sub', 'Felci.pdf')],
    [0, 'collegato.pdf'],
    [0, 'manca.pdf'],
    [1, 'sub/Felci.pdf'],
  ] as const) {
    await assert.rejects(readMaterialPage([dir], reader, { folder, path, page: 1 }), { code: 'NOT_FOUND' }, path);
  }
});

void test('an image-only PDF has a page without text, a failed read is an error that can be retried', async (t) => {
  const dir = setup(t);
  const input = { folder: 0, path: 'sub/Felci.pdf', page: 1 };
  const images: Run = () => Promise.resolve({ stdout: '\f\f', stderr: '', code: 0 });
  assert.equal((await readMaterialPage([dir], createPageReader(images), input)).text, '');
  let code = 1;
  const flaky: Run = () => Promise.resolve({ stdout: 'Ora si legge\f', stderr: '', code });
  const reader = createPageReader(flaky);
  await assert.rejects(readMaterialPage([dir], reader, input), { code: 'INTERNAL_SERVER_ERROR' });
  code = 0;
  assert.equal((await readMaterialPage([dir], reader, input)).text, 'Ora si legge');
});
