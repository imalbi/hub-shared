import { rmSync, writeFileSync } from 'node:fs';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { holdFile } from './hold.ts';
import { postingId } from '../server.ts';
import { collect, holdButton } from './support.ts';

test.describe('Ricerca lavoro zone (read-only)', () => {
  test('full reading, exact counts, filtering, keyboard navigation, prova and annulla', async ({ page }) => {
    await page.goto('/desk/ricerca?sort=score');
    await expect(page.getByRole('heading', { level: 1, name: 'Ricerca lavoro' })).toBeVisible();

    // 2. Run real collection ("Raccogli") and wait for completion
    const raccogliBtn = page.getByRole('button', { name: 'Raccogli' });
    await expect(raccogliBtn).toBeVisible();
    await raccogliBtn.click();

    // Wait until collection completes and all 6 non-blacklisted jobs appear in Da valutare
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: 'Esclusi 1' })).toBeVisible();
    // Favourites were removed (16n2): no segment for them.
    await expect(page.getByRole('button', { name: /^Preferiti/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Archiviate 0' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Eliminate 0' })).toBeVisible();

    // 4. Free search with phrases and exclusions: "Frontend Developer" -Vue
    const searchInput = page.getByPlaceholder(/Cerca annunci/);
    // "/" focuses the search box from anywhere on the page
    await expect(searchInput).not.toBeFocused();
    await page.keyboard.press('/');
    await expect(searchInput).toBeFocused();
    await searchInput.fill('"Frontend Developer" -Vue');
    await expect(page.getByText('Frontend Developer React')).toBeVisible();
    await expect(page.getByText('Frontend Engineer Vue')).toHaveCount(0);
    // Highlight check: <mark> on matched words
    await expect(page.locator('mark').first()).toBeVisible();

    // The clear button empties the box and restores excluded items
    await page.getByRole('button', { name: 'Cancella ricerca' }).click();
    await expect(searchInput).toHaveValue('');
    await expect(page.getByText('Frontend Engineer Vue')).toBeVisible();

    // 5. Filter popover with exact counts and exclusion verification
    const filterBtn = page.getByRole('button', { name: /Filtri/ });
    const popover = page.getByRole('dialog', { name: 'Filtri annunci' });
    await filterBtn.click();
    await expect(popover).toBeVisible();
    await expect(page.getByText('Modalità di lavoro')).toBeVisible();

    // Check exact filter button counts
    const remoteBtn = page.getByRole('button', { name: 'Da remoto (3)' });
    await expect(remoteBtn).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ibrido (1)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'In sede (2)' })).toBeVisible();

    // Filter by Da remoto
    await remoteBtn.click();
    await expect(page).toHaveURL(/modes=remote/);
    await expect(page.getByText('Frontend Developer React')).toBeVisible();
    await expect(page.getByText('Frontend Engineer Vue')).toBeVisible();
    await expect(page.getByText('Senior Frontend Architect')).toBeVisible();
    // Negative checks: onsite and hybrid jobs are excluded
    await expect(page.getByText('Fullstack Developer Web')).toHaveCount(0);
    await expect(page.getByText('Web Developer Junior')).toHaveCount(0);

    // A select opened inside the popover: picking a value must not dismiss the popover
    const firstSeen = popover.getByRole('button', { name: /^Prima rilevazione:/ });
    await firstSeen.click();
    await expect(firstSeen).toHaveAttribute('aria-expanded', 'true');
    const firstSeenOptions = page.getByRole('listbox', { name: 'Prima rilevazione', exact: true });
    await expect(firstSeenOptions).toBeVisible();
    await firstSeenOptions.getByRole('option', { name: '7 giorni', exact: true }).click();
    await expect(firstSeenOptions).toBeHidden();
    await expect(page).toHaveURL(/fs=7d/);
    // aria-expanded flips the moment the popover is dismissed, before its exit animation ends
    await expect(filterBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(popover).toBeVisible();
    await expect(popover.getByRole('button', { name: 'Prima rilevazione: 7 giorni' })).toBeVisible();

    // Escape closes the popover and gives focus back to its trigger
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();
    await expect(filterBtn).toBeFocused();

    // A chip removes its filter by click and the URL follows
    const modeChip = page.getByRole('button', { name: 'Rimuovi Da remoto' });
    await expect(modeChip).toBeVisible();
    await modeChip.click();
    await expect(page).not.toHaveURL(/modes=/);
    await expect(modeChip).toHaveCount(0);
    await expect(page.getByText('Fullstack Developer Web')).toBeVisible();
    await expect(page.getByText('Web Developer Junior')).toBeVisible();

    // ...and by Backspace on the focused chip
    await filterBtn.click();
    await remoteBtn.click();
    await expect(page).toHaveURL(/modes=remote/);
    await expect(page.getByText('Fullstack Developer Web')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await modeChip.focus();
    await page.keyboard.press('Backspace');
    await expect(page).not.toHaveURL(/modes=/);
    await expect(modeChip).toHaveCount(0);
    await expect(page.getByText('Fullstack Developer Web')).toBeVisible();

    // Clear all filters restores excluded jobs and drops the other filters too
    await filterBtn.click();
    await remoteBtn.click();
    await expect(page.getByText('Fullstack Developer Web')).toHaveCount(0);
    await page.getByRole('button', { name: 'Azzera filtri' }).click();
    await expect(page).not.toHaveURL(/modes=|fs=/);
    await expect(page.getByText('Fullstack Developer Web')).toBeVisible();
    await expect(page.getByText('Web Developer Junior')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(popover).toBeHidden();

    // 6. Sort: the order changes with the select and the URL carries the value
    const titles = () => page.getByRole('heading', { level: 4 }).allTextContents();
    const byScore = await titles();
    await page.getByRole('button', { name: /^Ordina:/ }).click();
    await page.getByRole('option', { name: 'Azienda A-Z' }).click();
    await expect(page).toHaveURL(/sort=company/);
    const byCompany = [
      'Frontend Developer React', // Acme Corp
      'Addetto sportello', // Banca Esempio S.p.A.
      'Web Developer Junior', // Beta Systems
      'Fullstack Developer Web', // Delta Solutions
      'Frontend Engineer Vue', // Gamma Tech
      'Senior Frontend Architect', // Gamma Tech S.r.l.
    ];
    await expect.poll(titles).toEqual(byCompany);
    expect(byScore).not.toEqual(byCompany);

    // 6b. Tooltips on the icon buttons appear on hover and the names stay
    for (const name of ['Cerca in tutti i segmenti', 'Ricerca avanzata', 'Opzioni vista']) {
      const button = page.getByRole('button', { name });
      await button.hover();
      await expect(page.getByRole('tooltip', { name })).toBeVisible();
      await expect(button).toHaveAccessibleName(name);
    }
    await expect(page.getByRole('button', { name: 'Raccogli', exact: true })).toBeVisible();

    // 6c. View options: the description switch hides the description on the cards
    const cardDescription = page.getByText('Junior web developer for UI components');
    await expect(cardDescription).toBeVisible();
    await page.getByRole('button', { name: 'Opzioni vista' }).click();
    const descriptionSwitch = page.getByRole('switch', { name: 'Descrizione' });
    await expect(descriptionSwitch).toHaveAttribute('aria-checked', 'true');
    await descriptionSwitch.click();
    await expect(descriptionSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(cardDescription).toHaveCount(0);
    await descriptionSwitch.click();
    await expect(cardDescription).toBeVisible();
    await page.keyboard.press('Escape');

    // 7. Detail modal, exact position indicator, next button and keyboard arrows
    const firstJob = page.getByText('Frontend Developer React').first();
    await firstJob.click();
    await expect(page).toHaveURL(/job=/);
    const openedUrl = new URL(page.url());
    const jobKey = openedUrl.searchParams.get('job')!;

    const dialog = page.locator('dialog[open]').first();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('1 di 6')).toBeVisible();

    // Next arrow navigation via button
    const nextBtn = dialog.getByRole('button', { name: 'Successiva' });
    await nextBtn.click();
    await expect(dialog.getByText('2 di 6')).toBeVisible();

    // Arrow navigation via keyboard
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByText('3 di 6')).toBeVisible();

    await page.keyboard.press('ArrowLeft');
    await expect(dialog.getByText('2 di 6')).toBeVisible();

    // Alt and the arrows belong to the browser, and arrows inside a card above the posting belong to that card.
    await page.keyboard.press('Alt+ArrowRight');
    await dialog.getByRole('button', { name: 'Modifica', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(2);
    await page.locator('dialog[open]').last().getByRole('button').last().focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await expect(dialog.getByText('2 di 6')).toBeVisible();

    // Browser Back closes detail
    await page.goBack();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/job=/);

    // Escape closes the detail and drops ?job=
    await page.getByText('Frontend Developer React').first().click();
    await expect(page.locator('dialog[open]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page).not.toHaveURL(/job=/);

    // Closing a detail opened from a card goes back in the history: no duplicate entry is left behind
    const entryIndex = () => page.evaluate(() => navigation.currentEntry?.index);
    const indexBefore = await entryIndex();
    expect(indexBefore).toBeDefined();
    await page.getByText('Frontend Developer React').first().click();
    await expect(page).toHaveURL(/job=/);
    await expect.poll(entryIndex).toBe((indexBefore ?? 0) + 1);
    await page.locator('dialog[open]').getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page).not.toHaveURL(/job=/);
    await expect.poll(entryIndex).toBe(indexBefore);

    // 8. Direct URL to job detail and close without leaving app
    await page.goto(`/desk/ricerca?job=${encodeURIComponent(jobKey)}`);
    const directDialog = page.locator('dialog[open]').first();
    await expect(directDialog).toBeVisible();
    await directDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/desk\/ricerca$/);

    // 9. URL round trip: reload keeps state
    await page.getByRole('button', { name: 'Esclusi 1' }).click();
    await expect(page).toHaveURL(/segment=blacklisted/);
    await page.reload();
    await expect(page).toHaveURL(/segment=blacklisted/);

    // 10. Esclusi posting shows rule label
    await expect(page.getByText('Zeta Mobile • Examplia North')).toBeVisible();
    await expect(page.getByText(/In blacklist per la regola #1: Zeta Mobile/)).toBeVisible();

    // Return to Da valutare
    await page.getByRole('button', { name: 'Da valutare 6' }).click();

    // 11. Collection progress and Annulla control. The fake sources wait while the hold file exists, so the
    // collection is still running when Annulla is pressed, however loaded the machine is (it flaked under the
    // parallel verify, 2026-11-16).
    writeFileSync(holdFile(), '');
    try {
      await page.getByRole('button', { name: 'Raccogli' }).click();
      await expect(page.getByText('Raccolta in corso...')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Ultima raccolta' })).toBeVisible();
      const ball = page.getByRole('button', { name: 'Raccogli annunci' });
      await ball.click();
      await expect(page.getByRole('progressbar', { name: 'Raccogli annunci' })).toBeVisible();
      await holdButton(page, page.getByRole('button', { name: 'Tieni premuto per annullare job' }));
      await expect(ball).toHaveCount(0, { timeout: 5000 });
    } finally {
      rmSync(holdFile(), { force: true });
    }
  });

  test('detail summary rows and hand-drawn marks: drawn once, replaced on the next posting, gone on close', async ({
    page,
  }) => {
    // Asserts the motion itself: opt out of the config's reduced motion.
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/desk/ricerca?sort=score');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    // The Stabile clerk: salary and a permanent contract in favour, on-site to weigh, nothing rules it out.
    await page.getByText('Addetto sportello').first().click();
    const detail = page.locator('dialog[open]').first();
    await expect(detail).toBeVisible();
    const favor = detail.getByRole('group', { name: 'A favore' });
    await expect(favor).toContainText('Retribuzione 1.800 - 2.000 €/m');
    await expect(favor).toContainText('Contratto a tempo indeterminato');
    await expect(detail.getByRole('group', { name: 'Da valutare' })).toContainText('In sede');
    // An empty row is not shown.
    await expect(detail.getByRole('group', { name: 'Ti esclude' })).toHaveCount(0);
    // The values of the rows line up in one column, whatever the label's width. Both are read in one frame: the dialog
    // is still growing in, and two separate reads caught two different frames (flaky in the 16q gate).
    const [consider, favorX] = await detail.evaluate((dialog) =>
      ['Da valutare', 'A favore'].map((name) => {
        const values = dialog.querySelector(`[role="group"][aria-label="${name}"]`)?.querySelectorAll('span');
        return Math.round(values?.[values.length - 1]?.getBoundingClientRect().x ?? -1);
      }),
    );
    expect(consider).toBe(favorX);

    const marks = detail.locator('[data-mark]');
    const drawings = detail.locator('svg.rough-annotation');
    await expect(drawings.first()).toBeAttached();
    expect(await marks.count()).toBeGreaterThanOrEqual(3);
    // One drawing per marked word, all hidden from assistive technology (the summary says the same in text).
    await expect.poll(async () => drawings.count()).toBe(await marks.count());
    await expect(detail.locator('svg.rough-annotation:not([aria-hidden="true"])')).toHaveCount(0);
    expect(await detail.locator('mark').count()).toBe(0);
    // Drawn with the animation on.
    expect(
      await drawings
        .locator('path')
        .evaluateAll((paths) => paths.filter((p) => p instanceof SVGElement && p.style.animation !== '').length),
    ).toBeGreaterThan(0);

    // The next posting replaces the drawings, it never stacks them on the old ones.
    await detail.getByRole('button', { name: 'Precedente' }).click();
    await expect(detail.getByText('5 di 6')).toBeVisible();
    await expect(detail.locator('[data-posting-description]')).toHaveCount(1);
    await expect(detail.locator('[data-mark]')).toHaveCount(1);
    await expect.poll(async () => drawings.count()).toBe(1);
    await expect(detail.getByText('Addetto sportello')).toHaveCount(0);

    // Closing removes every drawing.
    await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(page.locator('svg.rough-annotation')).toHaveCount(0);
  });

  test('a posting with a negative reason lists it under Ti esclude and circles the word', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
    await page.getByText('Senior Frontend Architect').first().click();
    const detail = page.locator('dialog[open]').first();
    await expect(detail.getByRole('group', { name: 'Ti esclude' })).toContainText('senior');
    await expect(detail.locator('[data-mark="exclude"]').first()).toHaveText(/senior/i);
    await expect(detail.locator('svg.rough-annotation').first()).toBeAttached();
  });

  test('with reduced motion the marks are there but nothing is animated', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
    await page.getByText('Addetto sportello').first().click();
    const drawings = page.locator('dialog[open] svg.rough-annotation');
    await expect(drawings.first()).toBeAttached();
    // The desk CSS also stops animations under reduced motion, so look at what the component asked for.
    expect(
      await drawings
        .locator('path')
        .evaluateAll((paths) => paths.filter((p) => p instanceof SVGElement && p.style.animation !== '').length),
    ).toBe(0);
    expect(
      await page.locator('dialog[open]').evaluate((dialog) => dialog.getAnimations({ subtree: true }).length),
    ).toBe(0);
  });

  test('status icon shows Ultima raccolta tooltip when collection finishes', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli' }).click();
    const lastRun = page.getByRole('button', { name: 'Ultima raccolta' });
    await expect(lastRun).toBeVisible({ timeout: 10000 });
    await expect(page.getByText(/Ultima raccolta:/)).toHaveCount(0);
    await lastRun.hover();
    await expect(page.getByRole('tooltip', { name: /Ultima raccolta:/ })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await page.getByRole('button', { name: 'Ricerca avanzata' }).focus();
    await page.keyboard.press('Tab');
    await expect(lastRun).toBeFocused();
    await expect(page.getByRole('tooltip', { name: /Ultima raccolta:/ })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
  });

  test('error state on list failure with Riprova', async ({ page }) => {
    let fail = true;
    await page.route('**/trpc/*lavoro.page*', async (route) => {
      if (fail) {
        await route.fulfill({ status: 500, json: { error: { message: 'Forced server failure' } } });
      } else {
        await route.continue();
      }
    });
    await page.goto('/desk/ricerca');
    await expect(page.getByText('Errore nel caricamento degli annunci')).toBeVisible();
    await expect(page.getByText('Nessun annuncio da valutare')).toHaveCount(0);
    fail = false;
    await page.getByRole('button', { name: 'Riprova' }).click();
    await expect(page.getByText('Errore nel caricamento degli annunci')).toHaveCount(0);
  });

  test('single actions from card, row and detail with undo and detail advancement', async ({ page }) => {
    await page.goto('/desk/ricerca?sort=score');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    // 1. Archive from Card with Toast Undo
    const archiveBtn = page.getByRole('button', { name: 'Archivia Frontend Developer React' });
    await archiveBtn.click();
    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 1' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);
    // Toast with Undo
    const toast = page.locator('[data-toast]');
    await expect(toast).toContainText('Annuncio archiviato');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 0' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toBeVisible();

    // 2. No favourite button on the card: the feature was removed (16n2), the other actions are still there
    await expect(page.getByRole('button', { name: /^Preferito / })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Archivia Frontend Developer React' })).toBeVisible();

    // 3. Apply toggle with Toast Undo (moves out of Da valutare, undo restores)
    const applyBtn = page.getByRole('button', { name: 'Candidato Frontend Developer React' });
    await applyBtn.click();
    await expect(toast).toContainText('Candidatura registrata');
    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toBeVisible();

    // 4. Trash from Row layout with Undo
    await page.getByRole('button', { name: 'Opzioni vista' }).click();
    await page.getByRole('button', { name: 'Righe' }).click();
    await page.keyboard.press('Escape');

    const trashBtn = page.getByRole('button', { name: 'Cestino Frontend Developer React' });
    await trashBtn.click();
    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Eliminate 1' })).toBeVisible();
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Eliminate 0' })).toBeVisible();

    // 5. Detail: Apply stays on the job; Archive advances to next job automatically
    await page.getByText('Frontend Developer React').first().click();
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByText('2 di 6')).toBeVisible();

    // Apply inside detail stays on the same job
    const detailApplyBtn = detailDialog.getByRole('button', { name: 'Candidato', exact: true });
    await detailApplyBtn.click();
    await expect(toast).toContainText('Candidatura registrata');
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByText('Frontend Developer React')).toBeVisible();
    await expect(detailApplyBtn).toHaveAttribute('aria-pressed', 'true');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(detailApplyBtn).toHaveAttribute('aria-pressed', 'false');

    // Archive from inside detail
    await detailDialog.getByRole('button', { name: 'Archivia', exact: true }).click();
    // Detail should not close; instead it smoothly shows the next job (Fullstack Developer Web)
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByText('Fullstack Developer Web')).toBeVisible();
    await expect(detailDialog.getByText('2 di 5')).toBeVisible();

    // Undo via toast; the next specs share the server, so wait for the write, not only the optimistic count.
    const undone = page.waitForResponse((r) => r.url().includes('lavoro.setFlag'));
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await undone;
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await detailDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('detail: opinion beside the posting, only the posting scrolls, named actions', async ({ page }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await page.getByText('Frontend Developer React').first().click();
    const dialog = page.locator('dialog[open]').first();
    await dialog.getByRole('button', { name: /^(Chiedi parere|Rifai)$/ }).click();
    await expect(dialog.getByRole('heading', { name: 'Verdetto' })).toBeVisible();
    const headings = async () => {
      const opinion = await dialog.getByRole('heading', { name: 'Parere IA' }).boundingBox();
      const listing = await dialog.getByRole('heading', { name: 'Annuncio' }).boundingBox();
      return { opinion: opinion!, listing: listing! };
    };
    const { opinion, listing } = await headings();
    expect(opinion.x).toBeLessThan(listing.x);
    // Measured once the request has settled and the dialog has stopped moving: under load the opening animation was
    // still running and two reads came out 6.4 and 6.9 px apart (verify 2026-11-16).
    await expect(dialog.getByRole('region', { name: 'Parere IA' })).toHaveAttribute('aria-busy', 'false');
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document
              .getAnimations()
              .filter((a) => a.playState === 'running' && a.effect?.getTiming().iterations !== Infinity).length,
        ),
      )
      .toBe(0);
    await expect
      .poll(async () => {
        const now = await headings();
        return Math.abs(now.opinion.y - now.listing.y);
      })
      .toBeLessThanOrEqual(4);

    // Make the posting taller than the column, then scroll it: the opinion stays.
    const column = dialog.getByRole('heading', { name: 'Annuncio' }).locator('xpath=../..');
    await column.evaluate((element) => {
      const filler = document.createElement('div');
      filler.style.height = '6000px';
      filler.style.flexShrink = '0';
      element.append(filler);
    });
    const verdict = dialog.getByRole('heading', { name: 'Verdetto' });
    await expect(verdict).toBeVisible();
    const before = await verdict.boundingBox();
    await column.evaluate((element) => element.scrollTo(0, 500));
    await expect.poll(() => column.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect((await verdict.boundingBox())!.y).toBe(before!.y);

    for (const name of ['Candidato', 'Archivia', 'Cestina', 'Modifica', "Escludi l'azienda"]) {
      await expect(dialog.getByRole('button', { name, exact: true })).toBeVisible();
    }
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('detail: a posting without an opinion keeps the request control in the left column', async ({ page }) => {
    await collect(page);
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.route('**/trpc/lavoro.opinion*', (route) => route.fulfill({ json: [{ result: { data: null } }] }));
    await page.goto('/desk/ricerca');
    await page.getByText('Frontend Developer React').first().click();
    const dialog = page.locator('dialog[open]').first();
    const ask = await dialog.getByRole('button', { name: 'Chiedi parere' }).boundingBox();
    const listing = await dialog.getByRole('heading', { name: 'Annuncio' }).boundingBox();
    expect(ask!.x).toBeLessThan(listing!.x);
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('detail: below 1100px the opinion sits above the posting', async ({ page }) => {
    await collect(page);
    await page.setViewportSize({ width: 1000, height: 900 });
    await page.goto('/desk/ricerca');
    await page.getByText('Frontend Developer React').first().click();
    const dialog = page.locator('dialog[open]').first();
    const opinion = await dialog.getByRole('heading', { name: 'Parere IA' }).boundingBox();
    const listing = await dialog.getByRole('heading', { name: 'Annuncio' }).boundingBox();
    expect(opinion!.y).toBeLessThan(listing!.y);
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('detail: C marks the application, but not while typing in Modifica', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await page.getByText('Frontend Developer React').first().click();
    const dialog = page.locator('dialog[open]').first();
    await dialog.getByRole('button', { name: 'Modifica', exact: true }).click();
    const edit = page.locator('dialog[open]').nth(1);
    const title = edit.getByLabel('Titolo');
    await title.focus();
    await page.keyboard.press('c');
    await expect(title).toHaveValue(/c$/);
    await edit.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Candidato', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    await dialog.getByRole('heading', { name: 'Annuncio' }).click();
    await page.keyboard.press('c');
    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Candidato', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    const undone = page.waitForResponse((r) => r.url().includes('lavoro.setFlag'));
    await page.locator('[data-toast]').getByRole('button', { name: 'Annulla' }).click();
    await undone;
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('detail: Claude and Codex candidatura prompts copy on desk only, nothing spawned', async ({
    page,
    context,
    pc,
  }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.setViewportSize({ width: 3840, height: 2160 });
    const readCore = async () => (await (await pc.get('/trpc/settings.core')).json()).result.data.value;
    const readRuntimeClient = async () => (await (await pc.get(`${SERVER_URL}/__fake/core`)).json()).mcpClient;
    const original = await readCore();
    try {
      let opened = 0;
      // The real action would start a terminal on the PC: the route answers instead and only counts.
      await page.route('**/trpc/lavoro.openCandidatura*', (route) => {
        opened++;
        return route.fulfill({ json: [{ result: { data: null } }] });
      });
      await page.goto('/desk/ricerca');
      await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
      await page.getByText('Frontend Developer React').first().click();
      const dialog = page.locator('dialog[open]').first();
      await expect(dialog.getByRole('button', { name: 'Prepara candidatura', exact: true })).toBeVisible();
      await dialog.getByRole('button', { name: 'Copia comando', exact: true }).click();
      const rows = (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs;
      const key = rows.find((job: { title: string; key: string }) => job.title === 'Frontend Developer React')?.key;
      expect(key).toBeTruthy();
      const prompt = (
        await (
          await pc.get(`/trpc/lavoro.candidaturaPrompt?input=${encodeURIComponent(JSON.stringify({ key }))}`)
        ).json()
      ).result.data;
      expect(prompt).toBe(`/candidatura ${postingId(key)}`);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(prompt);
      await pc.post('/trpc/settings.saveCore', { data: { ...original, mcp: { ...original.mcp, client: 'codex' } } });
      await expect.poll(async () => readRuntimeClient().catch(() => null), { timeout: 30_000 }).toBe('codex');
      await dialog.getByRole('button', { name: 'Copia comando', exact: true }).click();
      const codexPrompt = (
        await (
          await pc.get(`/trpc/lavoro.candidaturaPrompt?input=${encodeURIComponent(JSON.stringify({ key }))}`)
        ).json()
      ).result.data;
      expect(codexPrompt).toContain('SKILL.md');
      expect(codexPrompt).toContain(postingId(key));
      expect(codexPrompt).not.toContain(key);
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(codexPrompt);

      await dialog.getByRole('button', { name: 'Modifica', exact: true }).click();
      const edit = page.locator('dialog[open]').nth(1);
      const title = edit.getByLabel('Titolo');
      await title.focus();
      await page.keyboard.press('p');
      await expect(title).toHaveValue(/p$/);
      expect(opened).toBe(0);
      await edit.getByRole('button', { name: 'Chiudi', exact: true }).click();

      await dialog.getByRole('heading', { name: 'Annuncio' }).click();
      await page.keyboard.press('p');
      await expect.poll(() => opened).toBe(1);
      await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    } finally {
      await pc.post('/trpc/settings.saveCore', { data: original });
      await expect
        .poll(async () => readRuntimeClient().catch(() => null), { timeout: 30_000 })
        .toBe(original.mcp.client);
    }
  });

  test('a list answer already in flight cannot undo an archive', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    // Hold the answer of the next list request after the server has given it: it still lists the posting as unarchived.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let fetched!: () => void;
    const staleRead = new Promise<void>((resolve) => (fetched = resolve));
    let holdNext = true;
    await page.route('**/trpc/*lavoro.page*', async (route) => {
      if (!holdNext) return route.continue();
      holdNext = false;
      const response = await route.fetch();
      fetched();
      await gate;
      await route.fulfill({ response });
    });

    // A second collection finishing makes the zone read the list again; that read is the held one.
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await staleRead;

    const archived = page.waitForResponse((r) => r.url().includes('lavoro.setFlag'));
    await page.getByRole('button', { name: 'Archivia Frontend Developer React' }).click();
    await archived;
    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();

    // Let the old answer through, then wait on a request made after it: by then the page has handled it.
    const stale = page.waitForResponse((r) => r.url().includes('lavoro.page'));
    release();
    await stale;
    await page.evaluate(() => fetch('/trpc/health').then(() => undefined));

    await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 1' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);

    // Undo so the next specs find the server as it was (6 to evaluate): wait for the write, not only the optimistic count.
    const undone = page.waitForResponse((r) => r.url().includes('lavoro.setFlag'));
    await page.locator('[data-toast]').getByRole('button', { name: 'Annulla' }).click();
    await undone;
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 0' })).toBeVisible();
  });

  test('optimistic rollback on forced mutation failure', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    // Hold setFlag in flight to verify the optimistic patch happens at once, then fail with 500 to verify rollback.
    let failRequest = () => {};
    const pending = new Promise<void>((resolve) => {
      failRequest = resolve;
    });
    await page.route('**/trpc/lavoro.setFlag*', async (route) => {
      await pending;
      await route.fulfill({ status: 500, json: { error: { message: 'Server explosion' } } });
    });

    try {
      const archiveBtn = page.getByRole('button', { name: 'Archivia Frontend Developer React' });
      await archiveBtn.click();

      // Row leaves immediately while the request is still in flight.
      await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();
      await expect(page.getByText('Frontend Developer React')).toHaveCount(0);

      failRequest();

      // Toast error appears and job rolls back into view.
      await expect(page.getByText('Operazione non riuscita')).toBeVisible();
      await expect(page.getByText('Frontend Developer React')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    } finally {
      failRequest();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });

  test('group archive with filter and confirmation', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    // Filter by Da remoto (3 jobs)
    await page.getByRole('button', { name: /Filtri/ }).click();
    await page.getByRole('button', { name: 'Da remoto (3)' }).click();
    await page.keyboard.press('Escape');

    // Group action button visible only with filter
    const groupBtn = page.getByRole('button', { name: 'Archivia queste 3' });
    await expect(groupBtn).toBeVisible();
    await groupBtn.click();

    // Confirmation dialog
    const confirmDialog = page.getByRole('dialog', { name: 'Confermi di voler archiviare 3 annunci?' });
    await expect(confirmDialog).toBeVisible();
    await confirmDialog.getByRole('button', { name: 'Conferma' }).click();
    await expect(confirmDialog).toHaveCount(0);

    // All 3 remote jobs archived
    await expect(page.getByRole('button', { name: 'Da valutare 3' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 3' })).toBeVisible();

    // Undo restores all 3
    const toast = page.locator('[data-toast]');
    await expect(toast).toContainText('3 annunci archiviati');
    await toast.getByRole('button', { name: 'Annulla' }).click();
    await expect(toast).toContainText('3 annunci ripristinati');
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Archiviate 0' })).toBeVisible();
  });

  test('the categories filter offers Stabile and leaves only its postings', async ({ page }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /Filtri/ }).click();
    await page.getByRole('button', { name: 'Stabile (1)' }).click();
    await expect(page).toHaveURL(/cats=Stabile/);
    await page.keyboard.press('Escape');

    await expect(page.getByRole('heading', { level: 4 })).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 4, name: 'Addetto sportello' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);
  });

  test('purge dialog with initial focus on Annulla, hold to confirm and permanent exclusion', async ({ page, pc }) => {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
    const lastRun = page.getByRole('button', { name: 'Ultima raccolta' });
    await expect(lastRun).toBeVisible();
    await lastRun.hover();
    await expect(page.getByRole('tooltip', { name: /Ultima raccolta: oggi/ })).toBeVisible();
    await page.mouse.move(0, 0);

    const rows: Array<{ key: string; title: string }> = (await (await pc.get('/trpc/lavoro.list')).json()).result.data
      .jobs;
    const job = rows.find((row) => row.title === 'Frontend Developer React');
    expect(job).toBeDefined();
    if (!job) throw new Error('Missing fixture posting');
    const added = await pc.post('/trpc/notes.add', {
      data: { text: 'Annuncio eliminato', about: { source: 'lavoro-postings', id: job.key, title: job.title } },
    });
    const note = (await added.json()).result.data;

    // Trash one job
    await page.getByRole('button', { name: 'Cestino Frontend Developer React' }).click();
    await expect(page.getByRole('button', { name: 'Eliminate 1' })).toBeVisible();

    // Navigate to Eliminate
    await page.getByRole('button', { name: 'Eliminate 1' }).click();
    await expect(page.getByText('Frontend Developer React')).toBeVisible();

    // Click Elimina definitivamente
    await page.getByRole('button', { name: 'Elimina definitivamente Frontend Developer React' }).click();

    // Purge confirmation dialog opens
    const purgeDialog = page.getByRole('dialog', { name: 'Elimina definitivamente' });
    await expect(purgeDialog).toBeVisible();

    // Acceptance criterion: initial focus on Annulla
    const annullaBtn = purgeDialog.getByRole('button', { name: 'Annulla' });
    await expect(annullaBtn).toBeFocused();

    // Hold the hold-to-confirm button
    const holdBtn = purgeDialog.getByRole('button', { name: /Elimina definitivamente/ });
    const box = await holdBtn.boundingBox();
    expect(box).toBeTruthy();
    if (box) {
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(1400);
      await page.mouse.up();
    }

    // Dialog closes and job is gone from Eliminate
    await expect(purgeDialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Eliminate 0' })).toBeVisible();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);

    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'notes', size: 'wide', x: 0, y: 0 }] },
    });
    await page.goto('/desk');
    const noteCard = page
      .getByRole('region', { name: 'Post-it', exact: true })
      .locator('li')
      .filter({ hasText: 'Annuncio eliminato' });
    await expect(noteCard.getByText('Frontend Developer React')).toBeVisible();
    await expect(noteCard.getByRole('link')).toHaveCount(0);
    await pc.post('/trpc/notes.remove', { data: { id: note.id } });
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
    await page.goto('/desk/ricerca');

    // Another collection does NOT re-import the purged job
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await page.getByRole('button', { name: 'Da valutare 5' }).click();
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);
  });
});

test.describe('Ricerca lavoro zone tabs', () => {
  test('the first row under the tabs keeps the same top, height and control sizes in the three tabs', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    const rows = [];
    for (const tab of ['annunci', 'candidature', 'regole']) {
      await page.goto(`/desk/ricerca?tab=${tab}`);
      const row = page.locator('[data-surface-band] .justify-between').first();
      await expect(row.getByRole('button').first()).toBeVisible();
      rows.push(
        await row.evaluate((element) => {
          const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
          const rem = (px: number) => Math.round((px / root) * 100) / 100;
          const heights = (selector: string) => [
            ...new Set([...element.querySelectorAll(selector)].map((c) => rem(c.getBoundingClientRect().height))),
          ];
          const box = element.getBoundingClientRect();
          return {
            top: rem(box.top),
            height: rem(box.height),
            groups: heights('[role="toolbar"]'),
            pills: heights('button:not([role="toolbar"] button):not([aria-label="Cancella ricerca"])'),
          };
        }),
      );
    }
    for (const row of rows) {
      expect({ top: row.top, height: row.height, groups: row.groups }).toEqual({
        top: rows[0].top,
        height: rows[0].height,
        groups: [rows[0].height],
      });
      // 2.75rem is --spacing-touch, the size of every bar control.
      expect([[], [2.75]]).toContainEqual(row.pills);
    }
    await page.goto('/desk/ricerca');
    const search = page.getByRole('searchbox', { name: 'Cerca annunci' });
    await expect(search).toBeVisible();
    const field = await search.evaluate(
      (input) =>
        input.parentElement!.getBoundingClientRect().height /
        parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(field).toBeCloseTo(2.75, 1);
  });
});
