import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { fakePostings, listRows } from './fake-postings.ts';

const SHORT_PHRASE = 'reperibilita   nei  fine settimana';
const SHORT_NORMALIZED = 'reperibilita nei fine settimana';
const EXACT_81 = 'uno due tre quattro cinque sei sette otto nove dieci undici dodici tredici quatt.';
const LONG_DESCRIPTION = [
  'Cerchiamo una persona per il gruppo che cura i servizi interni e le schermate usate ogni giorno.',
  `Nota operativa: ${SHORT_PHRASE} con recupero programmato nella settimana successiva.`,
  EXACT_81,
  'Parleremo del gruppo, di come lavoriamo e di cosa si aspetta da questo ruolo. Non serve preparare nulla: se le va, tenga a portata di mano un progetto recente di cui le piace parlare. Se nessuno dei due orari va bene, ci proponga pure un altro momento nella stessa settimana. Altrimenti ci sentiamo lunedi mattina.',
  'Riga finale di prova per verificare la selezione multipla su due paragrafi distinti.',
  ...Array.from(
    { length: 20 },
    (_, i) =>
      `Paragrafo aggiuntivo ${i + 1}: attivita di coordinamento interno, revisione documentale e supporto operativo al gruppo distribuito.`,
  ),
].join('\n\n');

async function seedPosting(page: Page) {
  const base = await listRows(page.request);
  const sample = base[0];
  if (!sample) throw new Error('Expected at least one fixture posting');
  const row = {
    ...sample,
    key: 'fixture:selbar-1',
    title: 'Analista servizi digitali',
    company: 'Laboratorio Nord',
    description: LONG_DESCRIPTION,
    descriptionHtml: null,
    archivedAt: null,
    deletedAt: null,
    blacklistRule: null,
    application: null,
  };
  await fakePostings(page, async () => [row]);
}

async function clickPosting(page: Page): Promise<Locator> {
  await page.getByText('Analista servizi digitali').first().click();
  const detail = page.locator('dialog[open]').first();
  await expect(detail.locator('[data-posting-description]')).toBeVisible();
  return detail;
}

async function openPosting(page: Page): Promise<Locator> {
  await page.goto('/desk/ricerca');
  return clickPosting(page);
}

async function selectSubstring(page: Page, target: string) {
  const ok = await page.evaluate((needle) => {
    const root = document.querySelector('dialog[open] [data-posting-description]');
    if (!root) return false;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node) {
      const value = node.textContent ?? '';
      const idx = value.indexOf(needle);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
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
  }, target);
  expect(ok, `Could not select "${target}"`).toBe(true);
}

async function selectSpanningOutside(page: Page) {
  await page.evaluate(() => {
    const heading = document.querySelector('dialog[open] h3');
    const body = document.querySelector('dialog[open] [data-posting-description]');
    if (!heading?.firstChild || !body?.firstChild) throw new Error('Missing nodes');
    const range = document.createRange();
    range.setStart(heading.firstChild, 0);
    range.setEnd(body, body.childNodes.length);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
}

test.describe('Selection bar in a Lavoro posting', () => {
  test('shows three actions for a short single-line selection, hides on empty or outside selection, Escape keeps posting open', async ({
    page,
  }) => {
    await seedPosting(page);
    const detail = await openPosting(page);
    const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });

    await expect(bar).toHaveCount(0);

    // Selection starting outside the description text shows no bar.
    await selectSpanningOutside(page);
    await expect(bar).toHaveCount(0);

    // Short single-line selection shows all three actions with key caps.
    await selectSubstring(page, SHORT_PHRASE);
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Chiedi a Hub' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Salva nota' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Escludi' })).toBeVisible();

    // Escape closes only the bar and leaves the posting dialog open.
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect(detail).toBeVisible();
    // Wait past Dialog's 220ms exit timer to prove Escape did not trigger close.
    await page.waitForTimeout(350);
    await expect(detail).toBeVisible();

    // Clicking outside the text closes only the bar and leaves the posting open.
    await selectSubstring(page, SHORT_PHRASE);
    await expect(bar).toBeVisible();
    await detail.locator('h3').first().click();
    await expect(bar).toHaveCount(0);
    await expect(detail).toBeVisible();

    // Posting's own shortcut (C) still works while the selection bar is open.
    await selectSubstring(page, SHORT_PHRASE);
    await expect(bar).toBeVisible();
    const flagRequest = page.waitForRequest(
      (req) => req.url().includes('lavoro.setFlag') && (req.postData()?.includes('"flag":"applied"') ?? false),
    );
    await page.keyboard.press('c');
    await flagRequest;
    await expect(detail.getByText('Candidatura registrata')).toBeVisible();
  });

  test('hides Escludi for 81 characters and multiline selections', async ({ page }) => {
    expect(EXACT_81.length).toBe(81);
    await seedPosting(page);
    const detail = await openPosting(page);
    const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });

    await selectSubstring(page, EXACT_81);
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Chiedi a Hub' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Salva nota' })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Escludi' })).toHaveCount(0);

    const twoLines =
      'Cerchiamo una persona per il gruppo che cura i servizi interni e le schermate usate ogni giorno.\n\nNota operativa:';
    await selectSubstring(page, twoLines);
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Escludi' })).toHaveCount(0);

    // Clicking a button must read the selection before mousedown clears it.
    await selectSubstring(page, EXACT_81);
    await expect(bar).toBeVisible();
    await bar.getByRole('button', { name: 'Salva nota' }).click();
    const noteDialog = page.getByRole('dialog', { name: 'Nuovo post-it' });
    await expect(noteDialog).toBeVisible();
    await expect(noteDialog.getByRole('textbox', { name: 'Testo del post-it' })).toHaveValue(EXACT_81);
    await page.keyboard.press('Escape');
    await expect(noteDialog).toHaveCount(0);
    await expect(detail).toBeVisible();
  });

  test('places the bar below the last selected line when near the top edge', async ({ page }) => {
    await seedPosting(page);
    const detail = await openPosting(page);
    const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });

    // Scroll the description pane so the first line sits right below its top edge with no room above for the bar.
    await page.evaluate(() => {
      const desc = document.querySelector<HTMLElement>('dialog[open] [data-posting-description]');
      if (!desc) throw new Error('Missing description');
      let scroller: HTMLElement | null = desc.parentElement;
      while (scroller && scroller !== document.documentElement) {
        const style = getComputedStyle(scroller);
        if (/(auto|scroll)/.test(style.overflowY)) break;
        scroller = scroller.parentElement;
      }
      if (!scroller) throw new Error('Missing scroll container');
      const offset = desc.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += offset - 12;
    });

    await selectSubstring(page, 'Cerchiamo una persona');
    await expect(bar).toBeVisible();
    await expect(bar).toHaveAttribute('data-side', 'bottom');
  });

  test('Chiedi a Hub closes the posting, quotes into composer keeping existing draft, and sends nothing', async ({
    page,
    pc,
  }) => {
    await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: true } });
    try {
      await seedPosting(page);
      await page.goto('/desk/ricerca');

      // Type an existing draft in the assistant panel first.
      await page.getByRole('button', { name: /^Assistente/ }).click();
      const panel = page.locator('[data-assistant-panel]');
      await expect(panel).toBeVisible();
      const composer = panel.getByRole('textbox', { name: 'Chiedi a Hub' });
      await expect(composer).toBeEnabled();
      await composer.fill('Spiegami meglio:');
      await page.getByRole('button', { name: 'Chiudi', exact: true }).click();
      await expect(panel).toHaveCount(0);

      const detail = await clickPosting(page);
      await selectSubstring(page, 'recupero programmato');
      const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });
      await expect(bar).toBeVisible();

      const askRequests: string[] = [];
      page.on('request', (req) => {
        if (req.url().includes('assistant.ask')) askRequests.push(req.url());
      });

      await page.keyboard.press('h');

      await expect(detail).toHaveCount(0);
      await expect(panel).toBeVisible();
      await expect(composer).toHaveValue('Spiegami meglio:\n«recupero programmato»\n');
      // Nothing was sent (empty state stays visible and no assistant request fired).
      await expect(panel.getByRole('heading', { name: 'Chiedi qualcosa a Hub' })).toBeVisible();
      expect(askRequests).toEqual([]);
    } finally {
      await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: false } });
    }
  });

  test('Salva nota preserves manual draft, cuts to 280 chars with ellipsis, saves to Oggi, and restores focus', async ({
    page,
  }) => {
    await seedPosting(page);
    await page.goto('/desk/ricerca');
    await expect(page.getByText('Analista servizi digitali').first()).toBeVisible();

    // Leave an unsaved manual draft via global N.
    await page.keyboard.press('n');
    const noteDialog = page.getByRole('dialog', { name: 'Nuovo post-it' });
    await expect(noteDialog).toBeVisible();
    await noteDialog.getByRole('textbox', { name: 'Testo del post-it' }).fill('Bozza manuale da tenere');
    await page.keyboard.press('Escape');
    await expect(noteDialog).toHaveCount(0);

    const detail = await clickPosting(page);
    const over280 = LONG_DESCRIPTION.split('\n\n')[3] ?? '';
    expect(over280.length).toBeGreaterThan(280);
    await selectSubstring(page, over280);
    const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });
    await expect(bar).toBeVisible();

    await page.keyboard.press('n');
    await expect(noteDialog).toBeVisible();
    // Only one note dialog opens (global N did not fire).
    await expect(page.getByRole('dialog', { name: 'Nuovo post-it' })).toHaveCount(1);
    const noteInput = noteDialog.getByRole('textbox', { name: 'Testo del post-it' });
    await expect(noteInput).toHaveValue(`${over280.slice(0, 277)}...`);

    await noteDialog.getByRole('button', { name: 'Oggi', exact: true }).click();
    await noteInput.press('Enter');
    await expect(noteDialog).toHaveCount(0);
    // Focus returned inside the posting dialog.
    await expect.poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('dialog[open]')))).toBe(true);

    // Close posting and confirm manual draft is still intact.
    await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(detail).toHaveCount(0);
    await page.keyboard.press('n');
    await expect(noteDialog.getByRole('textbox', { name: 'Testo del post-it' })).toHaveValue('Bozza manuale da tenere');
    await page.keyboard.press('Escape');

    // Note appears in Oggi on Panoramica: by title, because the agenda row shows the same text.
    await page.goto('/desk');
    await expect(page.getByTitle(`${over280.slice(0, 277)}...`)).toBeVisible();
  });

  test('Escludi creates a normalized description contains rule and Annulla removes it', async ({ page }) => {
    await seedPosting(page);
    const detail = await openPosting(page);
    const bar = detail.getByRole('toolbar', { name: 'Testo selezionato' });

    await selectSubstring(page, SHORT_PHRASE);
    await expect(bar).toBeVisible();
    await page.keyboard.press('e');

    await expect(detail.getByText(`Regola creata: ${SHORT_NORMALIZED}`)).toBeVisible();

    const afterCreate = await (await page.request.get('/trpc/lavoro.counts')).json();
    const createdRule = afterCreate?.result?.data?.rules?.find(
      (rule: { field: string; matchType: string; value: string }) =>
        rule.field === 'description' && rule.matchType === 'contains' && rule.value === SHORT_NORMALIZED,
    );
    expect(createdRule).toBeTruthy();

    await detail.getByRole('button', { name: 'Annulla' }).click();
    await expect
      .poll(async () => {
        const res = await (await page.request.get('/trpc/lavoro.counts')).json();
        return res?.result?.data?.rules?.some((rule: { id: number }) => rule.id === createdRule.id) ?? false;
      })
      .toBe(false);
  });
});
