import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { DECK_STATE, PHONE_URL } from '../../../apps/e2e/tests/hosts.ts';
import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`149C artist list remains usable at ${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto('/desk/media');
    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('canzone');
    await page.getByRole('button', { name: 'Artista', exact: true }).first().click();
    const tracks = page.getByRole('region', { name: 'Brani più ascoltati' }).getByRole('list');
    await expect(tracks).toBeVisible();
    expect((await tracks.boundingBox())?.height).toBeGreaterThanOrEqual(180);
    await expect(tracks.getByText('2:03', { exact: true })).toHaveClass(/tabular-nums/);
    const art = page.getByRole('region', { name: 'Artista', exact: true }).locator('img').first();
    await expect(art).toHaveCSS('object-fit', 'contain');
    const titleBox = await page.getByRole('heading', { name: 'Artista', exact: true }).boundingBox();
    const bannerBox = await art.locator('..').locator('..').boundingBox();
    expect((titleBox?.y ?? 0) + (titleBox?.height ?? 0)).toBeLessThanOrEqual(
      bannerBox?.y ? bannerBox.y + bannerBox.height : 0,
    );
    expect(
      (await tracks.getByRole('button', { name: 'Riproduci Brano artista', exact: true }).boundingBox())?.width,
    ).toBeGreaterThanOrEqual(80);
    // The list runs under the floating player (owner, 2026-12-02); scrolled to the end, its last row clears it.
    const last = tracks.getByRole('listitem').last();
    await last.scrollIntoViewIfNeeded();
    await last.evaluate((element) => element.closest('.overflow-y-auto')?.scrollTo({ top: 1e6 }));
    const listBox = await last.boundingBox();
    const playerBox = await page.getByRole('region', { name: 'Player musicale' }).boundingBox();
    expect(listBox).not.toBeNull();
    expect(playerBox).not.toBeNull();
    expect((listBox?.y ?? 0) + (listBox?.height ?? 0)).toBeLessThanOrEqual(playerBox?.y ?? 0);
    await testInfo.attach(`artist-${viewport.width}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await testInfo.attach('metrics', { body: JSON.stringify({ listBox, playerBox }), contentType: 'application/json' });
  });
}

test('149C playlist rename stays inline, saves on blur and cancels with Escape', async ({ page, pc }) => {
  const created = await pc.post('/trpc/music.createPlaylist', { data: { name: 'Inline fixture' } });
  const id: number = (await created.json()).result.data.id;
  try {
    await page.goto('/desk/media');
    await page.getByRole('button', { name: /^Inline fixture/ }).click();
    await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Nome playlist' });
    await expect(input).toBeFocused();
    expect((await input.boundingBox())?.width).toBeLessThanOrEqual(500);
    await input.fill('Annullata');
    await input.press('Escape');
    await expect(page.getByRole('heading', { name: 'Inline fixture', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
    await input.fill('Nuovo nome');
    await input.press('Tab');
    await expect(page.getByRole('heading', { name: 'Nuovo nome', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
    await input.fill('Nome finale');
    await input.press('Enter');
    await expect(page.getByRole('heading', { name: 'Nome finale', exact: true })).toBeVisible();
  } finally {
    await pc.post('/trpc/music.deletePlaylist', { data: { id, confirmed: true } });
  }
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`149C Per te offers four bounded rows at ${viewport.width}`, async ({ page, pc }, testInfo) => {
    await page.setViewportSize(viewport);
    await answerQueries(page, {
      'music.suggestions': {
        again: Array.from({ length: 6 }, (_, i) => ({
          id: String(i).padStart(11, '0'),
          title: `Suggerimento ${i + 1}`,
          artist: 'Artista',
          cover: null,
        })),
        radios: [],
        similar: null,
      },
    });
    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'music-for-you', size: 'large', x: 0, y: 0 }] },
    });
    try {
      await page.goto('/desk');
      const card = page.getByRole('region', { name: 'Per te', exact: true });
      await expect(card).toBeVisible();
      await expect(card.getByRole('listitem')).toHaveCount(4);
      await expect(card.getByText('Suggerimento 5')).toHaveCount(0);
      await expect(card.getByRole('link', { name: 'Apri Media' })).toHaveAttribute('href', '/desk/media');
      expect(
        await card.evaluate(
          (el) =>
            [...el.querySelectorAll('*')].filter((child) =>
              ['auto', 'scroll'].includes(getComputedStyle(child).overflowY),
            ).length,
        ),
      ).toBe(0);
      expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
      if (viewport.width === 1920)
        await expect(card).toHaveScreenshot('desk-music-for-you.png', { animations: 'disabled' });
      await testInfo.attach('for-you', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
    }
  });
}

test('149C Per te empty state stays calm', async ({ page, pc }) => {
  await answerQueries(page, { 'music.suggestions': { again: [], radios: [], similar: null } });
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'music-for-you', size: 'large', x: 0, y: 0 }] },
  });
  try {
    await page.goto('/desk');
    const card = page.getByRole('region', { name: 'Per te', exact: true });
    await expect(card.getByText('Ascolta qualche brano per trovare qui i tuoi suggerimenti.')).toBeVisible();
    await expect(card.getByRole('listitem')).toHaveCount(0);
  } finally {
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  }
});

test('149C Deck remains clean without overview suggestions placement', async ({ browser }, testInfo) => {
  const context = await browser.newContext({ storageState: DECK_STATE, viewport: { width: 375, height: 812 } });
  const page = await context.newPage();
  try {
    await page.goto(`${PHONE_URL}/deck`);
    await expect(page.getByRole('region', { name: 'Scrivania', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(page.locator('[data-widget="music-for-you"]')).toHaveCount(0);
    await testInfo.attach('deck-375', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await context.close();
  }
});

test('149C Per te reports a failed query without a nested scroller', async ({ page, pc }) => {
  await page.route('**/trpc/*music.suggestions*', (route) => route.abort());
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'music-for-you', size: 'full', x: 0, y: 0 }] },
  });
  try {
    await page.goto('/desk');
    const card = page.getByRole('region', { name: 'Per te', exact: true });
    await expect(card.getByText('YouTube non raggiungibile')).toBeVisible();
    await expect(card.getByRole('listitem')).toHaveCount(0);
    await expect(card.getByRole('link', { name: 'Apri Media' })).toBeVisible();
  } finally {
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  }
});

test('149C empty and failed inline rename preserve the playlist', async ({ page, pc }) => {
  const created = await pc.post('/trpc/music.createPlaylist', { data: { name: 'Rename fixture' } });
  const id: number = (await created.json()).result.data.id;
  try {
    await page.goto('/desk/media');
    await page.getByRole('button', { name: /^Rename fixture/ }).click();
    await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
    const input = page.getByRole('textbox', { name: 'Nome playlist' });
    await input.fill('   ');
    await input.press('Enter');
    await expect(page.getByRole('heading', { name: 'Rename fixture', exact: true })).toBeVisible();
    await page.route('**/trpc/*music.renamePlaylist*', (route) => route.abort());
    await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
    await input.fill('Failed rename');
    await input.press('Enter');
    await expect(input).toHaveAttribute('aria-invalid', 'true');
    const stored = await pc.get('/trpc/music.playlist', { params: { input: JSON.stringify({ id }) } });
    expect((await stored.json()).result.data.name).toBe('Rename fixture');
    await input.press('Escape');
    await expect(page.getByRole('heading', { name: 'Rename fixture', exact: true })).toBeVisible();
  } finally {
    await pc.post('/trpc/music.deletePlaylist', { data: { id, confirmed: true } });
  }
});

test('149C Per te loading preserves the bounded card', async ({ page, pc }) => {
  await page.route('**/trpc/*music.suggestions*', () => {});
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'music-for-you', size: 'large', x: 0, y: 0 }] },
  });
  try {
    await page.goto('/desk');
    const card = page.getByRole('region', { name: 'Per te', exact: true });
    await expect(card.getByRole('status')).toBeVisible();
    await expect(card.getByRole('listitem')).toHaveCount(0);
    await expect(card.getByRole('link', { name: 'Apri Media' })).toBeVisible();
    expect(await card.evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  }
});
