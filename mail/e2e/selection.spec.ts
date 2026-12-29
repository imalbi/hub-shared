import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';

const OVER_280 =
  'Confermiamo che il colloquio tecnico si terra martedi prossimo alle dieci con il responsabile del gruppo servizi interni. ' +
  'Durante la conversazione rivedremo insieme la gestione delle code, il monitoraggio dei sistemi locali, la documentazione operativa ' +
  'e le decisioni prese negli ultimi mesi sui flussi quotidiani.';

const BODY_TEXT = [
  'Buongiorno, vorremmo proporle un colloquio conoscitivo per il ruolo.',
  OVER_280,
  'Dettagli utili alla pagina https://example.org/info prima della chiamata.',
  ...Array.from(
    { length: 24 },
    (_, i) => `Riga aggiuntiva ${i + 1}: coordinamento interno, revisione documentale e supporto al gruppo.`,
  ),
].join('\n\n');

const messageRow = (page: Page, text: string | RegExp) =>
  page
    .getByRole('region', { name: 'Posta in arrivo' })
    .locator('li')
    .filter({ hasText: text })
    .locator('button[aria-pressed]');

async function mockLongBody(page: Page) {
  await page.route('**/trpc/mail.read*', (route) =>
    route.fulfill({ json: [{ result: { data: { text: BODY_TEXT, truncated: false } } }] }),
  );
}

async function openMail(page: Page, subject = 'Offerta di colloquio'): Promise<Locator> {
  await page.goto('/desk/messaggi');
  await expect(messageRow(page, subject)).toBeVisible();
  await messageRow(page, subject).click();
  const reader = page.getByRole('region', { name: subject });
  await expect(reader.getByText('vorremmo proporle un colloquio', { exact: false })).toBeVisible();
  return reader;
}

async function selectInReaderBody(page: Page, needle: string) {
  const ok = await page.evaluate((target) => {
    const body = document.querySelector('[data-panel] [data-mail-body], [data-panel] p.whitespace-pre-wrap');
    if (!body) return false;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const value = node.textContent ?? '';
      const idx = value.indexOf(target);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + target.length);
        const sel = window.getSelection();
        if (!sel) return false;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        return true;
      }
      node = walker.nextNode();
    }
    return false;
  }, needle);
  expect(ok, `Could not select "${needle}"`).toBe(true);
}

async function selectNodeText(page: Page, selector: string) {
  const ok = await page.evaluate((sel) => {
    const els = document.querySelectorAll(sel);
    for (const el of els) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        if (node.textContent?.trim()) {
          const range = document.createRange();
          range.setStart(node, 0);
          range.setEnd(node, node.textContent.length);
          const selection = window.getSelection();
          if (!selection) return false;
          selection.removeAllRanges();
          selection.addRange(range);
          document.dispatchEvent(new Event('selectionchange'));
          return true;
        }
        node = walker.nextNode();
      }
    }
    return false;
  }, selector);
  expect(ok, `Could not select text inside "${selector}"`).toBe(true);
}

test.describe('Selection bar in Mail reader', () => {
  test('shows only Chiedi a Hub and Salva nota on body selection, ignores header/buttons, closes on Escape and mail switch', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mockLongBody(page);
    const reader = await openMail(page);
    const bar = page.getByRole('toolbar', { name: 'Testo selezionato' });

    await expect(bar).toHaveCount(0);

    // Subject, sender and buttons are outside the SelectionBar wrapper.
    await selectNodeText(page, '[data-panel] h2');
    await expect(bar).toHaveCount(0);
    await selectNodeText(page, '[data-panel] h2 + p');
    await expect(bar).toHaveCount(0);
    await selectNodeText(page, '[data-panel] button');
    await expect(bar).toHaveCount(0);

    // Body selection shows exactly two actions (no Escludi).
    await selectInReaderBody(page, 'colloquio conoscitivo');
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('button')).toHaveCount(2);
    await expect(bar.getByRole('button', { name: 'Chiedi a Hub' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Salva nota' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Escludi' })).toHaveCount(0);

    // Escape closes the bar without closing the mail.
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect(reader).toBeVisible();

    // Selecting text near/with a link does not navigate or trigger the link.
    await selectInReaderBody(page, 'Dettagli utili alla pagina');
    await expect(bar).toBeVisible();
    expect(page.url()).toContain('/desk/messaggi');

    // Switching to another mail closes the bar.
    await messageRow(page, 'Newsletter di prova').click();
    await expect(bar).toHaveCount(0);
  });

  test('drag selection on body opens bar without triggering link click', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mockLongBody(page);
    await openMail(page);
    const bar = page.getByRole('toolbar', { name: 'Testo selezionato' });

    let linkClicked = false;
    await page.evaluate(() => {
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (target instanceof Element && target.closest('a')) {
            event.preventDefault();
            document.documentElement.dataset.mailLinkClicked = 'yes';
          }
        },
        true,
      );
    });

    const bodyLine = page.locator('[data-panel] p.whitespace-pre-wrap').first();
    const box = await bodyLine.boundingBox();
    if (!box) throw new Error('Missing mail body box');
    await page.mouse.move(box.x + 12, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 220, box.y + 12, { steps: 6 });
    await page.mouse.up();

    await expect(bar).toBeVisible();
    linkClicked = await page.evaluate(() => document.documentElement.dataset.mailLinkClicked === 'yes');
    expect(linkClicked).toBe(false);
  });

  test('bar follows scroll inside reader and flips below near the top edge', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 750 });
    await mockLongBody(page);
    const reader = await openMail(page);
    const bar = page.getByRole('toolbar', { name: 'Testo selezionato' });

    await selectInReaderBody(page, 'Riga aggiuntiva 8:');
    await reader.evaluate((el) => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const box = el.getBoundingClientRect();
      el.scrollTop += rect.top - (box.top + box.height / 2);
    });
    await expect(bar).toBeVisible();
    const before = await bar.boundingBox();
    if (!before) throw new Error('Missing bar box');

    await reader.evaluate((el) => {
      el.scrollTop += 120;
    });
    await expect.poll(async () => (await bar.boundingBox())?.y ?? before.y).toBeLessThan(before.y);

    // Move the selected line near the top edge of the scroller so the bar flips below.
    await reader.evaluate((el) => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      const top = el.getBoundingClientRect().top;
      el.scrollTop += rect.top - top - 12;
    });
    await expect(bar).toHaveAttribute('data-side', 'bottom');
  });

  test('Chiedi a Hub quotes into composer keeping existing draft and sends no request with mail text', async ({
    page,
    pc,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: true } });
    try {
      await mockLongBody(page);
      const reader = await openMail(page);

      await page.getByRole('button', { name: /^Assistente/ }).click();
      const panel = page.locator('[data-assistant-panel]');
      await expect(panel).toBeVisible();
      const composer = panel.getByRole('textbox', { name: 'Chiedi a Hub' });
      await expect(composer).toBeEnabled();
      await composer.fill('Riassumi questa mail:');
      await page.getByRole('button', { name: 'Chiudi', exact: true }).click();
      await expect(panel).toHaveCount(0);

      const quote = 'colloquio conoscitivo';
      await selectInReaderBody(page, quote);
      const bar = page.getByRole('toolbar', { name: 'Testo selezionato' });
      await expect(bar).toBeVisible();

      const leakingRequests: string[] = [];
      page.on('request', (req) => {
        const url = req.url();
        const body = req.postData() ?? '';
        if (url.includes('assistant.ask') || url.includes(quote) || body.includes(quote)) {
          leakingRequests.push(`${req.method()} ${url}`);
        }
      });

      await page.keyboard.press('h');

      await expect(panel).toBeVisible();
      await expect(reader).toBeVisible();
      await expect(composer).toHaveValue(`Riassumi questa mail:\n«${quote}»\n`);
      await expect(panel.getByRole('heading', { name: 'Chiedi qualcosa a Hub' })).toBeVisible();
      expect(leakingRequests).toEqual([]);
    } finally {
      await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: false } });
    }
  });

  test('Salva nota via N suppresses global N, preserves manual draft, and cuts to 280 chars with ellipsis', async ({
    page,
  }) => {
    expect(OVER_280.length).toBeGreaterThan(280);
    await page.setViewportSize({ width: 1920, height: 1080 });
    await mockLongBody(page);
    await openMail(page);

    // Leave an unsaved manual draft via global N.
    await page.keyboard.press('n');
    const noteDialog = page.getByRole('dialog', { name: 'Nuovo post-it' });
    await expect(noteDialog).toBeVisible();
    await noteDialog.getByRole('textbox', { name: 'Testo del post-it' }).fill('Bozza manuale mail');
    await page.keyboard.press('Escape');
    await expect(noteDialog).toHaveCount(0);

    await selectInReaderBody(page, OVER_280);
    const bar = page.getByRole('toolbar', { name: 'Testo selezionato' });
    await expect(bar).toBeVisible();

    await page.keyboard.press('n');
    await expect(noteDialog).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Nuovo post-it' })).toHaveCount(1);
    const noteInput = noteDialog.getByRole('textbox', { name: 'Testo del post-it' });
    await expect(noteInput).toHaveValue(`${OVER_280.slice(0, 277)}...`);

    await noteDialog.getByRole('button', { name: 'Oggi', exact: true }).click();
    await noteInput.press('Enter');
    await expect(noteDialog).toHaveCount(0);

    // Manual draft is still intact when opening global N with no selection.
    await page.keyboard.press('n');
    await expect(noteDialog.getByRole('textbox', { name: 'Testo del post-it' })).toHaveValue('Bozza manuale mail');
    await page.keyboard.press('Escape');
  });

  test('does not show the bar on a phone viewport', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await mockLongBody(page);
    await openMail(page);
    await selectInReaderBody(page, 'colloquio conoscitivo');
    await expect(page.getByRole('toolbar', { name: 'Testo selezionato' })).toHaveCount(0);
  });

  test('captures visual shots when HUB_E2E_SHOTS is set', async ({ page, pc }) => {
    const shotsDir = process.env.HUB_E2E_SHOTS;
    test.skip(!shotsDir, 'HUB_E2E_SHOTS not set');
    if (!shotsDir) return;
    mkdirSync(shotsDir, { recursive: true });
    await mockLongBody(page);

    try {
      for (const theme of [
        { id: 'ink', name: 'Scuro' },
        { id: 'paper', name: 'Chiaro' },
      ] as const) {
        await pc.post('/trpc/theme.choose', { data: { choice: theme } });
        await page.setViewportSize({ width: 3840, height: 2160 });
        await openMail(page);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
        await selectInReaderBody(page, 'colloquio conoscitivo');
        await expect(page.getByRole('toolbar', { name: 'Testo selezionato' })).toBeVisible();
        await page.waitForTimeout(200);
        await page.screenshot({ path: join(shotsDir, `mail-desk-${theme.id}-4k.png`) });

        await page.setViewportSize({ width: 375, height: 812 });
        await openMail(page);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme.id);
        await selectInReaderBody(page, 'colloquio conoscitivo');
        await expect(page.getByRole('toolbar', { name: 'Testo selezionato' })).toHaveCount(0);
        await page.screenshot({ path: join(shotsDir, `mail-phone-${theme.id}.png`) });
      }
    } finally {
      await pc.post('/trpc/theme.choose', { data: { choice: null } });
    }
  });
});
