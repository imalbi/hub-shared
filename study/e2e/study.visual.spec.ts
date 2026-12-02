import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { freezePomodoro } from '../../../apps/e2e/tests/pomodoro-visual.ts';
import { legibleDay, separatorDay } from './study-fixtures.ts';
import { chooseTheme } from '../../../apps/e2e/tests/themes.ts';

test.beforeAll(async ({ request }) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.close();
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'visual.json'));
  expect((await request.post(`${PC_URL}/trpc/study.activate`, { data: { name: 'visual.json' } })).ok()).toBe(true);
  // Every weekday, so Oggi and Piano never depend on the day the suite runs.
  const mix = { hours: 10, mix: { 'example:a': 50, 'example:b': 50 } };
  expect((await request.post(`${PC_URL}/trpc/study.setMix`, { data: mix })).ok()).toBe(true);
  const days = { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 };
  expect((await request.post(`${PC_URL}/trpc/study.setAvailability`, { data: days })).ok()).toBe(true);
});

test('Sistema and a scrolling Piano align their rightmost panel edges', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 2160 });
  await page.goto('/desk/system');
  const system = page.getByRole('region', { name: 'Audio', exact: true });
  await expect(system).toBeVisible();
  expect(
    await page.locator('[data-page-scroller]').evaluate((element) => element.scrollHeight <= element.clientHeight),
  ).toBe(true);
  const right = (await system.boundingBox())!.x + (await system.boundingBox())!.width;
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const row = db.prepare("SELECT data FROM days WHERE plan_id = 'example' AND id = 'A01'").get();
  if (typeof row?.data !== 'string') throw new Error('The example plan is not active');
  const day = JSON.parse(row.data);
  const insert = db.prepare("INSERT INTO days (plan_id, id, position, data) VALUES ('example', ?, ?, ?)");
  for (let i = 0; i < 210; i++) {
    const id = `extra-${i}`;
    insert.run(id, i + 3, JSON.stringify({ ...day, id }));
  }
  try {
    await page.goto('/desk/studio?tab=piano');
    const piano = page.getByRole('region', { name: /Piano · Piano di esempio/ });
    await expect(piano).toBeVisible();
    const surface = page.locator('[data-page-scroller]');
    expect(await surface.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
    const panel = page.getByRole('tabpanel');
    await surface.evaluate((element) => element.scrollTo(0, 400));
    expect(await surface.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await panel.evaluate((element) => element.scrollTop)).toBe(0);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight === document.documentElement.clientHeight),
    ).toBe(true);
    const box = (await piano.boundingBox())!;
    expect(Math.abs(box.x + box.width - right)).toBeLessThanOrEqual(1);
  } finally {
    db.prepare("DELETE FROM days WHERE plan_id = 'example' AND id LIKE 'extra-%'").run();
    db.close();
  }
});

/** Gives Ripasso something to list without touching the other Studio baselines: undone by the returned function. */
function seedReview() {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const row = db.prepare("SELECT data FROM days WHERE plan_id = 'example' AND id = 'A01'").get();
  if (typeof row?.data !== 'string') throw new Error('The example plan is not active');
  const original = row.data;
  const day = JSON.parse(original);
  day.blocks[0].steps.push({ id: 'A01.m.2', text: 'Disegna una foglia.' });
  db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(JSON.stringify(day));
  const insert = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('example', ?, ?, ?)");
  insert.run('step', 'A01.m.1', 'done');
  insert.run('autonomy', 'plants', 'red');
  insert.run('autonomy', 'stars', 'yellow');
  insert.run(
    'error',
    'seed-error',
    JSON.stringify({
      day: 'A01',
      reference: 'Foglio 1, es. 3',
      tried: 'Ho diviso per due',
      cause: 'calculation',
      method: 'Converti prima le unita',
      retry: 'example/B01',
      result: null,
    }),
  );
  return () => {
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(original);
    db.prepare("DELETE FROM progress WHERE plan_id = 'example'").run();
    db.close();
  };
}

/** Oggi with the shape of a real plan (no phases, long nested paths, day materials): undone by the returned function. */
function seedLong(day: typeof legibleDay | typeof separatorDay = legibleDay) {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const dayRow = db.prepare("SELECT data FROM days WHERE plan_id = 'example' AND id = 'A01'").get();
  const planRow = db.prepare("SELECT header FROM plans WHERE id = 'example'").get();
  if (typeof dayRow?.data !== 'string' || typeof planRow?.header !== 'string')
    throw new Error('The example plan is not active');
  const header = JSON.parse(planRow.header);
  db.prepare("UPDATE plans SET header = ? WHERE id = 'example'").run(JSON.stringify({ ...header, phases: [] }));
  db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(JSON.stringify(day));
  return () => {
    db.prepare("UPDATE plans SET header = ? WHERE id = 'example'").run(planRow.header);
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'example' AND id = 'A01'").run(dayRow.data);
    db.close();
  };
}

function seedResources() {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM resources WHERE id IN ('visual-note', 'visual-pdf', 'visual-link')").run();
  const insert = db.prepare(
    "INSERT INTO resources (id, plan_id, subject_id, title, kind, body, url, path, folder, page, pinned) VALUES (?, 'example', 'a', ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insert.run(
    'visual-note',
    'Scheda foglia',
    'note',
    '# La foglia\n\n- Lembo: raccoglie la luce.\n- Picciolo: collega la foglia al ramo.\n\n| Parte | Funzione |\n| --- | --- |\n| Lembo | Luce |\n\n[Riferimento](https://example.com/plants)',
    '',
    '',
    null,
    null,
    1,
  );
  insert.run('visual-pdf', 'Dispensa di botanica', 'pdf', '', '', 'dispensa.pdf', 0, 2, 1);
  insert.run('visual-link', 'Atlante botanico', 'link', '', 'https://example.com/plants', '', null, null, 0);
  return () => {
    db.prepare("DELETE FROM resources WHERE id IN ('visual-note', 'visual-pdf', 'visual-link')").run();
    db.close();
  };
}

for (const theme of [
  { name: 'Scuro', id: 'ink' },
  { name: 'Chiaro', id: 'paper' },
]) {
  for (const width of [3840, 375]) {
    // One theme is enough for the note dialog: paper is covered by the Oggi baseline below.
    if (theme.id !== 'ink') continue;
    test(`Appunto ${width} ${theme.id}`, async ({ page }) => {
      const restore = seedResources();
      try {
        await page.setViewportSize({ width: 3840, height: 2160 });
        await page.goto('/desk/settings/appearance');
        await chooseTheme(page, theme.name);
        await page.setViewportSize({ width, height: width === 375 ? 812 : 2160 });
        await page.goto('/desk/studio?tab=libreria&subject=example:a');
        const open = page
          .getByRole('listitem', { name: 'Scheda foglia', exact: true })
          .getByRole('button', { name: 'Apri, Scheda foglia', exact: true });
        await open.click();
        const dialog = page.getByRole('dialog', { name: 'Scheda foglia', exact: true });
        await expect(dialog.getByRole('table')).toBeVisible();
        // The button shows its "Fatto" receipt for 2 s after the click; shoot once it has gone back to "Apri".
        await expect(open).toContainText('Fatto');
        await expect(open).not.toContainText('Fatto');
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.mouse.move(0, 0);
        await expect(page).toHaveScreenshot(`study-resource-note-${width}-${theme.id}.png`, { animations: 'disabled' });
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 3840, height: 2160 });
        await page.goto('/desk/settings/appearance');
        await chooseTheme(page, 'Scuro');
      } finally {
        restore();
      }
    });
  }
  // 4K only (the desk's real size); 1920 differs by the fluid root alone, which the shell specs cover.
  for (const size of [{ width: 3840, height: 2160 }]) {
    for (const tab of [
      { name: 'Oggi', id: 'studio' },
      { name: 'Piano', id: 'piano' },
      { name: 'Materie', id: 'piani' },
      { name: 'Libreria', id: 'libreria' },
      { name: 'Ripasso', id: 'ripasso' },
      { name: 'Backlog', id: 'backlog' },
      { name: 'Oggi lungo', id: 'studio', long: true },
      { name: 'Oggi separatori', id: 'studio', separators: true },
      { name: 'Piano separatori', id: 'piano', separators: true },
    ]) {
      // Paper once, on Oggi: the other tabs use the same tokens.
      if (theme.id === 'paper' && (tab.id !== 'studio' || tab.long || tab.separators)) continue;
      test(`${tab.name} ${size.width} ${theme.id}`, async ({ page }) => {
        const restoreResources = tab.id === 'studio' || tab.id === 'libreria' ? seedResources() : undefined;
        const restore =
          tab.id === 'ripasso'
            ? seedReview()
            : tab.separators
              ? seedLong(separatorDay)
              : tab.long
                ? seedLong()
                : undefined;
        try {
          await page.setViewportSize(size);
          await freezePomodoro(page);
          // Oggi finds today's blocks by the client date, which must match the server's: local noon today (UTC noon is yesterday from 00:00 to 01:00 CET).
          await page.clock.setFixedTime(new Date(new Date().setHours(12, 0, 0, 0)));
          await answerQueries(page, {
            health: { ok: true, uptime: 42 },
            'pomodoro.today': [],
            'study.backlog': [
              {
                position: 1,
                id: 'visual-course',
                title: 'Corso di esempio',
                note: 'Un argomento alla volta, quando ho tempo.',
                url: 'https://example.com/course',
                status: 'todo',
              },
              { position: 2, id: 'visual-active', title: 'Riprendere le basi', note: '', url: '', status: 'active' },
              {
                position: 3,
                id: 'visual-completed',
                title: 'Introduzione completata',
                note: '',
                url: '',
                status: 'completed',
              },
            ],
          });
          await page.goto('/desk/settings/appearance');
          await chooseTheme(page, theme.name);
          await page.goto(`/desk/studio?tab=${tab.id}`);
          if (tab.id === 'studio') {
            await expect(page.getByRole('heading', { name: /^Oggi · / })).toBeVisible();
            await expect(page.getByText('Sessioni completate oggi: 0')).toBeVisible();
            await expect(page.getByRole('listitem', { name: 'Scheda foglia', exact: true })).toBeVisible();
          } else if (tab.id === 'ripasso') await expect(page.getByText('Foglio 1, es. 3')).toBeVisible();
          else if (tab.id === 'backlog')
            await expect(page.getByRole('heading', { name: 'Corso di esempio' })).toBeVisible();
          else if (tab.id === 'libreria') {
            await expect(page.getByText('dispensa.pdf', { exact: false })).toBeVisible();
            await expect(page.getByRole('listitem', { name: 'Scheda foglia', exact: true })).toBeVisible();
          } else await expect(page.getByText('Piano di esempio').first()).toBeVisible();
          await page.evaluate(async () => {
            await document.fonts.ready;
          });
          await page.mouse.move(0, 0);
          // The mask hides a date but keeps its width, which changes with the day: give the masked headings fixed text.
          await page.evaluate(() => {
            for (const heading of document.querySelectorAll('h1, h2, h3, h4')) {
              const text = heading.textContent ?? '';
              if (text.startsWith('Oggi · ')) heading.textContent = 'Oggi · mercoledì 30 settembre';
              else if (heading.tagName === 'H3' && /\d{1,2} [a-z]+$/.test(text))
                heading.textContent = 'mercoledì 30 settembre';
            }
          });
          await expect(page).toHaveScreenshot(
            `study-${tab.separators ? `separators-${tab.id}` : tab.long ? 'oggi-long' : tab.id}-${size.width}-${theme.id}.png`,
            {
              animations: 'disabled',
              // Dates come from the server clock: keep them out of the picture.
              mask: [
                page.getByRole('heading', { name: /^Oggi · / }),
                page.locator('[data-study-next]'),
                page.getByRole('heading', { level: 3, name: /\d{1,2} [a-z]+$/ }),
              ],
            },
          );
          await page.goto('/desk/settings/appearance');
          await chooseTheme(page, 'Scuro');
        } finally {
          restore?.();
          restoreResources?.();
        }
      });
    }
  }
}
