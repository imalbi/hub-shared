import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { animationsIn } from '../../../apps/e2e/tests/dock.ts';

const PHONE = { width: 375, height: 812 };
const SHOTS_DIR = process.env.HUB_E2E_SHOTS;

async function setThemeForShot(page: Page, theme: 'ink' | 'paper') {
  await page.evaluate((next) => {
    document.documentElement.style.transition = 'none';
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.setAttribute('data-theme-mode', next === 'paper' ? 'light' : 'dark');
  }, theme);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function drag(page: Page, startX: number, startY: number, waypoints: Array<{ x: number; y: number }>, steps = 8) {
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (const point of waypoints) {
    await page.mouse.move(point.x, point.y, { steps });
  }
  await page.mouse.up();
}

async function rowCenter(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('row has no bounding box');
  return { box, x: box.x + box.width - 40, y: box.y + box.height / 2 };
}

const mailGroup = (page: Page, subject: string) =>
  page.getByRole('region', { name: 'Posta in arrivo' }).getByRole('group', { name: subject });

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(PHONE);
});

test.describe('phone mail swipe motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('full swipe marks unread mail as read once, keeps the row, and Annulla restores it', async ({ page }) => {
    let calls = 0;
    await page.route('**/trpc/mail.setSeen*', async (route) => {
      calls += 1;
      await route.continue();
    });
    await page.goto('/desk/messaggi');

    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    await expect(row.getByText('Non letto')).toHaveCount(1);

    const { box, x, y } = await rowCenter(row);
    await drag(page, x, y, [{ x: x - box.width * 0.72, y }]);

    await expect(row).toBeVisible();
    await expect(row.getByText('Non letto')).toHaveCount(0);
    expect(calls).toBe(1);
    await expect(row.locator('..').locator('..').getByRole('status')).toContainText('Segnata come letta');
    const toast = page.locator('[data-toast-region] [data-toast]');
    await expect(toast).toContainText('Segnata come letta');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(row.getByText('Non letto')).toHaveCount(1);
  });

  test('full swipe on a read mail marks it unread with Da leggere and Annulla restores it', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const first = await rowCenter(row);
    // First mark it read so the row transitions to the read state ("Da leggere").
    await drag(page, first.x, first.y, [{ x: first.x - first.box.width * 0.72, y: first.y }]);
    await expect(row.getByText('Non letto')).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Segna come non letta: Offerta di colloquio' })).toHaveCount(1);

    const second = await rowCenter(row);
    await drag(page, second.x, second.y, [{ x: second.x - second.box.width * 0.72, y: second.y }]);
    await expect(row.getByText('Non letto')).toHaveCount(1);
    const toast = page.locator('[data-toast-region] [data-toast]');
    await expect(toast).toContainText('Segnata come non letta');
    await expect(row.locator('..').locator('..').getByRole('status')).toContainText('Segnata come non letta');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(row.getByText('Non letto')).toHaveCount(0);
  });

  test('short swipe reveals the 76 px box without running; tapping face closes it without opening mail', async ({
    page,
  }) => {
    let calls = 0;
    await page.route('**/trpc/mail.setSeen*', async (route) => {
      calls += 1;
      await route.continue();
    });
    await page.goto('/desk/messaggi');

    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const { box, x, y } = await rowCenter(row);
    await drag(page, x, y, [{ x: x - 90, y }]);

    await expect(row).toHaveAttribute('data-open', 'true');
    expect(calls).toBe(0);

    if (SHOTS_DIR) {
      await setThemeForShot(page, 'ink');
      await page.screenshot({ path: `${SHOTS_DIR}/mail-open-ink-375.png` });
      await setThemeForShot(page, 'paper');
      await page.screenshot({ path: `${SHOTS_DIR}/mail-open-paper-375.png` });
      await setThemeForShot(page, 'ink');
    }

    // Tapping the front face closes it without opening the reader.
    await page.mouse.click(box.x + 80, box.y + box.height / 2);
    await expect(row).not.toHaveAttribute('data-open');
    await expect(page.getByRole('button', { name: 'Posta', exact: true })).toHaveCount(0);
  });

  test('dragging past 62% then going back 24 px cancels the action', async ({ page }) => {
    let calls = 0;
    await page.route('**/trpc/mail.setSeen*', async (route) => {
      calls += 1;
      await route.continue();
    });
    await page.goto('/desk/messaggi');

    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const { box, x, y } = await rowCenter(row);
    const armX = x - box.width * 0.65;
    if (SHOTS_DIR) {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(armX, y, { steps: 8 });
      await page.evaluate(
        () => new Promise((resolve) => setTimeout(() => requestAnimationFrame(() => resolve(undefined)), 180)),
      );
      await page.screenshot({ path: `${SHOTS_DIR}/mail-armed-ink-375.png` });
      await page.mouse.move(armX + 40, y, { steps: 8 });
      await page.mouse.up();
    } else {
      await drag(page, x, y, [
        { x: armX, y },
        { x: armX + 40, y },
      ]);
    }

    expect(calls).toBe(0);
    await expect(row.getByText('Non letto')).toHaveCount(1);
  });

  test('tap still opens the mail reader', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    await row.locator('button[aria-pressed]').click();
    await expect(page.getByRole('button', { name: 'Posta', exact: true })).toBeVisible();
  });

  test('Solo non lette filter removes the row when marked read and Annulla brings it back', async ({ page }) => {
    await page.goto('/desk/messaggi');
    await expect(page.getByRole('region', { name: 'Posta in arrivo' }).getByText('Offerta di colloquio')).toBeVisible();

    await page.getByRole('button', { name: /Filtri/ }).click();
    if (SHOTS_DIR) await page.screenshot({ path: `${SHOTS_DIR}/mail-filters-ink-375.png` });
    await page.getByRole('switch', { name: 'Solo non lette' }).click();
    await page.getByRole('button', { name: 'Applica' }).click();
    await expect(page.getByRole('button', { name: 'Rimuovi Solo non lette' })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Filtri' })).toHaveCount(0);

    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const { box, x, y } = await rowCenter(row);
    await drag(page, x, y, [{ x: x - box.width * 0.72, y }]);

    await expect(row).toHaveCount(0);
    const toast = page.locator('[data-toast-region] [data-toast]');
    await expect(toast).toContainText('Segnata come letta');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(mailGroup(page, 'Offerta di colloquio')).toBeVisible();
  });

  test('left edge 24 px guard ignores gestures starting near the screen edge', async ({ page }) => {
    let calls = 0;
    await page.route('**/trpc/mail.setSeen*', async (route) => {
      calls += 1;
      await route.continue();
    });
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const box = await row.boundingBox();
    if (!box) throw new Error('missing box');
    await drag(page, 12, box.y + box.height / 2, [{ x: 240, y: box.y + box.height / 2 }]);
    await expect(row).not.toHaveAttribute('data-moving');
    expect(calls).toBe(0);
  });

  test('vertical drag does not swipe or open the mail', async ({ page }) => {
    let calls = 0;
    await page.route('**/trpc/mail.setSeen*', async (route) => {
      calls += 1;
      await route.continue();
    });
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const { x, y } = await rowCenter(row);
    await drag(page, x, y, [{ x: x - 5, y: y - 180 }], 10);
    expect(calls).toBe(0);
    await expect(row).not.toHaveAttribute('data-open');
    await expect(page.getByRole('button', { name: 'Posta', exact: true })).toHaveCount(0);
  });

  test('keyboard Tab reaches the read toggle button and Enter marks read with Annulla', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const btn = row.getByRole('button', { name: 'Segna come letta: Offerta di colloquio' });
    await btn.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(btn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(row.getByText('Non letto')).toHaveCount(0);
    await expect(page.locator('[data-toast-region] [data-toast]')).toContainText('Segnata come letta');
  });

  test('failed setSeen puts the row back, marks it failed, announces it, and shows an error toast', async ({
    page,
  }) => {
    await page.route('**/trpc/mail.setSeen*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        json: [{ error: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }],
      }),
    );
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const { box, x, y } = await rowCenter(row);
    await drag(page, x, y, [{ x: x - box.width * 0.72, y }]);

    await expect(row).toHaveAttribute('data-failed', 'true');
    await expect(row.getByText('Non letto')).toHaveCount(1);
    await expect(page.getByRole('alert')).toContainText('Azione non riuscita');
    await expect(row.locator('..').locator('..').getByRole('status')).toContainText('Azione non riuscita');
  });
});

test('reduced motion marks mail read with zero animations and same final state', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const row = mailGroup(page, 'Offerta di colloquio');
  await expect(row).toBeVisible();
  const { box, x, y } = await rowCenter(row);
  await drag(page, x, y, [{ x: x - box.width * 0.72, y }]);

  expect(await animationsIn(page, '[role="region"]')).toBe(0);
  await expect(row.getByText('Non letto')).toHaveCount(0);
  await expect(page.locator('[data-toast-region] [data-toast]')).toContainText('Segnata come letta');
});

test('desk inbox stays unchanged without swipe groups', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(inbox.locator('button[aria-pressed]').filter({ hasText: 'Offerta di colloquio' })).toBeVisible();
  await expect(inbox.getByRole('group')).toHaveCount(0);
  if (SHOTS_DIR) {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await setThemeForShot(page, 'ink');
    await page.screenshot({ path: `${SHOTS_DIR}/mail-desk-ink-4k.png` });
    await setThemeForShot(page, 'paper');
    await page.screenshot({ path: `${SHOTS_DIR}/mail-desk-paper-4k.png` });
    await page.setViewportSize(PHONE);
    await expect(mailGroup(page, 'Offerta di colloquio')).toBeVisible();
    await setThemeForShot(page, 'ink');
    await page.screenshot({ path: `${SHOTS_DIR}/mail-ink-375.png` });
    await setThemeForShot(page, 'paper');
    await page.screenshot({ path: `${SHOTS_DIR}/mail-paper-375.png` });
  }
});
