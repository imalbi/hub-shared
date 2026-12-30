import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { DECK_STATE, PHONE_URL } from '../../../apps/e2e/tests/hosts.ts';
import { chooseTheme, themeSettled } from '../../../apps/e2e/tests/themes.ts';

const DESK = { width: 3840, height: 2160 };
const PHONE = { width: 375, height: 812 };
const shotDir = process.env.HUB_E2E_SHOTS;

async function shot(page: Page, name: string) {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false });
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parsePrepareIds(raw: string | null): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) return null;
    if (Array.isArray(parsed.ids)) return parsed.ids.filter((item): item is string => typeof item === 'string');
    const first = parsed['0'];
    if (isObject(first) && Array.isArray(first.ids)) {
      return first.ids.filter((item): item is string => typeof item === 'string');
    }
    return null;
  } catch {
    return null;
  }
}

async function seedHistory(page: Page, count = 20) {
  await answerQueries(page, {
    'music.history': Array.from({ length: count }, (_, i) => ({
      id: `hist${String(i).padStart(7, '0')}`,
      title: `Brano storico ${i + 1}`,
      artist: 'Artista',
      cover: null,
      playedAt: 1_700_000_000_000 - i * 60_000,
    })),
  });
}

async function waitSettled(page: Page) {
  await page.waitForTimeout(400);
  await themeSettled(page);
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .filter((anim) => anim.playState === 'running' && anim.effect?.getComputedTiming().iterations !== Infinity)
        .length === 0,
  );
}

async function setRealTheme(page: Page, name: 'Chiaro' | 'Scuro') {
  if (!shotDir) return;
  await page.setViewportSize(DESK);
  await page.goto('/desk/settings/appearance');
  await chooseTheme(page, name);
}

test('prepare waits 1.5 s, sends at most 3 ids, resets on scroll and cancels on leave', async ({ page }) => {
  const calls: string[][] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().includes('/trpc/music.prepare')) return;
    const ids = parsePrepareIds(request.postData());
    if (ids) calls.push(ids);
  });

  await seedHistory(page, 20);
  await page.setViewportSize(DESK);
  // The page's own clock, moved by hand: on a busy machine a real half second of waiting became more than 1.5 s.
  await page.clock.install();
  await page.goto('/desk/media');
  const history = page.getByRole('button', { name: 'Cronologia', exact: true });
  const favourites = page.getByRole('button', { name: 'Preferiti', exact: true });
  const list = page.getByRole('region', { name: 'Cronologia' }).locator('ul');
  await expect(history).toBeVisible();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000);
  const openHistory = async () => {
    await history.click();
    await expect(async () => {
      await page.clock.runFor(5);
      expect(await list.getByRole('listitem').count()).toBe(20);
    }).toPass({ intervals: [50] });
  };

  // Open Cronologia and leave before 1.5 s: nothing should be sent for it.
  await openHistory();
  await page.clock.runFor(500);
  await favourites.click();
  await page.clock.runFor(1200);
  expect(calls.some((batch) => batch[0]?.startsWith('hist'))).toBe(false);

  // Return to Cronologia, scroll mid-wait to reset the 1.5 s timer, then let it settle.
  calls.length = 0;
  await openHistory();
  await page.clock.runFor(400);
  await list.evaluate(async (el) => {
    const scrolled = new Promise<void>((resolve) => el.addEventListener('scroll', () => resolve(), { once: true }));
    el.scrollTop = 200;
    await scrolled;
  });
  await page.clock.runFor(1300);
  expect(calls).toHaveLength(0);

  await page.clock.runFor(300);
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toEqual(['hist0000000', 'hist0000001', 'hist0000002']);

  // Leaving after the batch was sent drops waiting tracks on the server.
  await favourites.click();
  await page.clock.runFor(100);
  await expect.poll(() => calls.at(-1)).toEqual([]);
});

test('desk dock cover flight animates cleanly, cleans up, obeys reduced motion, off-screen and double click', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seedHistory(page, 40);
  await page.setViewportSize(DESK);
  await page.goto('/desk/media');

  const played = page.waitForResponse(
    (response) => response.url().includes('/trpc/music.play') && response.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Cronologia', exact: true }).click();
  const rows = page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem');
  await expect(rows).toHaveCount(40);
  await expect(rows.first().locator('img')).toBeVisible();

  await rows.first().getByRole('button', { name: 'Riproduci Brano storico 1' }).click();
  const flight = page.locator('[data-cover-flight]');
  await expect(flight).toHaveCount(1);
  await expect(flight).toHaveAttribute('aria-hidden', 'true');
  await expect(flight).toHaveCSS('pointer-events', 'none');
  await page.waitForTimeout(100);
  await shot(page, 'desk-flight-dark');
  await played;
  await expect(flight).toHaveCount(0, { timeout: 2000 });
  await expect(page.locator('[data-cover-target]')).toHaveCount(1);
  await shot(page, 'desk-settled-dark');

  // Double click / second click during flight removes the first copy at once.
  const maxSeen = await page.evaluate(() => {
    let peak = 0;
    const observer = new MutationObserver(() => {
      peak = Math.max(peak, document.querySelectorAll('[data-cover-flight]').length);
    });
    observer.observe(document.body, { childList: true });
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      'section[aria-label="Cronologia"] button[aria-label^="Riproduci "]',
    );
    buttons[1]?.click();
    buttons[2]?.click();
    const afterImmediate = document.querySelectorAll('[data-cover-flight]').length;
    observer.disconnect();
    return { peak, afterImmediate };
  });
  expect(maxSeen.peak).toBeLessThanOrEqual(1);
  expect(maxSeen.afterImmediate).toBeLessThanOrEqual(1);
  await expect(flight).toHaveCount(0, { timeout: 2000 });

  // Scrolled off-screen row does not fly.
  const offScreenCount = await page.evaluate(() => {
    const buttons = document.querySelectorAll<HTMLButtonElement>(
      'section[aria-label="Cronologia"] button[aria-label^="Riproduci "]',
    );
    const last = buttons[buttons.length - 1];
    last?.click();
    return document.querySelectorAll('[data-cover-flight]').length;
  });
  expect(offScreenCount).toBe(0);
  await expect(flight).toHaveCount(0);

  // Reduced motion: no travel copy, playback still fires.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reducedPlay = page.waitForResponse(
    (response) => response.url().includes('/trpc/music.play') && response.request().method() === 'POST',
  );
  await page.evaluate(() => {
    document
      .querySelector<HTMLButtonElement>(
        'section[aria-label="Cronologia"] button[aria-label="Riproduci Brano storico 1"]',
      )
      ?.scrollIntoView({ block: 'start' });
  });
  await rows.first().getByRole('button', { name: 'Riproduci Brano storico 1' }).click();
  expect(await flight.count()).toBe(0);
  await reducedPlay;
  await expect(flight).toHaveCount(0);
});

test('phone Ascolta card and mini player fly covers without leaving DOM nodes', async ({ page, pc }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await seedHistory(page, 12);
  await page.setViewportSize(PHONE);

  // Start a track so Ascolta shows PhonePlayerCard + upcoming rows and Cronologia shows PhoneMiniPlayer.
  await pc.post('/trpc/music.play', {
    data: { id: '00000000000' },
    headers: { 'content-type': 'application/json' },
  });
  await page.goto('/desk/media');
  await expect(page.locator('[data-cover-target]')).toHaveCount(1);

  const upcomingRows = page.getByRole('region', { name: 'Prossimi' }).getByRole('listitem');
  await expect(upcomingRows.first()).toBeVisible();
  await upcomingRows
    .first()
    .getByRole('button', { name: /^Riproduci / })
    .click();
  const flight = page.locator('[data-cover-flight]');
  await expect(flight).toHaveCount(1);
  await page.waitForTimeout(160);
  await shot(page, 'phone-ascolta-flight-dark');
  await expect(flight).toHaveCount(0, { timeout: 2000 });
  await shot(page, 'phone-ascolta-settled-dark');

  // Switch to Cronologia: PhoneMiniPlayer holds [data-cover-target].
  await page.getByRole('tab', { name: 'Cronologia' }).click();
  const historyRows = page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem');
  await expect(historyRows.first()).toBeVisible();
  await expect(page.locator('[data-cover-target]')).toHaveCount(1);
  // The tab change animates the mini player in: a cover does not fly to a target still invisible.
  await waitSettled(page);
  await historyRows.first().getByRole('button', { name: 'Riproduci Brano storico 1' }).click();
  await expect(flight).toHaveCount(1);
  await page.waitForTimeout(160);
  await shot(page, 'phone-mini-flight-dark');
  await expect(flight).toHaveCount(0, { timeout: 2000 });
  await shot(page, 'phone-mini-settled-dark');

  if (shotDir) {
    try {
      await setRealTheme(page, 'Chiaro');
      await page.setViewportSize(DESK);
      await page.goto('/desk/media');
      await page.getByRole('button', { name: 'Cronologia', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem').first()).toBeVisible();
      await waitSettled(page);
      await shot(page, 'desk-settled-light');
      await page.setViewportSize(PHONE);
      await page.goto('/desk/media');
      await expect(page.locator('[data-cover-target]')).toHaveCount(1);
      await waitSettled(page);
      await shot(page, 'phone-ascolta-settled-light');
      await page.getByRole('tab', { name: 'Cronologia' }).click();
      await expect(page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem').first()).toBeVisible();
      await waitSettled(page);
      await shot(page, 'phone-mini-settled-light');
    } finally {
      await setRealTheme(page, 'Scuro');
    }
  }
});

test('paired phone reuses loaded blob cover with zero extra cover fetches during flight', async ({ browser }) => {
  const context = await browser.newContext({
    storageState: DECK_STATE,
    viewport: PHONE,
    reducedMotion: 'no-preference',
  });
  const page = await context.newPage();
  let coverRequests = 0;
  try {
    await answerQueries(page, {
      'music.history': Array.from({ length: 10 }, (_, i) => ({
        id: `pair${String(i).padStart(7, '0')}`,
        title: `Brano paired ${i + 1}`,
        artist: 'Artista',
        cover: null,
        playedAt: 1_700_000_000_000 - i * 60_000,
      })),
    });
    await page.route('**/m/music/cover/*', async (route) => {
      coverRequests++;
      await route.fulfill({ path: join(import.meta.dirname, 'music-art.png') });
    });

    await page.goto(`${PHONE_URL}/desk/media`);
    await page.getByRole('tab', { name: 'Cronologia' }).click();
    const rows = page.getByRole('region', { name: 'Cronologia' }).getByRole('listitem');
    await expect(rows.first().locator('img')).toHaveAttribute('src', /^blob:/);

    // Ensure PhoneMiniPlayer is present by playing the first track once, then wait for any flight to settle.
    await rows.first().getByRole('button', { name: 'Riproduci Brano paired 1' }).click();
    await expect(page.locator('[data-cover-target]')).toHaveCount(1);
    await expect(page.locator('[data-cover-flight]')).toHaveCount(0, { timeout: 2000 });

    const beforeClick = coverRequests;
    await rows.nth(1).getByRole('button', { name: 'Riproduci Brano paired 2' }).click();
    const flight = page.locator('[data-cover-flight]');
    await expect(flight).toHaveCount(1);
    await expect(flight.locator('canvas')).toHaveCount(1);
    await expect(flight).toHaveCount(0, { timeout: 2000 });
    expect(coverRequests).toBe(beforeClick);
  } finally {
    await context.close();
  }
});
