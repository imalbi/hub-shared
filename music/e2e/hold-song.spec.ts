import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';

const SHOTS_DIR = process.env.HUB_E2E_SHOTS;

test.use({ viewport: { width: 375, height: 812 } });

async function setThemeForShot(page: Page, theme: 'ink' | 'paper') {
  await page.evaluate((next) => {
    document.documentElement.style.transition = 'none';
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.setAttribute('data-theme-mode', next === 'paper' ? 'light' : 'dark');
  }, theme);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function openHistory(page: Page, count = 3) {
  const titles =
    count === 3
      ? ['Vetro soffiato', 'Fuochi piccoli', 'Bassa marea']
      : Array.from({ length: count }, (_, i) => `Brano lungo ${i}`);
  await answerQueries(page, {
    'music.history': titles.map((title, i) => ({
      id: `hold${String(i).padStart(7, '0')}`,
      title,
      artist: 'Corale Ovest',
      cover: null,
      playedAt: 1_700_000_000_000 - i * 60_000,
    })),
  });
  await page.goto('/desk/media');
  await page.getByRole('tab', { name: 'Cronologia' }).click();
  const row = page.getByRole('group', { name: titles[1] ?? titles[0], exact: true });
  await expect(row).toBeVisible();
  return row;
}

async function rowPoint(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('row has no bounding box');
  return { box, x: box.x + box.width * 0.45, y: box.y + box.height / 2 };
}

async function holdRow(page: Page, row: Locator, ms = 560) {
  const { x, y } = await rowPoint(row);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  return { x, y };
}

test.describe('phone song hold motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('hold opens playlists sheet without calling music.play, move cancels for swipe', async ({ page }) => {
    const played: string[] = [];
    page.on('request', (request) => {
      if (/\/trpc\/(?:[^?]*,)?music\.play(?:[?,]|$)/.test(request.url())) played.push(request.url());
    });
    const row = await openHistory(page);
    const holdWrapper = row.locator('xpath=ancestor::*[@data-hold-row][1]');
    const { box, x, y } = await rowPoint(row);

    // Move cancels hold; swipe favorite still works.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(160);
    await expect(holdWrapper).toHaveAttribute('data-down', 'true');
    await page.mouse.move(x - 10, y, { steps: 3 });
    await expect(holdWrapper).not.toHaveAttribute('data-down');
    await page.waitForTimeout(450);
    await page.mouse.up();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.mouse.move(box.x + box.width - 60, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 60 - box.width * 0.75, y, { steps: 8 });
    await page.mouse.up();
    await expect(row.getByRole('button', { name: 'Preferito Fuochi piccoli' })).toHaveAttribute('aria-pressed', 'true');
    await expect(row).not.toHaveAttribute('data-moving');

    // Hold opens playlist sheet directly and lifting plays nothing.
    await holdRow(page, row);
    const dialog = page.getByRole('dialog', { name: 'Aggiungi a playlist' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Fuochi piccoli');
    await expect(dialog).toContainText('Corale Ovest. Aggiungi a playlist');
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    expect(played).toEqual([]);

    if (SHOTS_DIR) {
      await setThemeForShot(page, 'ink');
      await page.screenshot({ path: `${SHOTS_DIR}/hold-song-sheet-ink-375.png`, animations: 'disabled' });
      await setThemeForShot(page, 'paper');
      await page.screenshot({ path: `${SHOTS_DIR}/hold-song-sheet-paper-375.png`, animations: 'disabled' });
      await setThemeForShot(page, 'ink');
    }
  });

  test('picks an existing playlist and creates a new playlist from the sheet', async ({ page }) => {
    await answerQueries(page, {
      'music.playlists': [{ id: 1, name: 'Cucina', count: 2, covers: [] }],
    });
    const added: unknown[] = [];
    await page.route('**/trpc/music.addToPlaylist*', async (route) => {
      added.push(route.request().postDataJSON());
      await route.continue();
    });
    const row = await openHistory(page);

    await holdRow(page, row);
    await page.mouse.up();
    const dialog = page.getByRole('dialog', { name: 'Aggiungi a playlist' });
    await expect(dialog.getByRole('button', { name: 'Cucina' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Cucina' }).click();
    await expect(dialog).toHaveCount(0);
    expect(added.length).toBe(1);

    await holdRow(page, row);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('textbox', { name: 'Nome playlist' }).fill('Treno del mattino');
    await dialog.getByRole('button', { name: 'Crea', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(added.length).toBe(2);
  });

  test('failed addToPlaylist shows an error toast', async ({ page }) => {
    await answerQueries(page, {
      'music.playlists': [{ id: 1, name: 'Cucina', count: 2, covers: [] }],
    });
    await page.route('**/trpc/music.addToPlaylist*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        json: [{ error: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }],
      }),
    );
    const row = await openHistory(page);

    await holdRow(page, row);
    await page.mouse.up();
    await page.getByRole('dialog', { name: 'Aggiungi a playlist' }).getByRole('button', { name: 'Cucina' }).click();
    await expect(page.getByRole('alert')).toContainText('Non è andata. Riprova.');
  });

  test('keyboard Tab reaches Azioni, opens sheet, and Escape restores focus', async ({ page }) => {
    const row = await openHistory(page);
    const holdWrapper = row.locator('xpath=ancestor::*[@data-hold-row][1]');
    const trigger = holdWrapper.getByRole('button', { name: 'Azioni: Fuochi piccoli' });
    await trigger.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Aggiungi a playlist' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('last song of a long list opens its hold sheet', async ({ page }) => {
    await openHistory(page, 18);
    const last = page.getByRole('group', { name: 'Brano lungo 17' });
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeVisible();
    await holdRow(page, last);
    await page.mouse.up();
    await expect(page.getByRole('dialog', { name: 'Aggiungi a playlist' })).toContainText('Brano lungo 17');
  });
});

test('reduced motion opens song playlist sheet without scale', async ({ page }) => {
  const row = await openHistory(page);
  const { x, y } = await rowPoint(row);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(160);
  expect(await row.locator('[data-swipe-face]').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.waitForTimeout(420);
  await page.mouse.up();
  await expect(page.getByRole('dialog', { name: 'Aggiungi a playlist' })).toBeVisible();
});
