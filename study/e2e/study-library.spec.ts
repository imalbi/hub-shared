import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

test('library keeps its heading, filters and first row in place while the skeleton loads', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*study.library*', async (route) => {
    await pending;
    await route.continue();
  });
  await page.goto('/desk/studio?tab=libreria');
  const skeleton = page
    .getByRole('region', { name: 'Libreria', exact: true })
    .getByRole('status', { name: 'Caricamento' });
  await expect(skeleton).toBeVisible();
  const heading = page.getByRole('heading', { name: 'Libreria' });
  const panel = page.locator('section').filter({ has: heading });
  const blocks = [
    heading,
    page.getByRole('textbox', { name: 'Cerca materiale' }),
    page.getByRole('button', { name: 'Cartella: Tutte' }),
    panel.locator('li').first(),
  ];
  const before = await Promise.all(blocks.map((block) => block.boundingBox()));
  release();
  await expect(skeleton).toHaveCount(0);
  await expect(page.getByText('dispensa.pdf', { exact: false })).toBeVisible();
  const after = await Promise.all(blocks.map((block) => block.boundingBox()));
  for (const [index, previous] of before.entries()) {
    const current = after[index];
    if (!previous || !current) throw new Error('Library block is not laid out');
    expect(Math.abs(previous.y - current.y)).toBeLessThanOrEqual(8);
    expect(Math.abs(previous.x - current.x)).toBeLessThanOrEqual(8);
    expect(Math.abs(previous.width - current.width)).toBeLessThanOrEqual(8);
  }
});

test('library searches, filters, opens and downloads material', async ({ page }) => {
  await page.goto('/desk/studio?tab=libreria');
  await expect(page.getByText('dispensa.pdf', { exact: false })).toBeVisible();
  await page.getByRole('textbox', { name: 'Cerca materiale' }).fill('mancante');
  await expect(page.getByText('dispensa.pdf', { exact: false })).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Nessun giorno disponibile' })).toBeVisible();
  await page.getByRole('textbox', { name: 'Cerca materiale' }).fill('dispensa');
  await page.getByRole('button', { name: 'Cartella: Tutte' }).click();
  await page.getByRole('option', { name: 'materiali' }).click();
  const response = page.waitForResponse((item) => item.url().includes('/files/') && item.url().includes('inline=1'));
  const popup = page.waitForEvent('popup').then((tab) => ({ tab, download: tab.waitForEvent('download') }));
  await page.getByRole('button', { name: 'Apri', exact: true }).click();
  const { tab, download: material } = await popup;
  const opened = await material;
  expect(opened.url()).toMatch(/^blob:/);
  expect((await response).headers()['content-disposition']).toMatch(/^inline;/);
  await tab.close();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Scarica' }).click();
  expect((await download).suggestedFilename()).toBe('dispensa.pdf');
});

test('today links a PDF page and starts focus for its day', async ({ page, pc }) => {
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.days[0].blocks[0].steps[0].file = { path: 'dispensa.pdf', page: 3 };
  await writeFile(join(inbox, 'material-test.json'), JSON.stringify(plan));
  expect((await pc.post('/trpc/study.activate', { data: { name: 'material-test.json' } })).ok()).toBe(true);
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const preferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const availability = db
    .prepare("SELECT value FROM progress WHERE plan_id = '*' AND kind = 'availability' AND id = 'availability'")
    .get();
  db.close();
  expect(
    (await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { 'example:a': 100, 'example:b': 0 } } })).ok(),
  ).toBe(true);
  expect(
    (await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 2 } })).ok(),
  ).toBe(true);
  await page.goto('/desk/studio');
  const step = page.getByText('Descrivi una foglia.').locator('..');
  const popup = page.waitForEvent('popup').then((tab) => ({ tab, download: tab.waitForEvent('download') }));
  await step.getByRole('button', { name: 'Apri' }).click();
  const { tab, download } = await popup;
  const opened = await download;
  expect(opened.url()).toMatch(/#page=3$/);
  await tab.close();
  try {
    await page.getByRole('button', { name: 'Avvia Pomodoro' }).click();
    await expect(page.getByText('Studio: 0,1 min')).toBeVisible({ timeout: 15000 });
  } finally {
    const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
    if (state.phase !== 'idle') await pc.post('/trpc/pomodoro.stop', { data: {} });
    const db = new DatabaseSync(fakeStoragePath('hub-e2e.db'));
    try {
      db.prepare('DELETE FROM pomodoro_sessions WHERE tag = ?').run('study/example/A01/A01.m');
    } finally {
      db.close();
    }
    const studyDb = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
    try {
      studyDb.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
      if (preferences)
        studyDb
          .prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)")
          .run(preferences.weekly_hours, preferences.mix);
      studyDb
        .prepare("DELETE FROM progress WHERE plan_id = '*' AND kind = 'availability' AND id = 'availability'")
        .run();
      if (availability)
        studyDb
          .prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', 'availability', 'availability', ?)")
          .run(availability.value);
    } finally {
      studyDb.close();
    }
  }
  const state = (await (await pc.get('/trpc/pomodoro.state')).json()).result.data;
  expect(state.phase).toBe('idle');
  expect(state.tag).toBeNull();
  const today = (await (await pc.get('/trpc/pomodoro.today')).json()).result.data;
  expect(today.some((session: { tag: string | null }) => session.tag === 'study/example/A01/A01.m')).toBe(false);
});

for (const viewport of [
  { width: 3840, height: 2160 },
  { width: 375, height: 812 },
]) {
  test(`material failures use Italian copy at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/desk/studio?tab=libreria');
    await page.getByRole('textbox', { name: 'Cerca materiale' }).fill('dispensa');
    await page.evaluate(() => {
      window.open = () => null;
    });
    await page.getByRole('button', { name: 'Apri', exact: true }).click();
    await expect(page.getByText('Consenti i popup per aprire il materiale.', { exact: true })).toBeVisible();
    await page.route('**/trpc/*study.openMaterial*', (route) => route.abort());
    await page.getByRole('button', { name: 'Scarica', exact: true }).click();
    await expect(page.getByText('Materiale non disponibile. Riprova.', { exact: true })).toBeVisible();
  });
}
