import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { fakePostings, listRows } from './fake-postings.ts';
import type { JobRow } from '../server.ts';

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 375, height: 812 };
const shotDir = process.env.HUB_E2E_SHOTS;

async function shot(page: Page, name: string) {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false });
}

async function waitForSheetSettled(sheet: ReturnType<Page['locator']>) {
  await expect
    .poll(async () =>
      sheet.evaluate((el) => {
        const wrapper = el.querySelector<HTMLElement>('[style*="transition"]');
        const style = wrapper ? getComputedStyle(wrapper) : null;
        return style ? `${style.opacity}|${style.transform}` : '1|none';
      }),
    )
    .toMatch(/^1\|/);
  await sheet.page().waitForTimeout(350);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectTapTargets(locator: ReturnType<Page['locator']>) {
  const count = await locator.count();
  for (let i = 0; i < count; i++) {
    const el = locator.nth(i);
    if (!(await el.isVisible())) continue;
    const box = await el.boundingBox();
    if (!box) continue;
    expect(Math.max(box.height, box.width)).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
}

async function collectAll(page: Page, pc: { post: Page['request']['post'] }) {
  expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
  await page.goto('/desk/ricerca');
  await expect(page.getByRole('button', { name: /^Elenco:/ })).toContainText('Da valutare (6)', { timeout: 15_000 });
}

function makeRichRow(base: JobRow, overrides: Partial<JobRow>): JobRow {
  return { ...base, ...overrides };
}

test.describe('Ricerca lavoro phone layout (board A)', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
  });

  test('a long opinion reads full width, never shows above the bar, and the home-screen band adds no space', async ({
    page,
    pc,
  }) => {
    const line =
      'Chiede una buona lettura degli schemi: nel profilo ci sono progetti simili, con prove e note di lavoro.';
    const opinion = {
      verdict: {
        possibility: 'alta',
        codes: [],
        why: line,
        fit: [line, line, line, line],
        contro: [line, line],
        next: line,
        unverified: [line],
      },
      createdAt: Date.now(),
      model: 'fake',
      outdated: false,
    };
    // React's strict mode asks twice in one request, and other reads can share it: replace every opinion, nothing else.
    await page.route(/\/trpc\/[^?]*lavoro\.opinion(,|\?)/, async (route) => {
      const names = new URL(route.request().url()).pathname.replace('/trpc/', '').split(',');
      const response = await route.fetch();
      const body: unknown[] = await response.json();
      const json = body.map((reply, i) => (names[i] === 'lavoro.opinion' ? { result: { data: opinion } } : reply));
      await route.fulfill({ response, json });
    });
    // The insets of an iPhone; Chromium reports none by itself.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 47, bottom: 34 } });
    await collectAll(page, pc);
    await page.locator('button[data-posting-key]').first().click();
    const sheet = page.locator('dialog[open]').last();
    const item = sheet.getByRole('region', { name: 'Parere IA' }).getByRole('listitem').first();
    await expect(item).toBeVisible();
    await waitForSheetSettled(sheet);
    expect((await item.boundingBox())?.width ?? 0).toBeGreaterThan(300);

    const bar = sheet.locator('[data-phone-reader-bar]');
    const before = await bar.boundingBox();
    const inside = await sheet.locator('[data-phone-reader-scroll]').evaluate((el) => {
      const scroller = el.parentElement;
      if (!scroller) throw new Error('The reader must scroll');
      scroller.scrollTop = 220;
      if (scroller.scrollTop !== 220) throw new Error('The reader did not scroll');
      return scroller.querySelector('[data-phone-reader-bar]') !== null;
    });
    // A bar pinned inside the scroller, even above its edge, let a line of text through on the iPhone.
    expect(inside).toBe(false);
    expect(await bar.boundingBox()).toEqual(before);
    await shot(page, 'LavoroTelAParere');

    // iOS ends a home-screen app above the home indicator and still reports its inset.
    const panel = sheet.locator('[data-modal-panel]');
    await expect(panel).toHaveCSS('padding-bottom', '34px');
    await page.evaluate(() => document.documentElement.style.setProperty('--standalone-gap', '47px'));
    await expect(panel).toHaveCSS('padding-bottom', '16px');
    await shot(page, 'LavoroTelAParereHome');
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('an opinion that arrives after moving to the next posting does not block that one', async ({ page, pc }) => {
    await collectAll(page, pc);
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(/lavoro\.requestOpinion/, async (route) => {
      await held;
      await route.continue();
    });
    await page.locator('button[data-posting-key]').first().click();
    const sheet = page.locator('dialog[open]').last();
    const block = sheet.getByRole('region', { name: 'Parere IA' });
    await block.getByRole('button', { name: 'Chiedi parere' }).click();
    await sheet.getByRole('button', { name: 'Successiva' }).click();
    await expect(sheet.getByText(/^2 di 6$/)).toBeVisible();
    await expect(block.getByRole('button', { name: 'Chiedi parere' })).toBeEnabled();
    const answered = page.waitForResponse(/lavoro\.requestOpinion/);
    release();
    await (await answered).finished();
    await expect(block.getByRole('status', { name: 'Caricamento parere' })).toHaveCount(0);
    await expect(block.getByRole('button', { name: 'Chiedi parere' })).toBeEnabled();
  });

  test('tabs, segment select, round icon buttons, grouped list, tap targets and no overflow', async ({ page, pc }) => {
    await collectAll(page, pc);

    // Only two tabs on phone: Annunci and Candidature.
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(2);
    await expect(page.getByRole('tab', { name: 'Annunci' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Candidature' })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Statistiche' })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Regole' })).toHaveCount(0);

    // Segment PillSelect and two round buttons (search, filters).
    const segmentBtn = page.getByRole('button', { name: /^Elenco:/ });
    await expect(segmentBtn).toContainText('Da valutare (6)');
    await expect(page.getByRole('button', { name: 'Cerca annunci' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Filtri e ordine' })).toBeVisible();

    // Grouped by possibility with counts (fake cards have score/total, opinion may group under alta/media/bassa/fuori).
    await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTapTargets(page.locator('button[data-posting-key]'));
    await shot(page, 'LavoroTelA');

    // Also verify 375x812 has zero horizontal overflow.
    await page.setViewportSize(SMALL_PHONE);
    await expectNoHorizontalScroll(page);
  });

  test('scrolling loads the next page, Fuori comes last, and a failed page waits for a tap', async ({ page, pc }) => {
    await collectAll(page, pc);
    await fakePostings(page, async () => {
      const [base] = await listRows(pc);
      if (!base) return [];
      return Array.from({ length: 122 }, (_, i) => {
        const possibility = i < 120 ? ('bassa' as const) : ('fuori' as const);
        return makeRichRow(base, {
          key: `phone-scroll-${i}`,
          title: `Scorrimento ${i}`,
          total: 200 - i,
          archivedAt: null,
          deletedAt: null,
          blacklistRule: null,
          application: null,
          companyApplications: [],
          opinion: { verdict: possibility, possibility, codes: [], unverified: [], outdated: false },
        });
      });
    });
    let failures = 0;
    await page.route('**/trpc/*', async (route) => {
      const url = decodeURIComponent(route.request().url());
      if (failures === 0 && url.includes('lavoro.page') && url.includes('"offset":50')) {
        failures++;
        return route.abort();
      }
      return route.fallback();
    });
    await page.reload();
    const rows = page.locator('button[data-posting-key]');
    const outside = page.getByRole('heading', { name: 'Fuori dai vincoli', exact: true });
    const retry = page.getByRole('button', { name: 'Mostra altri annunci', exact: true });
    await expect(rows).toHaveCount(50);
    await expect(retry).toHaveCount(0);

    await rows.last().scrollIntoViewIfNeeded();
    await retry.scrollIntoViewIfNeeded();
    await expect(outside).toHaveCount(0);
    await expectTapTargets(retry);
    await shot(page, 'LavoroTelScorrimento');
    await retry.click();
    await expect(rows).toHaveCount(100);

    await page.getByText('Carico altri annunci').scrollIntoViewIfNeeded();
    await expect(rows).toHaveCount(122);
    await expect(outside).toBeVisible();
    await expect(page.getByText('Carico altri annunci')).toHaveCount(0);
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  });

  test('posting reader sheet, 500 ms double-tap guard, decision advance, receipt and undo', async ({ page, pc }) => {
    await page.goto('/desk/ricerca');
    // Ensure fresh postings exist.
    const countCheck = await (await pc.get('/trpc/lavoro.counts')).json();
    if ((countCheck?.result?.data?.segments?.review ?? 0) < 6) {
      await collectAll(page, pc);
    } else {
      await expect(page.getByRole('button', { name: /^Elenco:/ })).toContainText('Da valutare (6)');
    }

    const firstRow = page.locator('button[data-posting-key]').first();
    const firstTitle = (await firstRow.locator('strong, b, [data-posting-title]').first().textContent())?.trim() ?? '';
    expect(firstTitle.length).toBeGreaterThan(0);

    let setFlagCalls = 0;
    await page.route('**/trpc/*lavoro.setFlag*', async (route) => {
      setFlagCalls += 1;
      await route.continue();
    });

    await firstRow.click();
    const sheet = page.locator('dialog[open]').last();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText(/^1 di 6$/)).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Precedente' })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Successiva' })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Parere IA' })).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Annuncio' })).toBeVisible();

    // Equal-weight outlined action buttons: Cestina, Archivia, Candidato + Altre azioni.
    const trashBtn = sheet.getByRole('button', { name: 'Cestina', exact: true });
    const archiveBtn = sheet.getByRole('button', { name: 'Archivia', exact: true });
    const applyBtn = sheet.getByRole('button', { name: 'Candidato', exact: true });
    const moreBtn = sheet.getByRole('button', { name: 'Altre azioni', exact: true });
    await expect(trashBtn).toBeVisible();
    await expect(archiveBtn).toBeVisible();
    await expect(applyBtn).toBeVisible();
    await expect(moreBtn).toBeVisible();

    // Wait out the initial 500 ms guard after opening.
    const actionBar = sheet.locator('[data-phone-action-bar]');
    await expect(actionBar).toHaveAttribute('data-guarded', 'true');
    await page.waitForTimeout(560);
    await expect(actionBar).toHaveAttribute('data-guarded', 'false');
    await shot(page, 'LavoroTelAAnnuncio');

    // Double tap Archivia immediately: only ONE posting may change.
    await archiveBtn.click();
    // Second rapid click while the bar is guarded for the newly opened posting (force ignores inert/pointer-events).
    await archiveBtn.click({ force: true });
    await expect.poll(() => setFlagCalls).toBe(1);
    await expect(sheet.getByText(/^1 di 5$/)).toBeVisible();

    // Receipt row sits above the action bar and never overlaps the scrolling description text.
    const receipt = sheet.getByRole('status').filter({ hasText: 'Annuncio archiviato' });
    await expect(receipt).toBeVisible();
    await expect(receipt).toContainText(firstTitle);
    const scrollerBox = await sheet.locator('[data-phone-reader-scroll]').boundingBox();
    const receiptBox = await receipt.boundingBox();
    const barBox = await actionBar.boundingBox();
    expect(scrollerBox && receiptBox && barBox).toBeTruthy();
    if (scrollerBox && receiptBox && barBox) {
      expect(scrollerBox.y + scrollerBox.height).toBeLessThanOrEqual(receiptBox.y + 1);
      expect(receiptBox.y + receiptBox.height).toBeLessThanOrEqual(barBox.y + 1);
    }

    // Wait for title tint to settle for the clean screenshot, or capture right after entry.
    await page.waitForTimeout(260);
    await shot(page, 'LavoroTelADecisa');

    // Undo restores that posting and reopens it.
    await receipt.getByRole('button', { name: 'Annulla' }).click();
    await expect(sheet.getByText(/^1 di 6$/)).toBeVisible();
    await expect(sheet.getByRole('heading', { level: 2, name: firstTitle })).toBeVisible();

    // Verify next/prev navigation resets the 500 ms guard and tints the title area for 600 ms.
    await sheet.getByRole('button', { name: 'Successiva' }).click();
    await expect(sheet.getByText(/^2 di 6$/)).toBeVisible();
    await expect(actionBar).toHaveAttribute('data-guarded', 'true');
    await expect(sheet.locator('[data-phone-reader-head]')).toHaveAttribute('data-tinted', 'true');

    // Cestina advances and can be undone.
    await page.waitForTimeout(560);
    await trashBtn.click();
    await expect(sheet.getByText(/^2 di 5$/)).toBeVisible();
    const trashReceipt = sheet.getByRole('status').filter({ hasText: 'Annuncio spostato nel cestino' });
    await expect(trashReceipt).toBeVisible();
    await trashReceipt.getByRole('button', { name: 'Annulla' }).click();
    await expect(sheet.getByText(/^2 di 6$/)).toBeVisible();

    // Candidato advances and can be undone.
    await page.waitForTimeout(560);
    await applyBtn.click();
    await expect(sheet.getByText(/^2 di 5$/)).toBeVisible();
    const appliedReceipt = sheet.getByRole('status').filter({ hasText: 'Candidatura registrata' });
    await expect(appliedReceipt).toBeVisible();
    await appliedReceipt.getByRole('button', { name: 'Annulla' }).click();
    await expect(sheet.getByText(/^2 di 6$/)).toBeVisible();
  });

  test('reduced motion skips slide while keeping title tint and dimmed guarded bar', async ({ page, pc }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/desk/ricerca');
    const countCheck = await (await pc.get('/trpc/lavoro.counts')).json();
    if ((countCheck?.result?.data?.segments?.review ?? 0) < 6) {
      await collectAll(page, pc);
    }

    await page.locator('button[data-posting-key]').first().click();
    const sheet = page.locator('dialog[open]').last();
    await expect(sheet).toBeVisible();
    await page.waitForTimeout(560);

    await sheet.getByRole('button', { name: 'Successiva' }).click();
    const content = sheet.locator('[data-phone-reader-body]');
    const transform = await content.evaluate((el) => getComputedStyle(el).transform);
    expect(transform === 'none' || transform === '').toBe(true);
    await expect(sheet.locator('[data-phone-reader-head]')).toHaveAttribute('data-tinted', 'true');
    await expect(sheet.locator('[data-phone-action-bar]')).toHaveAttribute('data-guarded', 'true');
  });

  test('Altre azioni sheet with ProhibitIcon and undoable exclusions', async ({ page, pc }) => {
    await page.goto('/desk/ricerca');
    const countCheck = await (await pc.get('/trpc/lavoro.counts')).json();
    if ((countCheck?.result?.data?.segments?.review ?? 0) < 6) {
      await collectAll(page, pc);
    }

    const firstRow = page.locator('button[data-posting-key]').first();
    const firstTitle = (await firstRow.locator('[data-posting-title]').textContent())?.trim() ?? '';
    await firstRow.click();

    const reader = page.locator('dialog[open]').first();
    await expect(reader).toBeVisible();
    await page.waitForTimeout(560);
    await reader.getByRole('button', { name: 'Altre azioni', exact: true }).click();

    const moreSheet = page.locator('dialog[open]').nth(1);
    await expect(moreSheet).toBeVisible();
    await expect(moreSheet.getByRole('button', { name: /Prepara candidatura/ })).toContainText(/PC.*acceso/i);
    await expect(moreSheet.getByRole('link', { name: /Apri sul sito originale/ })).toBeVisible();
    await expect(moreSheet.getByRole('button', { name: 'Escludi questo annuncio' })).toBeVisible();
    const excludeCompanyBtn = moreSheet.getByRole('button', { name: /Escludi l'azienda/ });
    await expect(excludeCompanyBtn).toBeVisible();
    await expect(excludeCompanyBtn).toContainText('non compare più nelle raccolte');
    await expect(excludeCompanyBtn.locator('svg[data-icon="prohibit"]')).toBeVisible();
    await waitForSheetSettled(moreSheet);
    await shot(page, 'LavoroTelAAltro');

    // Exclude company -> receipt with Annulla restores it.
    await excludeCompanyBtn.click();
    await expect(moreSheet).toHaveCount(0);
    const companyReceipt = reader.getByRole('status').filter({ hasText: 'Azienda esclusa' });
    await expect(companyReceipt).toBeVisible();
    await companyReceipt.getByRole('button', { name: 'Annulla' }).click();
    await expect(reader.getByText(/^1 di 6$/)).toBeVisible();

    // Exclude posting -> receipt with Annulla restores it.
    await page.waitForTimeout(560);
    await reader.getByRole('button', { name: 'Altre azioni', exact: true }).click();
    const moreSheet2 = page.locator('dialog[open]').nth(1);
    await moreSheet2.getByRole('button', { name: 'Escludi questo annuncio' }).click();
    const postingReceipt = reader.getByRole('status').filter({ hasText: 'Annuncio escluso' });
    await expect(postingReceipt).toBeVisible();
    await expect(postingReceipt).toContainText(firstTitle);
    await postingReceipt.getByRole('button', { name: 'Annulla' }).click();
    await expect(reader.getByText(/^1 di 6$/)).toBeVisible();
  });

  test('Filtri e ordine sheet, badge count excluding sort, and filtered summary bar', async ({ page, pc }) => {
    await page.goto('/desk/ricerca');
    const countCheck = await (await pc.get('/trpc/lavoro.counts')).json();
    if ((countCheck?.result?.data?.segments?.review ?? 0) < 6) {
      await collectAll(page, pc);
    }

    const filterBtn = page.getByRole('button', { name: 'Filtri e ordine' });
    await expect(filterBtn.locator('[data-filter-badge]')).toHaveCount(0);
    await filterBtn.click();

    const filterSheet = page.locator('dialog[open]').last();
    await expect(filterSheet.getByRole('heading', { name: 'Filtri e ordine' })).toBeVisible();
    await expect(filterSheet.getByText('Ordina')).toBeVisible();
    await expect(filterSheet.getByText('Prima rilevazione')).toBeVisible();
    await expect(filterSheet.getByText('Modalità di lavoro')).toBeVisible();

    // Changing order alone must NOT show a filter badge.
    await filterSheet.getByRole('button', { name: /^Ordina:/ }).click();
    await page.getByRole('listbox', { name: 'Ordina' }).getByRole('option', { name: 'Interesse', exact: true }).click();
    await expect(filterBtn.locator('[data-filter-badge]')).toHaveCount(0);

    // Enable 2 filters: Da remoto (3) + 7 giorni.
    await filterSheet.getByRole('button', { name: /^Prima rilevazione:/ }).click();
    await page.getByRole('listbox', { name: 'Prima rilevazione' }).getByRole('option', { name: '7 giorni' }).click();
    await filterSheet.getByRole('button', { name: 'Da remoto', exact: true }).click();
    await expect(filterSheet.getByText(/su 6$/)).toBeVisible();
    await waitForSheetSettled(filterSheet);
    await shot(page, 'LavoroTelAFiltri');

    // Close sheet: filter button carries count "2", list shows summary row + Azzera filtri.
    await page.keyboard.press('Escape');
    await expect(filterSheet).toHaveCount(0);
    await expect(filterBtn.locator('[data-filter-badge]')).toHaveText('2');
    await expect(page.getByText(/annunci su 6/)).toBeVisible();
    await shot(page, 'LavoroTelAFiltriChiusi');

    await page.getByRole('button', { name: 'Azzera filtri' }).click();
    await expect(filterBtn.locator('[data-filter-badge]')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Elenco:/ })).toContainText('Da valutare (6)');
  });

  test('Candidature tab with mail proposals first and application sheet', async ({ page, pc }) => {
    expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
    const rows = await listRows(pc);
    const base = rows[0];
    if (!base) throw new Error('Expected fixture rows');
    const now = Date.now();
    const withApp = makeRichRow(base, {
      key: 'phone-app-interview',
      title: 'Sviluppatore web',
      company: 'Fondazione Arcolaio',
      location: 'Torino',
      application: {
        appliedAt: now - 9 * 86_400_000,
        status: 'interviewing',
        closedAt: null,
        reason: null,
        notes: 'Chiedere del gruppo e dei giorni in sede.',
        interviews: [
          {
            id: 1,
            key: 'phone-app-interview',
            scheduledAt: now + 2 * 86_400_000,
            label: 'Colloquio tecnico, videochiamata',
          },
        ],
      },
    });
    const pendingApp = makeRichRow(base, {
      key: 'phone-app-pending',
      title: 'Frontend engineer',
      company: 'Mulino Quadrato',
      location: 'Da remoto',
      application: {
        appliedAt: now - 4 * 86_400_000,
        status: 'pending',
        closedAt: null,
        reason: null,
        notes: null,
        interviews: [],
        lastMail: { at: now, kind: 'invito' },
      },
    });
    await fakePostings(page, async () => [withApp, pendingApp]);
    await page.route('**/trpc/*lavoro.mailCheck.info*', async (route) => {
      await route.fulfill({ json: { result: { data: { enabled: true, llmAvailable: true } } } });
    });
    await page.route('**/trpc/*lavoro.mailCheck.proposals*', async (route) => {
      await route.fulfill({
        json: {
          result: {
            data: [
              {
                id: 99,
                kind: 'interview',
                key: withApp.key,
                company: withApp.company,
                title: withApp.title,
                status: null,
                scheduledAt: now + 2 * 86_400_000,
                label: 'videochiamata',
                subject: 'Conferma del colloquio',
                sender: 'Fondazione Arcolaio',
                why: 'Fondazione Arcolaio propone un colloquio',
                account: 'work',
                messageId: 'm-1',
              },
            ],
          },
        },
      });
    });

    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    const proposals = page.getByText('Dalla posta');
    await expect(proposals).toBeVisible();
    await expect(page.getByRole('button', { name: /^Conferma:/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Ignora:/ })).toBeVisible();
    const proposalBox = await proposals.boundingBox();
    const appRow = page.locator('button[data-app-key="phone-app-interview"]');
    await expect(appRow).toBeVisible();
    const appBox = await appRow.boundingBox();
    expect(proposalBox && appBox && proposalBox.y < appBox.y).toBe(true);
    await expectNoHorizontalScroll(page);
    await shot(page, 'LavoroTelACandidature');

    // Open application Sheet.
    await appRow.click();
    const sheet = page.locator('dialog[open]').last();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('heading', { level: 2, name: 'Sviluppatore web' })).toBeVisible();
    await expect(sheet.getByText('Stato')).toBeVisible();
    await expect(sheet.getByText('Inviata')).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'Colloqui' })).toBeVisible();
    await expect(sheet.getByText('Colloquio tecnico, videochiamata')).toBeVisible();
    await expect(sheet.getByLabel('Note')).toHaveValue('Chiedere del gruppo e dei giorni in sede.');
    await shot(page, 'LavoroTelACandidatura');

    // A note typed just before closing is still saved.
    const saves: string[] = [];
    await page.route('**/trpc/*lavoro.setApplication*', async (route) => {
      saves.push(route.request().postData() ?? '');
      await route.fulfill({ json: { result: { data: null } } });
    });
    await sheet.getByLabel('Note').fill('Portare il portfolio.');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await page.getByRole('tab', { name: 'Annunci' }).click();
    await expect.poll(() => saves.length).toBe(1);
    expect(saves[0]).toContain('Portare il portfolio.');

    // Opened again while its save is still out, and after that save fails, the card keeps what was typed.
    let fail = () => {};
    const held = new Promise<void>((resolve) => {
      fail = resolve;
    });
    await page.unroute('**/trpc/*lavoro.setApplication*');
    await page.route('**/trpc/*lavoro.setApplication*', async (route) => {
      await held;
      await route.abort();
    });
    await page.getByRole('tab', { name: 'Candidature' }).click();
    await appRow.click();
    await sheet.getByLabel('Note').fill('Chiedere del tirocinio.');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await appRow.click();
    await expect(sheet.getByLabel('Note')).toHaveValue('Chiedere del tirocinio.');
    fail();
    await expect(page.getByText('Operazione non riuscita').first()).toBeVisible();
    await expect(sheet.getByLabel('Note')).toHaveValue('Chiedere del tirocinio.');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // Removing an application asks first: nothing is deleted by one tap.
    await page.getByRole('tab', { name: 'Candidature' }).click();
    await expect(page.locator('button[data-app-key="phone-app-pending"]')).toContainText(/Ultima mail: .*invito/);
    let removals = 0;
    await page.route('**/trpc/*lavoro.setFlag*', async (route) => {
      removals += 1;
      await route.fulfill({ json: { result: { data: null } } });
    });
    await appRow.click();
    await page.getByRole('button', { name: 'Altre azioni', exact: true }).click();
    await page.getByRole('button', { name: 'Rimuovi candidatura', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Rimuovi candidatura' });
    await expect(confirm).toContainText('Verranno eliminati la candidatura, le note, i colloqui');
    expect(removals).toBe(0);
    await confirm.getByRole('button', { name: 'Annulla', exact: true }).click();
    await expect(confirm).toHaveCount(0);
    expect(removals).toBe(0);
  });

  test('a failed save leaves no receipt; the last posting keeps Annulla in a toast', async ({ page, pc }) => {
    expect((await pc.post('/trpc/lavoro.raccogli', { data: {} })).ok()).toBe(true);
    const [base] = await listRows(pc);
    if (!base) throw new Error('Expected fixture rows');
    const open = { archivedAt: null, deletedAt: null, blacklistRule: null, application: null, opinion: null };
    let rows = [
      makeRichRow(base, { ...open, key: 'one', title: 'Primo ruolo' }),
      makeRichRow(base, { ...open, key: 'two', title: 'Secondo ruolo' }),
    ];
    await fakePostings(page, async () => rows);
    let failing = true;
    await page.route('**/trpc/*lavoro.setFlag*', (route) =>
      failing
        ? route.fulfill({ status: 500, json: { error: { message: 'down' } } })
        : route.fulfill({ json: { result: { data: null } } }),
    );
    await page.goto('/desk/ricerca');
    await page.locator('button[data-posting-key="one"]').click();
    const reader = page.locator('dialog[open]').last();
    await expect(reader.locator('[data-phone-action-bar]')).toHaveAttribute('data-guarded', 'false');
    const failed = page.waitForResponse(/lavoro\.setFlag/);
    await reader.getByRole('button', { name: 'Archivia', exact: true }).click();
    await failed;
    await expect(reader.getByRole('status').filter({ hasText: 'Annuncio archiviato' })).toHaveCount(0);

    failing = false;
    rows = rows.slice(0, 1);
    await page.goto('/desk/ricerca');
    await page.locator('button[data-posting-key="one"]').click();
    await expect(reader.locator('[data-phone-action-bar]')).toHaveAttribute('data-guarded', 'false');
    await reader.getByRole('button', { name: 'Archivia', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.getByText('Annuncio archiviato: Primo ruolo')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Annulla', exact: true })).toBeVisible();
  });

  test('loading, error, empty and long-text states', async ({ page, pc }) => {
    // Loading state: row-shaped skeletons.
    let releaseLoading: () => void = () => {};
    const hold = new Promise<void>((resolve) => {
      releaseLoading = resolve;
    });
    await page.route('**/trpc/*lavoro.page*', async (route) => {
      await hold;
      await route.fulfill({
        json: {
          result: {
            data: {
              rows: [],
              total: 0,
              nextOffset: null,
              filterCounts: { workModes: {}, sources: {}, categories: {}, locations: {}, companies: {} },
              groupTotals: {},
            },
          },
        },
      });
    });
    await page.goto('/desk/ricerca');
    await expect(page.locator('output[aria-label="Caricamento annunci"]')).toBeVisible();
    await shot(page, 'LavoroTelALoading');
    releaseLoading();

    // Empty state.
    await expect(page.getByText('Nessun annuncio da valutare')).toBeVisible();
    await expect(page.getByText('I prossimi arrivano con la raccolta.')).toBeVisible();
    await shot(page, 'LavoroTelAEmpty');

    // Error state.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.route('**/trpc/*lavoro.page*', async (route) => {
      await route.fulfill({ status: 500, json: { error: { message: 'Server down' } } });
    });
    await page.reload();
    await expect(page.getByText('Impossibile caricare gli annunci')).toBeVisible();
    await expect(page.getByText('Il server non risponde.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Riprova' })).toBeVisible();
    await shot(page, 'LavoroTelAError');

    // Long text + a Fuori dai vincoli row.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    const rows = await listRows(pc);
    const base = rows[0];
    if (!base) throw new Error('Expected fixture rows');
    const longRow = makeRichRow(base, {
      key: 'long-row',
      title: 'Sviluppatrice o sviluppatore frontend per la piattaforma di prenotazione dei servizi territoriali',
      company: "Consorzio intercomunale per l'innovazione digitale",
      location: 'Borgo San Dalmazzo',
      description: 'Retribuzione da 1.900 a 2.300 € al mese. Richiesti 3 anni di esperienza.',
      workMode: 'hybrid',
      archivedAt: null,
      deletedAt: null,
      blacklistRule: null,
      application: null,
      opinion: {
        possibility: 'media',
        verdict: 'media',
        fit: ['Frontend e sede raggiungibile.'],
        contro: ['Chiede tre anni di esperienza.'],
        codes: [],
        unverified: [],
        outdated: false,
      },
    });
    const prevApp = makeRichRow(base, {
      key: 'long-row-prev',
      title: 'Altro ruolo',
      company: longRow.company,
      archivedAt: null,
      deletedAt: null,
      blacklistRule: null,
      application: {
        appliedAt: Date.now() - 86_400_000,
        status: 'pending',
        closedAt: null,
        reason: null,
        notes: null,
        interviews: [],
      },
    });
    const fuoriRow = makeRichRow(base, {
      key: 'long-row-fuori',
      title: 'Consulente commerciale senior',
      company: 'Altra SRL',
      archivedAt: null,
      deletedAt: null,
      blacklistRule: null,
      application: null,
      opinion: {
        possibility: 'fuori',
        verdict: 'fuori',
        fit: [],
        contro: ['Fuori dal profilo.'],
        codes: ['sales'],
        unverified: [],
        outdated: false,
      },
    });
    await fakePostings(page, async () => [longRow, prevApp, fuoriRow]);
    await page.goto('/desk/ricerca');
    await expect(page.getByText(longRow.title)).toBeVisible();
    await expect(page.getByText('Fuori dai vincoli')).toBeVisible();
    await expect(page.getByText(fuoriRow.title)).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Mostra|Nascondi)$/ })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await shot(page, 'LavoroTelALong');
  });
});
