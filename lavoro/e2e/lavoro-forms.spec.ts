import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import type { Page } from '../../../apps/e2e/tests/fixtures.ts';
import { collect } from './support.ts';

const dialogs = (page: Page) => page.locator('dialog[open]');

async function shot(page: Page, name: string) {
  const dir = process.env.HUB_E2E_SHOTS;
  if (!dir) return;
  const desk = page.viewportSize() ?? { width: 1920, height: 1080 };
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.screenshot({ path: `${dir}/lavoro-${name}-desk.png`, animations: 'disabled' });
  await page.setViewportSize(desk);
}

async function openApplication(page: Page, title: string) {
  await page.getByText(title).first().click();
  const dialog = dialogs(page).first();
  await expect(dialog.getByText('Dettagli candidatura')).toBeVisible();
  return dialog;
}

async function close(page: Page) {
  await dialogs(page).first().getByRole('button', { name: 'Chiudi', exact: true }).click();
  await expect(dialogs(page)).toHaveCount(0);
}

async function openImport(page: Page) {
  await page.getByRole('button', { name: 'Altre azioni di raccolta' }).click();
  await page.getByRole('menuitem', { name: 'Importa da link' }).click();
  const dialog = dialogs(page).first();
  await expect(dialog.getByText('Importa annuncio da link')).toBeVisible();
  return dialog;
}

async function escape(page: Page) {
  await page.keyboard.press('Escape');
  await expect(dialogs(page)).toHaveCount(0);
}

test.describe('Lavoro forms keep what was typed', () => {
  test('notes and reason typed right before closing or switching posting are saved', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    let dialog = await openApplication(page, 'Lead Architect');
    await dialog.locator('#app-notes').fill('nota inventata lampo');
    await close(page);
    dialog = await openApplication(page, 'Lead Architect');
    await expect(dialog.locator('#app-notes')).toHaveValue('nota inventata lampo');
    await page.reload();
    await expect(dialogs(page).first().locator('#app-notes')).toHaveValue('nota inventata lampo');

    await dialog.locator('#app-status-select').selectOption('rejected');
    await dialogs(page).first().locator('#app-reason').fill('motivo inventato');
    await escape(page);
    dialog = await openApplication(page, 'Lead Architect');
    await page.reload();
    await expect(dialogs(page).first().locator('#app-reason')).toHaveValue('motivo inventato');

    // A half typed interview stays with its own posting.
    const label = dialogs(page).first().getByRole('textbox', { name: 'Colloqui' });
    await label.fill('colloquio a meta');
    await close(page);
    await openApplication(page, 'Staff Developer');
    await expect(dialogs(page).first().getByRole('textbox', { name: 'Colloqui' })).toHaveValue('');
    await close(page);
    await openApplication(page, 'Lead Architect');
    await expect(dialogs(page).first().getByRole('textbox', { name: 'Colloqui' })).toHaveValue('colloquio a meta');
  });

  test('a note that failed to save stays in the field', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    let dialog = await openApplication(page, 'Staff Developer');
    await page.route('**/trpc/lavoro.setApplication*', (route) => route.abort());
    await dialog.locator('#app-notes').fill('nota non salvata');
    await close(page);
    dialog = await openApplication(page, 'Staff Developer');
    await expect(dialog.locator('#app-notes')).toHaveValue('nota non salvata');
  });

  test('a mail address that failed stays and says so', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    let dialog = await openApplication(page, 'Staff Developer');
    await page.route('**/trpc/lavoro.addresses.add*', (route) => route.abort());
    const address = dialog.getByRole('textbox', { name: 'Aggiungi indirizzo' });
    await address.fill('selezione@azienda-inventata.test');
    await address.press('Enter');
    // The empty state of the mail list keeps an empty alert of its own.
    await expect(dialog.getByRole('alert').filter({ hasText: /\S/ })).toBeVisible();
    await close(page);
    dialog = await openApplication(page, 'Staff Developer');
    await expect(dialog.getByRole('textbox', { name: 'Aggiungi indirizzo' })).toHaveValue(
      'selezione@azienda-inventata.test',
    );
  });

  test('import: Enter reads, the draft survives Escape, Annulla drops it, saving opens the posting', async ({
    page,
  }) => {
    await page.goto('/desk/ricerca');
    let dialog = await openImport(page);
    await dialog.getByLabel('URL annuncio').fill('https://example.com/fixture-job');
    await dialog.getByLabel('URL annuncio').press('Enter');
    await expect(dialog.getByLabel('Titolo')).toHaveValue('Fixture React Dev');
    await dialog.getByLabel('Titolo').fill('Ruolo inventato');
    await escape(page);
    dialog = await openImport(page);
    await expect(dialog.getByLabel('Titolo')).toHaveValue('Ruolo inventato');
    await dialog.getByRole('button', { name: 'Annulla', exact: true }).click();
    dialog = await openImport(page);
    await expect(dialog.getByLabel('URL annuncio')).toHaveValue('');

    await dialog.getByLabel('URL annuncio').fill('https://example.com/fixture-job');
    await dialog.getByLabel('URL annuncio').press('Enter');
    await expect(dialog.getByLabel('Azienda')).toHaveValue('TechCorp');
    await page.route('**/trpc/lavoro.importSave*', (route) => route.abort());
    await dialog.getByRole('button', { name: 'Salva annuncio' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await shot(page, 'import');
    await page.unroute('**/trpc/lavoro.importSave*');
    await dialog.getByRole('button', { name: 'Salva annuncio' }).click();
    await expect(dialogs(page).first().getByText('Fixture React Dev').first()).toBeVisible();
    await expect(page).toHaveURL(/job=/);
    await close(page);
    dialog = await openImport(page);
    await expect(dialog.getByLabel('URL annuncio')).toHaveValue('');
  });

  test('edit posting: a failure is announced and the draft survives', async ({ page }) => {
    await collect(page);
    await page.getByText('Fullstack Developer Web').click();
    const open = async () => {
      await dialogs(page).first().getByRole('button', { name: 'Modifica', exact: true }).click();
      return dialogs(page).nth(1);
    };
    let edit = await open();
    await edit.getByLabel('Titolo').fill('Titolo inventato');
    await page.keyboard.press('Escape');
    await expect(dialogs(page)).toHaveCount(1);
    edit = await open();
    await expect(edit.getByLabel('Titolo')).toHaveValue('Titolo inventato');
    await page.route('**/trpc/lavoro.edit*', (route) => route.abort());
    await edit.getByRole('button', { name: 'Salva modifiche' }).click();
    await expect(edit.getByRole('alert')).toBeVisible();
    await shot(page, 'edit');
    await edit.getByRole('button', { name: 'Annulla', exact: true }).click();
    edit = await open();
    await expect(edit.getByLabel('Titolo')).toHaveValue('Fullstack Developer Web');
  });

  test('rule form: pending, then the text stays on failure and across tabs', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=regole');
    const answer = Promise.withResolvers<void>();
    await page.route('**/trpc/lavoro.rules.create*', async (route) => {
      await answer.promise;
      await route.abort();
    });
    const value = page.getByRole('combobox', { name: 'Valore' }).or(page.locator('#rule-value'));
    await value.fill('Azienda Inventata');
    const save = page.locator('form button[type="submit"]').filter({ hasText: 'Salva' });
    await save.click();
    await expect(save).toBeDisabled();
    await expect(value).toHaveValue('Azienda Inventata');
    answer.resolve();
    await expect(page.locator('form [role="alert"]')).toBeVisible();
    await expect(value).toHaveValue('Azienda Inventata');
    await shot(page, 'rule');
    await page.getByRole('tab', { name: /^Candidature/ }).click();
    await page.getByRole('tab', { name: 'Regole' }).click();
    await expect(value).toHaveValue('Azienda Inventata');
  });
});
