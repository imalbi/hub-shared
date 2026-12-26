import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

test('a half-typed playlist name waits for the popover to open again', async ({ page }) => {
  await page.goto('/desk/media');
  const create = page.getByRole('button', { name: 'Crea playlist' });
  const name = page.getByRole('textbox', { name: 'Nome playlist' });
  await create.click();
  await name.fill('Mattina');
  await page.keyboard.press('Escape');
  await expect(name).toHaveCount(0);
  await create.click();
  await expect(name).toHaveValue('Mattina');
});
