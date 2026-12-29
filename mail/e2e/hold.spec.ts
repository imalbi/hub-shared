import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';

const PHONE = { width: 375, height: 812 };
const SHOTS_DIR = process.env.HUB_E2E_SHOTS;

const mailGroup = (page: Page, subject: string) =>
  page.getByRole('region', { name: 'Posta in arrivo' }).getByRole('group', { name: subject });

async function setThemeForShot(page: Page, theme: 'ink' | 'paper') {
  await page.evaluate((next) => {
    document.documentElement.style.transition = 'none';
    document.documentElement.setAttribute('data-theme', next);
    document.documentElement.setAttribute('data-theme-mode', next === 'paper' ? 'light' : 'dark');
  }, theme);
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

async function rowPoint(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('row has no bounding box');
  return { box, x: box.x + box.width * 0.6, y: box.y + box.height / 2 };
}

async function holdRow(page: Page, row: Locator, ms = 560) {
  const { x, y } = await rowPoint(row);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(ms);
  return { x, y };
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize(PHONE);
});

test.describe('phone mail hold motion', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('hold opens actions sheet without opening reader and move cancels for swipe', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();
    const holdWrapper = row.locator('xpath=ancestor::*[@data-hold-row][1]');
    const { box, x, y } = await rowPoint(row);

    // Move past 7 px cancels hold; swipe still works afterwards.
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.waitForTimeout(160);
    await expect(holdWrapper).toHaveAttribute('data-down', 'true');
    await page.mouse.move(x - 10, y, { steps: 3 });
    await expect(holdWrapper).not.toHaveAttribute('data-down');
    await page.waitForTimeout(450);
    await page.mouse.up();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 90, y, { steps: 6 });
    await page.mouse.up();
    await expect(row).toHaveAttribute('data-open', 'true');
    await page.mouse.click(box.x + 60, box.y + box.height / 2);
    await expect(row).not.toHaveAttribute('data-open');
    await expect(row).not.toHaveAttribute('data-moving');

    // Full hold opens sheet once and lift does not open the mail reader.
    await holdRow(page, row);
    const dialog = page.getByRole('dialog', { name: 'Azioni' });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Offerta di colloquio');

    if (SHOTS_DIR) {
      await setThemeForShot(page, 'ink');
      await page.screenshot({ path: `${SHOTS_DIR}/hold-mail-sheet-ink-375.png`, animations: 'disabled' });
      await setThemeForShot(page, 'paper');
      await page.screenshot({ path: `${SHOTS_DIR}/hold-mail-sheet-paper-375.png`, animations: 'disabled' });
      await setThemeForShot(page, 'ink');
    }

    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('button', { name: 'Posta', exact: true })).toHaveCount(0);
  });

  test('Contrassegna toggles to Togli contrassegno and back', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();

    await holdRow(page, row);
    await page.mouse.up();
    const dialog = page.getByRole('dialog', { name: 'Azioni' });
    await dialog.getByRole('button', { name: 'Contrassegna' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row.getByText('Contrassegnato')).toHaveCount(1);

    await holdRow(page, row);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Togli contrassegno' }).click();
    await expect(row.getByText('Contrassegnato')).toHaveCount(0);
  });

  test('Rispondi opens the reply form directly without stopping at the reader', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();

    await holdRow(page, row);
    await page.mouse.up();
    const dialog = page.getByRole('dialog', { name: 'Azioni' });
    await dialog.getByRole('button', { name: 'Rispondi' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Rispondi' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Posta', exact: true })).toBeVisible();
  });

  test('Archivia removes the row with Annulla restoring it', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();

    await holdRow(page, row);
    await page.mouse.up();
    const dialog = page.getByRole('dialog', { name: 'Azioni' });
    await dialog.getByRole('button', { name: 'Archivia' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(row).toHaveCount(0);

    const toast = page.locator('[data-toast-region] [data-toast]');
    await expect(toast).toContainText('Mail archiviata');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(mailGroup(page, 'Offerta di colloquio')).toBeVisible();
  });

  test('failed Archivia shows an error alert and keeps the row', async ({ page }) => {
    await page.route('**/trpc/mail.archive*', (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        json: [{ error: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }],
      }),
    );
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    await expect(row).toBeVisible();

    await holdRow(page, row);
    await page.mouse.up();
    await page.getByRole('dialog', { name: 'Azioni' }).getByRole('button', { name: 'Archivia' }).click();
    await expect(page.getByRole('alert')).toContainText('Non riesco ad archiviare la mail');
    await expect(row).toBeVisible();
  });

  test('keyboard Tab reaches Azioni, opens sheet, and Escape restores focus', async ({ page }) => {
    await page.goto('/desk/messaggi');
    const row = mailGroup(page, 'Offerta di colloquio');
    const holdWrapper = row.locator('xpath=ancestor::*[@data-hold-row][1]');
    const trigger = holdWrapper.getByRole('button', { name: 'Azioni: Offerta di colloquio' });
    await trigger.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Azioni' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('last row of a scrollable inbox opens its hold sheet', async ({ page }) => {
    const many = Array.from({ length: 18 }, (_, i) => ({
      account: 'work',
      id: String(700 + i),
      mailbox: 'INBOX',
      messageId: `<m${i}@example.test>`,
      subject: `Messaggio elenco ${i}`,
      from: { name: 'Segreteria Esempio', email: 'segreteria@example.test' },
      date: '2026-11-14T10:00:00.000Z',
      seen: true,
      flagged: false,
    }));
    await answerQueries(page, {
      'mail.inbox': { rows: many, cursor: null, refreshing: false, failure: null },
    });
    await page.goto('/desk/messaggi');
    const last = mailGroup(page, 'Messaggio elenco 17');
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeVisible();
    await holdRow(page, last);
    await page.mouse.up();
    await expect(page.getByRole('dialog', { name: 'Azioni' })).toContainText('Messaggio elenco 17');
  });
});

test('reduced motion opens mail hold sheet with no scale', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const row = mailGroup(page, 'Offerta di colloquio');
  await expect(row).toBeVisible();
  const { x, y } = await rowPoint(row);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(160);
  expect(await row.locator('[data-swipe-face]').evaluate((el) => getComputedStyle(el).transform)).toBe('none');
  await page.waitForTimeout(420);
  await page.mouse.up();
  await expect(page.getByRole('dialog', { name: 'Azioni' })).toBeVisible();
});

test('desk inbox stays unchanged without hold-row wrappers', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/messaggi');
  await expect(page.getByRole('region', { name: 'Posta in arrivo' })).toBeVisible();
  await expect(page.locator('[data-hold-row]')).toHaveCount(0);
  if (SHOTS_DIR) {
    await setThemeForShot(page, 'ink');
    await page.screenshot({ path: `${SHOTS_DIR}/hold-mail-desk-ink-4k.png`, animations: 'disabled' });
    await setThemeForShot(page, 'paper');
    await page.screenshot({ path: `${SHOTS_DIR}/hold-mail-desk-paper-4k.png`, animations: 'disabled' });
    await setThemeForShot(page, 'ink');
  }
});
