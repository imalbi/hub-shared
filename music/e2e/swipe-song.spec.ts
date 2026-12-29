import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';

const shots = process.env.HUB_E2E_SHOTS;

test.use({ viewport: { width: 375, height: 812 }, reducedMotion: 'no-preference' });

async function openHistory(page: Page) {
  await answerQueries(page, {
    'music.history': ['Vetro soffiato', 'Ultimo tram', 'Bassa marea'].map((title, i) => ({
      id: `swipe${String(i).padStart(6, '0')}`,
      title,
      artist: 'Corale Ovest',
      cover: null,
      playedAt: 1_700_000_000_000 - i * 60_000,
    })),
  });
  await page.goto('/desk/media');
  await page.getByRole('tab', { name: 'Cronologia' }).click();
  const row = page.getByRole('group', { name: 'Ultimo tram' });
  await expect(row).toBeVisible();
  const heart = row.getByRole('button', { name: 'Preferito Ultimo tram' });
  await expect(heart).toBeEnabled();
  return { row, heart };
}

async function swipe(page: Page, row: Awaited<ReturnType<typeof openHistory>>['row'], share: number, shot?: string) {
  const box = await row.boundingBox();
  if (!box) throw new Error('row not laid out');
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 60, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 60 - box.width * share, y, { steps: 8 });
  if (shot && shots) await page.screenshot({ path: `${shots}/${shot}.png` });
  await page.mouse.up();
}

test('a full swipe adds the song, Annulla takes it out, and it plays nothing', async ({ page }) => {
  const played: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('music.play')) played.push(request.url());
  });
  const { row, heart } = await openHistory(page);
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  await swipe(page, row, 0.75, 'song-armed');
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  const toast = page.locator('[data-toast-region] [data-toast]');
  await expect(toast).toContainText('Ultimo tram è nei preferiti');
  if (shots) await page.screenshot({ path: `${shots}/song-after.png` });
  await toast.getByRole('button', { name: 'Annulla' }).click();
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  expect(played).toEqual([]);
});

test('a favourite offers Togli, and a short swipe only opens the action', async ({ page }) => {
  const { row, heart } = await openHistory(page);
  await heart.click();
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  // Regression: reaching the button scrolled the row sideways inside its own frame and uncovered the action.
  expect(await row.evaluate((element) => element.scrollLeft)).toBe(0);
  await swipe(page, row, 0.25, 'song-open');
  await expect(row).toHaveAttribute('data-open', 'true');
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  await row.getByText('Togli', { exact: true }).click();
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-toast-region] [data-toast]')).toContainText('non è più nei preferiti');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});
