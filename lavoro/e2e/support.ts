// The private folder cannot resolve `@playwright/test`, so it comes through the shared fixtures.
import { expect, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';

/** A collection run from the page: the start of a test that reads collected postings. */
export async function collect(page: Page) {
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
}

export async function holdButton(
  page: { mouse: { down(): Promise<void>; up(): Promise<void> }; waitForTimeout(ms: number): Promise<void> },
  button: { hover(): Promise<void> },
) {
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(1200);
  await page.mouse.up();
}

/** Picks the status of an application in its panel, with the control the owner uses. */
export async function pickStatus(panel: Locator, label: string) {
  const status = panel.getByRole('button', { name: /^Stato candidatura:/ });
  await status.click();
  await panel.getByRole('option', { name: label, exact: true }).click();
  await expect(status).toHaveAccessibleName(`Stato candidatura: ${label}`);
}
