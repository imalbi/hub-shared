import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { filterSearchBarRows } from '../../apps/server/src/core/node-protocol.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import type { Run } from '../../apps/server/src/core/exec.ts';
import { days, plans, progress, resources } from './schema.ts';
import { createStudySearchSource } from './search-source.ts';

const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));

void test('B1: study indexes steps, notes, resources, and PDF pages once until the file changes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'hub-study-search-'));
  const db = openDatabase(':memory:', migrations);
  t.after(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const pdfFile = join(dir, 'dispensa.pdf');
  writeFileSync(pdfFile, '%PDF-1.4 fake v1');

  let pdfCalls = 0;
  let pageOne = 'Equazioni differenziali ordinarie';
  const fakeRun: Run = () => {
    pdfCalls += 1;
    return Promise.resolve({
      stdout: `${pageOne}\fIntegrali impropri\f`,
      stderr: '',
      code: 0,
    });
  };

  db.insert(plans)
    .values({
      id: 'p1',
      version: 1,
      active: true,
      header: JSON.stringify({
        schema: 'hub.study-plan/1',
        id: 'p1',
        title: 'Analisi',
        version: 1,
        subjects: [{ id: 's1', name: 'Matematica' }],
        threads: [],
        phases: [],
        method: [],
      }),
    })
    .run();

  db.insert(days)
    .values({
      planId: 'p1',
      id: 'd1',
      position: 0,
      data: JSON.stringify({
        id: 'd1',
        subject: 's1',
        title: 'Ripasso serie',
        threads: [],
        recall: [],
        kind: 'study',
        blocks: [
          {
            id: 'b1',
            title: 'Serie numeriche',
            steps: [{ id: 'st1', text: 'Criterio del rapporto' }],
          },
        ],
        check: 'Esercizio finale',
      }),
    })
    .run();

  db.insert(progress).values({ planId: 'p1', kind: 'note', id: 'd1', value: 'Rivedere convergenza assoluta' }).run();
  db.insert(progress).values({ planId: 'p1', kind: 'doneAt', id: 'd1', value: '2026-08-10T10:00:00.000Z' }).run();
  db.insert(resources)
    .values({
      id: 'r1',
      planId: 'p1',
      subjectId: 's1',
      title: 'Formulario limiti',
      kind: 'note',
      body: 'Limiti notevoli fondamentali',
    })
    .run();

  const source = createStudySearchSource({ db, materialDirs: [dir], run: fakeRun });
  const v1 = await source.version?.();
  const rows1 = await source.rows();
  assert.equal(pdfCalls, 1);

  const dayRow = rows1.find((r) => r.id === 'day:p1/d1');
  assert.ok(dayRow);
  assert.equal(dayRow.href, '/desk/studio?tab=piano');
  assert.equal(dayRow.day, '2026-08-10');
  assert.match(dayRow.text, /Criterio del rapporto/);
  assert.match(dayRow.text, /convergenza assoluta/);

  const resRow = rows1.find((r) => r.id === 'res:r1');
  assert.ok(resRow);
  assert.equal(resRow.href, '/desk/studio?tab=libreria');
  assert.match(resRow.text, /Limiti notevoli/);

  const p1Row = rows1.find((r) => r.id === 'pdf:0:dispensa.pdf#p1');
  const p2Row = rows1.find((r) => r.id === 'pdf:0:dispensa.pdf#p2');
  assert.ok(p1Row);
  assert.ok(p2Row);
  assert.equal(p1Row.href, '/desk/studio?tab=libreria&pdf=0%3Adispensa.pdf&page=1');
  assert.equal(
    filterSearchBarRows([{ module: 'study', title: p1Row.title, excerpt: '', day: null, href: p1Row.href }]).length,
    1,
  );
  assert.match(p1Row.text, /Equazioni differenziali/);
  assert.match(p2Row.text, /Integrali impropri/);

  // Re-reading rows when only DB changed must NOT re-invoke pdftotext.
  db.insert(resources)
    .values({
      id: 'r2',
      planId: 'p1',
      subjectId: 's1',
      title: 'Appunti extra',
      kind: 'note',
      body: 'Nuova nota',
    })
    .run();
  const v2 = await source.version?.();
  assert.notEqual(v2, v1);
  await source.rows();
  assert.equal(pdfCalls, 1, 'unchanged PDF must be served from cache');

  // Changing the PDF file invalidates both version and cache.
  pageOne = 'Serie di Fourier aggiornate';
  writeFileSync(pdfFile, '%PDF-1.4 fake v2 with more bytes');
  const future = new Date(Date.now() + 2000);
  utimesSync(pdfFile, future, future);

  const v3 = await source.version?.();
  assert.notEqual(v3, v2);
  const rows3 = await source.rows();
  assert.equal(pdfCalls, 2);
  assert.match(rows3.find((r) => r.id === 'pdf:0:dispensa.pdf#p1')?.text ?? '', /Fourier/);
});

void test('the same PDF kept in two folders gives each page once, from the first folder', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hub-study-search-'));
  const db = openDatabase(':memory:', migrations);
  t.after(() => {
    db.$client.close();
    rmSync(root, { recursive: true, force: true });
  });
  const dirs = ['a', 'b'].map((name) => join(root, name));
  for (const dir of dirs) {
    mkdirSync(dir);
    writeFileSync(join(dir, 'Felci.pdf'), 'x');
  }
  // Same name, other text: not a copy.
  mkdirSync(join(dirs[1] ?? '', 'altro'));
  writeFileSync(join(dirs[1] ?? '', 'altro', 'Felci.pdf'), 'y');
  const run: Run = (_bin, args) =>
    Promise.resolve({
      stdout: (args.at(-2) ?? '').includes('altro') ? 'Spore\f' : 'Fronde\fRizoma\f',
      stderr: '',
      code: 0,
    });
  const rows = await createStudySearchSource({ db, materialDirs: dirs, run }).rows();
  assert.deepEqual(
    rows.map((row) => row.id),
    ['pdf:0:Felci.pdf#p1', 'pdf:0:Felci.pdf#p2', 'pdf:1:altro/Felci.pdf#p1'],
  );
});

void test('a day finished just after local midnight is found under that day', async (t) => {
  const zone = process.env.TZ;
  process.env.TZ = 'Europe/Rome';
  const db = openDatabase(':memory:', migrations);
  t.after(() => {
    db.$client.close();
    if (zone === undefined) delete process.env.TZ;
    else process.env.TZ = zone;
  });
  const header = { schema: 'hub.study-plan/1', id: 'p1', title: 'Analisi', version: 1 };
  db.insert(plans)
    .values({
      id: 'p1',
      version: 1,
      active: true,
      header: JSON.stringify({ ...header, subjects: [], threads: [], phases: [], method: [] }),
    })
    .run();
  const data = {
    id: 'd1',
    subject: 's1',
    title: 'Ripasso',
    threads: [],
    recall: [],
    kind: 'study',
    blocks: [],
    check: '',
  };
  db.insert(days)
    .values({ planId: 'p1', id: 'd1', position: 0, data: JSON.stringify(data) })
    .run();
  db.insert(progress).values({ planId: 'p1', kind: 'doneAt', id: 'd1', value: '2026-08-10T22:30:00.000Z' }).run();

  const source = createStudySearchSource({ db, materialDirs: [], run: () => Promise.reject(new Error('no PDF')) });
  const [row] = await source.rows();

  assert.equal(row?.day, '2026-08-11');
});
