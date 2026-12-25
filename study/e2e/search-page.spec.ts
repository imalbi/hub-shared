import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

const SHOTS = process.env.HUB_E2E_SHOTS;
// The text of this invented PDF is in `root/study/exam-fake.ts`.
const file = () => fakeStoragePath('study', 'materiali', 'Felci.pdf');
const link = (name: string, page: number) =>
  `${PC_URL}/desk/studio?${new URLSearchParams({ tab: 'libreria', pdf: `0:${name}`, page: String(page) })}`;

test.beforeEach(async () => {
  await mkdir(fakeStoragePath('study', 'materiali'), { recursive: true });
  await writeFile(file(), 'invented');
});
test.afterEach(async () => {
  await rm(file(), { force: true });
});

const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}-${page.viewportSize()?.width}.png`) });
};

for (const viewport of [
  { width: 375, height: 812 },
  { width: 1440, height: 900 },
]) {
  test(`a search result opens its page of the PDF, at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(link('Felci.pdf', 1));
    const panel = page.getByRole('dialog', { name: 'Felci.pdf' });
    const button = (name: string) => panel.getByRole('button', { name, exact: true });
    await expect(panel.getByText('Pagina 1 di 3')).toBeVisible();
    await expect(panel.getByText('Le felci non fanno fiori.')).toHaveText(
      'Le felci non fanno fiori.\nSi riproducono con le spore.',
      { useInnerText: true },
    );
    await expect(button('Pagina precedente')).toBeDisabled();
    await expect(button('Apri il PDF')).toBeVisible();
    await shot(page, 'page-1');

    const entries = await page.evaluate(() => history.length);
    await button('Pagina successiva').click();
    await expect(panel.getByText('Questa pagina non ha testo, solo immagini')).toBeVisible();
    await expect(page).toHaveURL(/page=2/);
    await shot(page, 'page-2');
    await button('Pagina successiva').click();
    await expect(panel.getByText('I sori stanno sotto la fronda.')).toBeVisible();
    await expect(button('Pagina successiva')).toBeDisabled();
    expect(await page.evaluate(() => history.length)).toBe(entries);

    await page.reload();
    await expect(panel.getByText('Pagina 3 di 3')).toBeVisible();

    await button('Chiudi').click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(`${PC_URL}/desk/studio?tab=libreria`);
  });

  test(`a result whose file is gone says so, at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto(link('Manca.pdf', 2));
    const panel = page.getByRole('dialog', { name: 'Manca.pdf' });
    await expect(panel.getByText("Questo file non c'è più")).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Apri il PDF' })).toHaveCount(0);
    await shot(page, 'gone');
  });
}
