import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

const PHONE = { width: 375, height: 812 };
test.use({ viewport: PHONE });

test('on the phone the Pomodoro settings are a bottom drawer, whole, with Salva in view', async ({ page }) => {
  await page.goto('/desk/studio');
  const gear = page.getByRole('button', { name: 'Impostazioni Pomodoro' });
  await gear.click();
  const sheet = page.getByRole('dialog', { name: 'Impostazioni Pomodoro' });
  const panel = sheet.locator('[data-modal-panel]');
  await expect
    .poll(async () => {
      const box = await panel.boundingBox();
      return box && [box.x, box.width, box.y + box.height];
    })
    .toEqual([0, PHONE.width, PHONE.height]);
  await expect(sheet.getByRole('button', { name: 'Salva', exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: test.info().outputPath('pomodoro-settings.png') });
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(gear).toBeFocused();
});
