import { join } from 'node:path';
import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { DECK_STATE, PHONE_URL } from '../../../apps/e2e/tests/hosts.ts';

// An <img> cannot carry the device token, so a paired device fetches covers itself: only the ones near the screen.
test('a paired device shows covers with its token and asks only for the ones near the screen', async ({ browser }) => {
  const context = await browser.newContext({ storageState: DECK_STATE, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const asked: { url: string; signed: boolean }[] = [];
  try {
    await answerQueries(page, {
      'music.history': Array.from({ length: 200 }, (_, i) => {
        const id = `song${String(i).padStart(7, '0')}`;
        return { id, title: `Brano ${i}`, artist: 'Artista', cover: null, playedAt: i };
      }),
    });
    await page.route('**/m/music/cover/*', async (route) => {
      const headers = await route.request().allHeaders();
      asked.push({ url: route.request().url(), signed: headers.authorization?.startsWith('Bearer ') ?? false });
      await route.fulfill({ path: join(import.meta.dirname, 'music-art.png') });
    });
    await page.goto(`${PHONE_URL}/desk/media`);
    await page.getByRole('button', { name: 'Cronologia' }).click();
    const rows = page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem');
    await expect(rows).toHaveCount(200);
    await expect(rows.first().locator('img')).toHaveAttribute('src', /^blob:/);
    expect(asked.every((request) => request.signed)).toBe(true);
    expect(asked.length).toBeLessThan(60);
    await rows.last().scrollIntoViewIfNeeded();
    await expect(rows.last().locator('img')).toHaveAttribute('src', /^blob:/);
    expect(asked.length).toBeLessThan(120);
  } finally {
    await context.close();
  }
});
