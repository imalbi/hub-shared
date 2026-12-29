import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL } from '../../../apps/e2e/tests/hosts.ts';
import { deskRem } from '../../../apps/e2e/tests/desk-scale.ts';

async function checkPanes(page: Page, width: number) {
  const panes = page.locator('[data-page-surface] .overflow-y-auto');
  await expect.poll(() => panes.count()).toBeGreaterThanOrEqual(2);
  for (const pane of await panes.all()) {
    const metrics = await pane.evaluate((element) => {
      const original = element.style.overflowY;
      element.style.overflowY = 'hidden';
      const without = element.clientWidth;
      element.style.overflowY = 'scroll';
      const withTrack = element.clientWidth;
      element.style.overflowY = original;
      const style = getComputedStyle(element);
      return { gutter: style.scrollbarGutter, padding: Number.parseFloat(style.paddingRight), without, withTrack };
    });
    expect.soft(metrics.gutter).toBe('stable');
    expect.soft(metrics.padding).toBeGreaterThanOrEqual(0.5 * deskRem(width));
    expect.soft(metrics.withTrack).toBe(metrics.without);
  }
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`Music large panes keep stable inside gutters at ${viewport.width}`, async ({ page, request }) => {
    await page.setViewportSize(viewport);
    await page.goto('/desk/media');
    await expect(page.getByRole('searchbox', { name: 'Cerca musica' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Playlist', exact: true })).toBeVisible();
    await checkPanes(page, viewport.width);
    for (const name of ['Preferiti', 'Cronologia']) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(page.getByRole('region', { name, exact: true })).toBeVisible();
      await checkPanes(page, viewport.width);
    }
    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('canzone');
    await expect(page.getByRole('button', { name: 'Riproduci Brano 1', exact: true })).toBeVisible();
    await checkPanes(page, viewport.width);
    await page.getByRole('button', { name: 'Artista', exact: true }).first().click();
    await expect(page.getByRole('heading', { name: 'Artista', exact: true })).toBeVisible();
    await checkPanes(page, viewport.width);
    await page.getByRole('button', { name: 'Torna indietro' }).click();
    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('mix');
    await page.getByRole('button', { name: 'Playlist pubbliche' }).click();
    await expect(page.getByRole('button', { name: 'Playlist pubblica', exact: true })).toBeVisible();
    await checkPanes(page, viewport.width);
    await page.getByRole('button', { name: 'Playlist pubblica', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Playlist pubblica', exact: true })).toBeVisible();
    await checkPanes(page, viewport.width);
    const created = await request.post(`${PC_URL}/trpc/music.createPlaylist`, { data: { name: 'Pane fixture' } });
    const id: string = (await created.json()).result.data.id;
    try {
      await page.goto('/desk/media');
      await page
        .getByRole('region', { name: 'Playlist', exact: true })
        .getByRole('button', { name: /^Pane fixture/ })
        .click();
      await expect(page.getByRole('region', { name: 'Pane fixture', exact: true })).toBeVisible();
      await checkPanes(page, viewport.width);
    } finally {
      expect((await request.post(`${PC_URL}/trpc/music.deletePlaylist`, { data: { id, confirmed: true } })).ok()).toBe(
        true,
      );
    }
  });
}
