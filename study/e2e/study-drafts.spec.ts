import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pickDay } from '../../../apps/e2e/tests/day-field.ts';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { setUpAvailability } from './study-fixtures.ts';

const SIZES = [
  { width: 375, height: 812 },
  { width: 3840, height: 2160 },
];

async function shot(page: Page, name: string) {
  const dir = process.env.HUB_E2E_SHOTS;
  if (dir) await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()?.width}.png` });
}

const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();

function reset() {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  db.prepare("DELETE FROM progress WHERE plan_id IN ('example', '*')").run();
  db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
  db.prepare('DELETE FROM learning_backlog').run();
  db.prepare('DELETE FROM resources').run();
  db.close();
}

test.beforeEach(async ({ pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'drafts.json'));
  reset();
  expect((await pc.post('/trpc/study.activate', { data: { name: 'drafts.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
});
test.afterEach(reset);

for (const size of SIZES) {
  const phone = size.width < 768;

  test(`backlog keeps its draft and Enter saves at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/desk/studio?tab=backlog');
    const add = page.getByRole('button', { name: 'Aggiungi al backlog', exact: true });
    const form = page.getByRole('form', { name: 'Aggiungi al backlog' });
    const title = form.getByRole('textbox', { name: 'Titolo', exact: true });
    await add.click();
    await title.fill('Argomento in sospeso');
    if (phone) {
      await expect(page.getByRole('dialog', { name: 'Aggiungi al backlog' })).toBeVisible();
      await shot(page, 'backlog');
      await page.keyboard.press('Escape');
      await expect(form).toHaveCount(0);
    } else {
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await shot(page, 'backlog');
      await tab(page, 'Oggi');
      await tab(page, 'Backlog');
    }
    await add.click();
    await expect(title).toHaveValue('Argomento in sospeso');
    await title.press('Enter');
    await expect(form).toHaveCount(0);
    const row = page.getByRole('listitem', { name: 'Argomento in sospeso' });
    await expect(row).toBeInViewport();
    await add.click();
    await expect(title).toHaveValue('');
    await title.fill('Da buttare');
    await form.getByRole('button', { name: 'Annulla', exact: true }).click();
    await add.click();
    await expect(title).toHaveValue('');
  });

  test(`editing an error keeps its draft and Enter saves at ${size.width}px`, async ({ page, pc }) => {
    await page.setViewportSize(size);
    const saved = await pc.post('/trpc/study.setError', {
      data: {
        key: 'example/A01',
        reference: 'Foglio 2, es. 1',
        tried: '',
        cause: 'calculation',
        method: '',
        retry: null,
        result: null,
      },
    });
    expect(saved.ok()).toBe(true);
    await page.goto('/desk/studio?tab=ripasso');
    const open = page.getByRole('button', { name: 'Modifica: Foglio 2, es. 1', exact: true });
    const form = page.getByRole('form', { name: 'Modifica errore' });
    const reference = form.getByRole('textbox', { name: 'Riferimento' });
    await open.click();
    await reference.fill('Foglio 2, es. 4');
    if (phone) {
      await expect(page.getByRole('dialog', { name: 'Modifica errore' })).toBeVisible();
      await shot(page, 'error');
      await page.keyboard.press('Escape');
      await expect(form).toHaveCount(0);
    } else {
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await shot(page, 'error');
      await tab(page, 'Piano');
      await tab(page, 'Ripasso');
    }
    await open.click();
    await expect(reference).toHaveValue('Foglio 2, es. 4');
    await reference.press('Enter');
    await expect(form).toHaveCount(0);
    await page.getByRole('button', { name: 'Modifica: Foglio 2, es. 4', exact: true }).click();
    await expect(reference).toHaveValue('Foglio 2, es. 4');
  });

  test(`deadline keeps the picked day and saves as a form at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/desk/studio?tab=piano');
    const pill = page.getByRole('button', { name: 'Aggiungi scadenza' });
    const editor = page.locator('form').filter({ has: page.getByRole('button', { name: /^Scadenza · / }) });
    const day = editor.getByRole('button', { name: /^Scadenza · / });
    const save = editor.getByRole('button', { name: 'Salva', exact: true });
    if (phone) {
      // The button has its own row under the title.
      const title = (await page.getByRole('heading', { name: /^Piano · / }).boundingBox())!;
      const button = (await pill.boundingBox())!;
      expect(button.y).toBeGreaterThanOrEqual(title.y + title.height);
      expect(button.height).toBeLessThan(50);
    }
    await pill.click();
    const drawer = page.getByRole('dialog', { name: /^Scadenza · / });
    if (phone) await expect(drawer).toBeVisible();
    else {
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(editor).toHaveCSS('padding-left', '0px');
      await expect(editor).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    }
    const label = (await day.getAttribute('aria-label'))!.split(':')[0];
    const next = new Date(Date.now() + 40 * 86400000).toISOString().slice(0, 10);
    await pickDay(editor, label, next);
    const picked = (await day.getAttribute('aria-label'))!;
    if (phone) await page.keyboard.press('Escape');
    else await pill.click();
    await expect(editor).toHaveCount(0);
    await pill.click();
    await expect(day).toHaveAccessibleName(picked);
    await expect(save).toHaveAttribute('type', 'submit');
    await shot(page, 'deadline');
    await save.press('Enter');
    await expect(editor).toHaveCount(0);
  });

  test(`resource link keeps its draft and Enter saves at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/desk/studio?tab=libreria&subject=example:a');
    const refs = page.getByRole('region', { name: 'Riferimenti', exact: true });
    const add = refs.getByRole('button', { name: 'Aggiungi link', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Aggiungi link', exact: true });
    const title = dialog.getByRole('textbox', { name: 'Titolo', exact: true });
    const link = dialog.getByRole('textbox', { name: 'Link', exact: true });
    await add.click();
    await title.fill('Sito di prova');
    await link.fill('https://example.com/bozza');
    await shot(page, 'resource');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await add.click();
    await expect(title).toHaveValue('Sito di prova');
    await expect(link).toHaveValue('https://example.com/bozza');
    await link.press('Enter');
    await expect(dialog).toHaveCount(0);
    await expect(refs.getByRole('listitem', { name: 'Sito di prova' })).toBeVisible();
    await add.click();
    await expect(title).toHaveValue('');
  });

  test(`study mix keeps its draft and locks while saving at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/desk/studio?tab=piani');
    const hours = page.getByRole('spinbutton', { name: 'Ore a settimana' });
    await hours.fill('13');
    await tab(page, 'Oggi');
    await tab(page, 'Materie');
    await expect(hours).toHaveValue('13');
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/trpc/*study.setMix*', async (route) => {
      await held;
      await route.continue();
    });
    const form = page.locator('form').filter({ has: hours });
    await hours.press('Enter');
    const busy = form.locator('button[type="submit"]');
    await expect(busy).toHaveAttribute('aria-busy', 'true');
    await expect(hours).toBeDisabled();
    await hours.scrollIntoViewIfNeeded();
    await shot(page, 'mix');
    release();
    await expect(hours).toBeEnabled();
    await expect(hours).toHaveValue('13');
  });
}

for (const size of SIZES) {
  test(`the computed days summary sits under its title at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/desk/studio?tab=piano');
    const title = page.getByRole('heading', { name: 'Giornate calcolate' });
    const summary = page.getByText(/h a settimana · /).last();
    await expect(summary).toBeVisible();
    await title.scrollIntoViewIfNeeded();
    await shot(page, 'computed');
    const above = (await title.boundingBox())!;
    expect((await summary.boundingBox())!.y).toBeGreaterThanOrEqual(above.y + above.height);
  });
}
