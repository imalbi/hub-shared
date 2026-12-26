import { pickDay } from '../../../apps/e2e/tests/day-field.ts';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { z } from '../../../apps/server/src/core/module.ts';
import { collect, holdButton, pickStatus } from './support.ts';

/** The seeded application in interview, opened in the desk detail. */
async function openPrincipal(page: Page) {
  await page.goto('/desk/ricerca?tab=candidature&candidature=all');
  await page.getByRole('heading', { name: 'Principal Engineer' }).click();
  const dialog = page.locator('dialog[open]').first();
  await expect(dialog.getByText('Dettagli candidatura')).toBeVisible();
  return dialog;
}

test.describe('Ricerca lavoro zone (read-only)', () => {
  test('Candidature tab, counts, 21-day auto expiry, and imported job without links', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('heading', { level: 1, name: 'Ricerca lavoro' })).toBeVisible();

    // The phases cover the initial seed.
    await expect(page.getByRole('button', { name: 'In attesa 0' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: 'In colloquio 1' })).toBeVisible();
    await page.getByRole('button', { name: 'In colloquio 1' }).click();
    await expect(page.getByRole('button', { name: 'Chiuse 2' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tutte 3' })).toBeVisible();

    // 2. Active application has interview badge and does not expire
    await expect(page.getByText('Principal Engineer')).toBeVisible();
    await expect(page.getByText('Colloquio tecnico')).toBeVisible();
    await expect(page.getByText('Lead Architect')).toHaveCount(0);

    // 3. 21-day auto-expiry: old pending application shows Scaduta under Chiuse
    await page.getByRole('button', { name: 'Chiuse 2' }).click();
    await expect(page.getByText('Lead Architect')).toBeVisible();
    await expect(page.getByText('Scaduta').first()).toBeVisible();
    await expect(page.getByText('(>21 gg)')).toBeVisible();
    await expect(page.getByText('Staff Developer')).toBeVisible();
    await expect(page.getByText('Rifiutata').first()).toBeVisible();

    // 4. Imported posting without link has no "Apri sul sito originale"
    await page.getByText('Lead Architect').first().click();
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByText('Dettagli candidatura')).toBeVisible();
    await expect(detailDialog.getByRole('link', { name: 'Apri sul sito originale' })).toHaveCount(0);
    await detailDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });

  test('status filter narrows the list while segment counts remain totals', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('button', { name: 'Tutte 3' })).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('button', { name: 'Senza mail' })).toHaveCount(0);

    const pick = async (label: string) => {
      await page.getByRole('button', { name: /^Stato:/ }).click();
      await page.getByRole('option', { name: label, exact: true }).click();
    };
    // The 21-day rule still applies; badges stay at their unfiltered totals.
    await pick('Scaduta');
    await expect(page).toHaveURL(/status=expired/);
    await expect(page.getByRole('button', { name: 'Tutte 3' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'In attesa 0' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Chiuse 2' })).toBeVisible();
    await page.getByRole('button', { name: 'Tutte 3' }).click();
    await expect(page.getByText('Lead Architect')).toBeVisible();
    await expect(page.getByText('Staff Developer')).toHaveCount(0);
    await expect(page.getByRole('status', { name: '1 candidature' })).toBeVisible();

    await pick('Colloqui');
    await expect(page.getByRole('button', { name: 'In colloquio 1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Chiuse 2' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tutte 3' })).toBeVisible();
    await expect(page.getByText('Principal Engineer')).toBeVisible();
    await expect(page.getByText('Lead Architect')).toHaveCount(0);
    await pick('Rifiutata');
    await expect(page.getByText('Staff Developer')).toBeVisible();
    await pick('Tutti gli stati');
    await expect(page.getByRole('button', { name: 'Tutte 3' })).toBeVisible();
  });

  test('Chiuse with Colloqui includes prior interviews and excludes applications without interviews', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.route('**/trpc/*lavoro.applications*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        const jobs = reply.result?.data?.jobs;
        if (!Array.isArray(jobs)) continue;
        for (const job of jobs) {
          if (job.key === 'fake-rejected-key')
            job.application.interviews = [
              { id: 900, label: 'Colloquio precedente', scheduledAt: Date.now() - 86400000 },
            ];
        }
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=candidature&candidature=closed&status=interviewing');
    await expect(page.getByText('Staff Developer')).toBeVisible();
    await expect(page.getByText('Lead Architect')).toHaveCount(0);
    await expect(page.getByText('Principal Engineer')).toHaveCount(0);
    await expect(page.getByRole('status', { name: '1 candidature' })).toBeVisible();
    for (const name of ['In attesa 0', 'In colloquio 1', 'Chiuse 2', 'Tutte 3'])
      await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
  });

  test('Statistiche lists the Possibilità rows, an old stored verdict counted through the mapping', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    // The list is rewritten in the browser: one posting per value, so the rows do not depend on other specs.
    await page.route('**/trpc/*lavoro.statsRows*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        const jobs = reply.result?.data?.rows;
        if (!Array.isArray(jobs) || jobs.length === 0) continue;
        const possibilities = ['alta', 'media', 'bassa', 'fuori'];
        reply.result.data.rows = [
          ...jobs,
          ...possibilities.map((possibility, i) => ({
            ...jobs[0],
            key: `stats-fixture-${i}`,
            application: null,
            opinion: { verdict: possibility, possibility, codes: [], unverified: [], outdated: false },
          })),
        ];
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=statistiche');
    const table = page.getByRole('table', { name: 'Parere e esiti' });
    await expect(table).toBeVisible({ timeout: 10000 });
    for (const name of ['Possibilità alta', 'Possibilità media', 'Possibilità bassa', 'Fuori dai vincoli'])
      await expect(table.getByRole('rowheader', { name })).toBeVisible();
  });

  test('Statistiche tab shows the numbers, by source and by verdict', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/desk/ricerca?tab=statistiche');
    const numbers = page.getByRole('term').first();
    await expect(numbers).toBeVisible({ timeout: 10000 });
    const value = (label: string) =>
      page.getByRole('term').filter({ hasText: label }).locator('xpath=following-sibling::*[1]');
    await expect(value('Inviate')).toContainText('3');
    // Staff Developer (rejected) and Principal Engineer (interview) answered; Lead Architect expired unanswered.
    await expect(value('Risposte')).toContainText('2');
    await expect(value('Colloqui')).toContainText('1');
    await expect(value('Offerte')).toContainText('0');
    await expect(value('Rifiuti')).toContainText('1');
    await expect(value('Ghosting')).toContainText('1');
    await expect(page.getByText('0 di cui dopo un colloquio')).toBeVisible();
    await expect(page.getByText(/Le mail collegate non contano come risposta/)).toBeVisible();
    await expect(page.getByRole('table', { name: 'Per fonte' })).toBeVisible();
  });

  for (const [name, data, shown] of [
    ['shows the first response under the numbers', { medianDays: 6.375, count: 8 }, 'dopo 6 giorni'],
    ['hides the row when no application has an answer', null, null],
  ] as const) {
    test(`Statistiche ${name}`, async ({ page }) => {
      // The client batches procedures: keep the real answers and swap only this one.
      await page.route('**/trpc/**lavoro.links.firstResponse**', async (route) => {
        const paths = new URL(route.request().url()).pathname.replace('/trpc/', '').split(',');
        const real = await (await route.fetch()).json();
        const batch = Array.isArray(real) ? real : [real];
        batch[paths.indexOf('lavoro.links.firstResponse')] = { result: { data } };
        await route.fulfill({ json: Array.isArray(real) ? batch : batch[0] });
      });
      await page.setViewportSize({ width: 3840, height: 2160 });
      // The swapped answer must have landed: "no row" is true before it too, and the test would end mid-route.
      const answered = page.waitForResponse((response) => response.url().includes('lavoro.links.firstResponse'));
      await page.goto('/desk/ricerca?tab=statistiche');
      await answered;
      await expect(page.getByRole('term').first()).toBeVisible({ timeout: 10000 });
      if (shown === null) {
        await expect(page.getByText('Prima risposta')).toHaveCount(0);
        return;
      }
      await expect(page.getByText('Prima risposta')).toBeVisible();
      await expect(page.getByText(shown)).toBeVisible();
      await expect(page.getByText(`a metà delle ${data.count} candidature`)).toBeVisible();
    });
  }

  test('Statistiche empty state uses the chart scene when no application has been sent', async ({ page }) => {
    await page.route('**/trpc/*lavoro.statsRows*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        const jobs = reply.result?.data?.rows;
        if (!Array.isArray(jobs)) continue;
        reply.result.data.rows = jobs.map((job: { application?: unknown }) => ({ ...job, application: null }));
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=statistiche');
    await expect(page.getByRole('heading', { name: 'Nessuna candidatura inviata' })).toBeVisible({ timeout: 10000 });
    await expect(page.locator('[data-empty-scene="chart"]')).toBeVisible();
  });

  test('application panel autosave (immediate status, debounced notes) and interview with Enter', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=annunci');
    const applyBtn = page.getByRole('button', { name: 'Candidato Senior Frontend Architect' });
    if (!(await applyBtn.isVisible())) {
      await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
      await expect(page.getByRole('button', { name: /Da valutare/ })).toBeVisible({ timeout: 10000 });
    }
    await expect(applyBtn).toBeVisible();
    await applyBtn.click();

    // 2. Navigate to Candidature tab
    await page.getByRole('tab', { name: 'Candidature' }).click();
    await expect(page).toHaveURL(/tab=candidature/);
    await page.getByRole('button', { name: /Tutte/ }).click();
    await expect(
      page.getByRole('tabpanel', { name: 'Candidature' }).getByRole('heading', { name: 'Senior Frontend Architect' }),
    ).toBeVisible();

    // 3. Open detail and verify ApplicationPanel
    await page
      .getByRole('tabpanel', { name: 'Candidature' })
      .getByRole('heading', { name: 'Senior Frontend Architect' })
      .click();
    const dialog = page.locator('dialog[open]').first();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Dettagli candidatura')).toBeVisible();

    // Immediate status autosave
    await pickStatus(dialog, 'Offerta');

    // Debounced notes autosave (type and wait > 700ms)
    const notesInput = dialog.locator('#app-notes');
    await notesInput.fill('Offerta ricevuta 50k full remote');
    await page.waitForTimeout(800);

    // Reload and check persistence
    await page.reload();
    await expect(
      page.getByRole('tabpanel', { name: 'Candidature' }).getByRole('heading', { name: 'Senior Frontend Architect' }),
    ).toBeVisible();
    await expect(page.getByText('Offerta').first()).toBeVisible();

    const reloadedDialog = page.locator('dialog[open]').first();
    await expect(reloadedDialog).toBeVisible();
    const reloadedStatus = reloadedDialog.getByRole('button', { name: /^Stato candidatura:/ });
    await expect(reloadedStatus).toHaveAccessibleName('Stato candidatura: Offerta');
    await expect(reloadedDialog.locator('#app-notes')).toHaveValue('Offerta ricevuta 50k full remote');

    // 4. Change status back to In attesa, then add interview with Enter
    await pickStatus(reloadedDialog, 'In attesa');

    // The interview day: picked, and Escape closes only the picker.
    const day = reloadedDialog.getByRole('button', { name: 'Data: ' });
    await day.click();
    const typed = reloadedDialog.getByRole('textbox', { name: 'Oppure scrivi un giorno' });
    await typed.press('Escape');
    await expect(typed).toHaveCount(0);
    await expect(reloadedDialog).toBeVisible();
    await pickDay(reloadedDialog, 'Data', '2027-03-09');
    await expect(day).toHaveAccessibleName('Data: martedì 9 marzo');

    // Add interview via Enter key
    const interviewInput = reloadedDialog.getByRole('textbox', { name: 'Colloqui' });
    await interviewInput.fill('Colloquio con VP Engineering');
    await interviewInput.press('Enter');

    // Interview row appears and status badge auto-advances to Colloqui
    await expect(reloadedDialog.getByText('Colloquio con VP Engineering')).toBeVisible();
    await expect(reloadedStatus).toHaveAccessibleName('Stato candidatura: Colloqui');
    await expect(reloadedDialog.getByText('2027-03-09').first()).toBeVisible();

    // The closing day of a closed application is saved too.
    await pickStatus(reloadedDialog, 'Rifiutata');
    const closed = reloadedDialog.getByRole('button', { name: 'Data chiusura: ' });
    await pickDay(reloadedDialog, 'Data chiusura', '2027-02-02');
    await expect(closed).toHaveAccessibleName('Data chiusura: martedì 2 febbraio');
    // The panel exists only in the desk layout: the phone detail has no application panel.
    const desk = page.viewportSize() ?? { width: 1920, height: 1080 };
    await page.setViewportSize({ width: 3840, height: 2160 });
    for (const [name, trigger] of [
      ['closed', closed],
      ['interview', day],
    ] as const) {
      await trigger.click();
      await expect(typed.locator('xpath=../..')).toBeInViewport({ ratio: 0.99 });
      await expect(trigger).toBeInViewport({ ratio: 0.99 });
      const dir = process.env.HUB_E2E_SHOTS;
      if (dir) await page.screenshot({ path: `${dir}/lavoro-${name}-3840.png` });
      await trigger.click();
    }
    await page.setViewportSize(desk);
    await page.reload();
    await expect(closed).toHaveAccessibleName('Data chiusura: martedì 2 febbraio');
    await pickStatus(reloadedDialog, 'Colloqui');

    // Deleting it takes the hold: a tap removes nothing, a held press does.
    const remove = reloadedDialog.getByRole('button', {
      name: 'Tieni premuto per eliminare il colloquio: Colloquio con VP Engineering',
    });
    await remove.click();
    await expect(reloadedDialog.getByText('Colloquio con VP Engineering')).toBeVisible();
    await holdButton(page, remove);
    await expect(reloadedDialog.getByText('Colloquio con VP Engineering')).toHaveCount(0);

    await reloadedDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  });

  test('a status save that ends late keeps the note saved meanwhile', async ({ page }) => {
    const dialog = await openPrincipal(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/trpc/lavoro.setApplication*', async (route) => {
      if (!route.request().postData()?.includes('"status"')) return route.continue();
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    // The status request has to leave alone: a note typed at once would share its batch.
    const sent = page.waitForRequest((request) => request.postData()?.includes('"status"') === true);
    await pickStatus(dialog, 'Offerta');
    await sent;
    const notes = dialog.locator('#app-notes');
    const saved = page.waitForResponse((response) => response.request().postData()?.includes('"notes"') === true);
    await notes.fill('Richiamare la settimana prossima');
    await notes.blur();
    await saved;
    // The note's own patch has run once the draft is gone and the field reads the posting.
    await page.waitForTimeout(300);
    const late = page.waitForResponse((response) => response.request().postData()?.includes('"status"') === true);
    release();
    await late;
    await page.waitForTimeout(300);
    await expect(notes).toHaveValue('Richiamare la settimana prossima');
  });

  test('Enter pressed twice on a new interview adds it once', async ({ page }) => {
    const dialog = await openPrincipal(page);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let calls = 0;
    await page.route('**/trpc/lavoro.addInterview*', async (route) => {
      calls += 1;
      await held;
      await route.continue();
    });
    const input = dialog.getByRole('textbox', { name: 'Colloqui' });
    await input.fill('Colloquio finale');
    await input.press('Enter');
    await input.press('Enter');
    // A second request would be on its way by now.
    await page.waitForTimeout(500);
    release();
    await expect(dialog.getByText('Colloquio finale', { exact: true })).toBeVisible();
    await page.waitForTimeout(300);
    await expect(dialog.getByText('Colloquio finale', { exact: true })).toHaveCount(1);
    expect(calls).toBe(1);
  });

  test('Timeline keeps fixed columns and a common day scale across different titles', async ({ page }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    const now = Date.UTC(2026, 10, 28, 12);
    await page.clock.setFixedTime(now);
    const titles = ['Principal Engineer for Distributed Platforms and Infrastructure Operations', 'Developer'];
    await page.route('**/trpc/*lavoro.applications*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        const jobs = reply.result?.data?.jobs;
        if (!Array.isArray(jobs)) continue;
        const template = jobs.find((job) => job.application);
        expect(template).toBeTruthy();
        reply.result.data.jobs = titles.map((title, index) => ({
          ...template,
          key: `timeline-width-${index}`,
          company: index === 0 ? 'Distributed Platforms Engineering Company' : 'Example',
          title,
          application: {
            ...template.application,
            appliedAt: now - (20 - index) * 86400000,
            closedAt: null,
            status: 'pending',
            interviews: [],
          },
        }));
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await page.getByRole('button', { name: 'Cronologia' }).click();
    for (const compact of [false, true]) {
      if (compact) await page.getByRole('button', { name: 'Normale', exact: true }).click();
      const dimensions = [];
      for (const title of titles) {
        const label = page.getByText(title, { exact: true });
        await expect(label).toBeVisible();
        dimensions.push(
          await label.locator('../..').evaluate((row) => {
            const [left, track, right] = row.children;
            const bar = track?.children[1];
            if (!left || !track || !right || !bar) throw new Error('Missing timeline columns');
            return {
              left: left.getBoundingClientRect().width,
              right: right.getBoundingClientRect().width,
              origin: track.getBoundingClientRect().x,
              track: track.getBoundingClientRect().width,
              bar: bar.getBoundingClientRect().width,
              rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
            };
          }),
        );
      }
      const [long, short] = dimensions;
      expect(long).toBeDefined();
      expect(short).toBeDefined();
      if (!long || !short) throw new Error('Missing timeline rows');
      expect(long.bar).toBeGreaterThan(short.bar);
      expect(long.bar / short.bar).toBeCloseTo(20 / 19, 2);
      for (const difference of [
        long.left - short.left,
        long.right - short.right,
        long.origin - short.origin,
        long.track - short.track,
      ])
        expect(Math.abs(difference)).toBeLessThanOrEqual(0.1);
      if (!compact)
        expect(
          await page
            .getByText(titles[0] ?? '', { exact: true })
            .evaluate((label) => label.scrollWidth > label.clientWidth),
        ).toBe(true);
      expect(long.left).toBeCloseTo(21 * long.rem, 1);
      expect(long.right).toBeCloseTo(4.375 * long.rem, 1);
      await expect(page.getByText('20 gg', { exact: true })).toBeVisible();
      await expect(page.getByText('19 gg', { exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
  });

  test('Timeline view and unapply with confirmation', async ({ page }) => {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('button', { name: /In colloquio/ })).toBeVisible({ timeout: 10000 });

    // 1. Switch to Timeline view
    await page.getByRole('button', { name: 'Cronologia' }).click();
    await expect(page.getByText('candidature nel periodo')).toBeVisible();
    await expect(page.getByText('Principal Engineer')).toBeVisible();

    // Clicking timeline row opens detail
    await page.getByText('Principal Engineer').first().click();
    await expect(page).toHaveURL(/job=fake-interview-key/);
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog).toBeVisible();
    await detailDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    // 2. Unapply with confirmation on Senior Frontend Architect
    await page.getByRole('button', { name: 'Schede' }).click();
    const architectHeading = page
      .getByRole('tabpanel', { name: 'Candidature' })
      .getByRole('heading', { name: 'Senior Frontend Architect' });
    if (!(await architectHeading.isVisible())) {
      await page.getByRole('tab', { name: 'Annunci' }).click();
      const applyBtn = page.getByRole('button', { name: 'Candidato Senior Frontend Architect' });
      if (!(await applyBtn.isVisible())) {
        await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
        await expect(page.getByRole('button', { name: /Da valutare/ })).toBeVisible({ timeout: 10000 });
      }
      await applyBtn.click();
      await page.getByRole('tab', { name: 'Candidature' }).click();
    }

    await architectHeading.click();
    const dialog = page.locator('dialog[open]').first();
    await expect(dialog).toBeVisible();

    // Click Unapply (× / Rimuovi candidatura)
    await dialog.getByRole('button', { name: 'Rimuovi candidatura' }).click();
    const confirmDialog = page.getByRole('dialog', { name: 'Rimuovi candidatura' });
    await expect(confirmDialog).toBeVisible();

    // Cancel does not remove
    await confirmDialog.getByRole('button', { name: 'Annulla' }).click();
    await expect(confirmDialog).toHaveCount(0);
    await expect(dialog.getByText('Dettagli candidatura')).toBeVisible();

    // Confirm unapply removes application
    await dialog.getByRole('button', { name: 'Rimuovi candidatura' }).click();
    await expect(confirmDialog).toBeVisible();
    await holdButton(page, confirmDialog.getByRole('button', { name: 'Tieni premuto per rimuovere la candidatura' }));
    await expect(confirmDialog).toHaveCount(0);

    // Close detail dialog
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    // Job returned to Annunci
    await page.getByRole('tab', { name: 'Annunci' }).click();
    await expect(
      page.getByRole('tabpanel', { name: 'Annunci' }).getByRole('heading', { name: 'Senior Frontend Architect' }),
    ).toBeVisible();
  });

  test('rule suggestions that shrink while the list is open keep the page alive on Enter', async ({ page }) => {
    const info = (company: string[]) => ({ matches: {}, suggestions: { company, site: [], location: [] } });
    const answers = { 'lavoro.rulesInfo': info(['Zeta Uno', 'Zeta Due', 'Zeta Tre']) };
    await answerQueries(page, answers);
    await page.goto('/desk/ricerca');
    await page.getByRole('tab', { name: /Regole/ }).click();
    const value = page.getByRole('combobox', { name: 'Valore' });
    await value.fill('Zeta');
    const options = page.getByRole('listbox', { name: 'Suggerimenti' }).getByRole('option');
    await expect(options).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) await value.press('ArrowDown');
    await expect(options.nth(2)).toHaveAttribute('aria-selected', 'true');

    answers['lavoro.rulesInfo'] = info(['Zeta Uno']);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange', { bubbles: true })));
    await expect(options).toHaveCount(1);
    await value.press('Enter');
    await expect(value).toHaveValue('Zeta');
    await value.press('ArrowDown');
    await value.press('Enter');
    await expect(value).toHaveValue('Zeta Uno');
  });

  test('Regole tab, create rule with live preview, blacklisting and undo', async ({ page }) => {
    await collect(page);
    await page.goto('/desk/ricerca');

    // 1. Regole tab appears after Candidature with rule count
    const regoleTab = page.getByRole('tab', { name: /Regole/ });
    await expect(regoleTab).toBeVisible();

    // 2. Open Regole tab
    await regoleTab.click();
    await expect(page.getByRole('heading', { level: 2, name: 'Nuova regola' })).toBeVisible();
    const ruleSearch = page.getByRole('searchbox', { name: 'Cerca regole...' });
    await ruleSearch.fill('nessuna regola corrispondente');
    await expect(
      page.getByRole('heading', { name: 'Nessuna regola trovata per i criteri specificati.' }),
    ).toBeVisible();
    await ruleSearch.clear();

    // 3. Fill form to exclude Beta Systems
    const valueInput = page.getByRole('combobox', { name: 'Valore' });
    await valueInput.fill('nessuna azienda corrispondente');
    await expect(page.getByRole('heading', { name: 'Nessun annuncio corrisponde attualmente.' })).toBeVisible();
    await valueInput.fill('Beta');
    const suggestions = page.getByRole('listbox', { name: 'Suggerimenti' });
    await expect(suggestions.getByRole('option')).toHaveCount(1);
    await valueInput.press('ArrowDown');
    await valueInput.press('Enter');
    await expect(valueInput).toHaveValue('Beta Systems');
    await expect(suggestions).toHaveCount(0);
    await expect(page.locator('datalist')).toHaveCount(0);

    // Live preview shows matching count and preview card
    await expect(page.getByText(/Anteprima annunci corrispondenti/)).toBeVisible();
    const previewBtn = page.getByRole('button', { name: /Web Developer Junior/ });
    await expect(previewBtn).toBeVisible();

    // Clicking preview opens detail
    await previewBtn.click();
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog).toBeVisible();
    await expect(detailDialog.getByText('Web Developer Junior')).toBeVisible();
    await detailDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();

    // Save rule
    await page.getByRole('button', { name: 'Salva regola' }).click();
    await expect(page.getByText('Regola creata')).toBeVisible();

    // Switch back to Annunci tab: Beta Systems is now in Esclusi
    await page.getByRole('tab', { name: 'Annunci' }).click();
    await page.getByRole('button', { name: /Esclusi/ }).click();
    await expect(page.getByText('Web Developer Junior')).toBeVisible();

    // Undo from toast restores it
    const undoBtn = page.getByRole('button', { name: 'Annulla' });
    if (await undoBtn.isVisible()) {
      await undoBtn.click();
      await page.getByRole('button', { name: /Da valutare/ }).click();
      await expect(page.getByText('Web Developer Junior')).toBeVisible();
    }
  });

  test('Vedi button filters Esclusi segment by rule ID', async ({ page }) => {
    await collect(page);
    await page.goto('/desk/ricerca');

    // Go to Regole tab
    await page.getByRole('tab', { name: /Regole/ }).click();

    // Click Vedi on Zeta Mobile rule
    const vediBtn = page.getByRole('button', { name: /Vedi/ }).first();
    await expect(vediBtn).toBeVisible();
    await vediBtn.click();

    // Navigates to Esclusi filtered by that rule
    await expect(page).toHaveURL(/segment=blacklisted/);
    await expect(page).toHaveURL(/rule=/);
    await expect(page.getByText('React Native Developer')).toBeVisible();
    // Negative check: Acme Corp not in this filtered list
    await expect(page.getByText('Frontend Developer React')).toHaveCount(0);

    // Filter chip is visible
    const ruleChip = page.getByRole('button', { name: /Rimuovi Regola/ });
    await expect(ruleChip).toBeVisible();
    await ruleChip.click();
    await expect(page).not.toHaveURL(/rule=/);
  });

  test('a long rule value and note wrap in full at 1280 and 3840 and Modifica and Elimina carry their names', async ({
    page,
  }) => {
    const long = `${'Very long company name '.repeat(4)}s.r.l.`.slice(0, 80).padEnd(80, 'x');
    expect(long).toHaveLength(80);
    await page.goto('/desk/ricerca');
    await page.getByRole('tab', { name: /Regole/ }).click();
    await page.getByLabel('Valore').fill(long);
    await page.getByLabel('Nota (opzionale)').fill(`Note for ${long}`);
    await page.getByRole('button', { name: 'Salva regola' }).click();
    const edit = page.getByRole('button', { name: `Modifica regola ${long}` });
    const remove = page.getByRole('button', { name: `Elimina regola ${long}` });
    await expect(edit).toHaveText('Modifica');
    await expect(remove).toHaveText('Elimina');
    for (const width of [1280, 3840]) {
      await page.setViewportSize({ width, height: 2160 });
      const value = page.getByText(long, { exact: true });
      await expect(value).toBeVisible();
      const note = page.getByText(`Note for ${long} · `);
      await expect(note).toBeVisible();
      for (const text of [value, note]) {
        expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      }
    }
  });

  test('the segment, view switch and card action use Italian names', async ({ page }) => {
    await collect(page);
    await page.goto('/desk/ricerca');
    await expect(page.getByRole('button', { name: 'Esclusi 1' })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Candidato / }).first()).toBeVisible();
    await page.getByRole('tab', { name: 'Candidature' }).click();
    await expect(page.getByRole('button', { name: 'Schede' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cronologia' })).toBeVisible();
    for (const old of ['Blacklisted', 'Card', 'Apply', 'Timeline']) {
      await expect(page.getByText(old, { exact: true })).toHaveCount(0);
      await expect(page.getByRole('button', { name: new RegExp(`^${old}\\b`) })).toHaveCount(0);
    }
  });

  test('Statistiche names sources and opinions, and the posting title sits one step above the company line', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk/ricerca?tab=statistiche');
    await expect(page.getByRole('term').first()).toBeVisible({ timeout: 10000 });
    for (const name of ["Sito dell'azienda", 'Agenzia', 'LinkedIn']) {
      await expect(page.getByRole('rowheader', { name })).toBeVisible();
    }
    for (const raw of ['sito', 'agenzia', 'linkedin']) {
      await expect(page.getByRole('rowheader', { name: raw, exact: true })).toHaveCount(0);
    }
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.locator('[data-posting-key]').first()).toBeVisible({ timeout: 10000 });
    const rem = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
    const card = page.locator('[data-posting-key]').first();
    await expect(card.getByRole('heading')).toHaveCSS('font-size', `${rem}px`);
    await expect(card.locator('span.text-caption').filter({ hasText: '•' })).toHaveCSS('font-size', `${rem * 0.75}px`);
  });

  test('create, edit, disable and delete rule with confirmation and undo', async ({ page, pc }) => {
    try {
      await page.goto('/desk/ricerca');
      await page.getByRole('tab', { name: /Regole/ }).click();

      // Create a new rule for Delta Solutions
      await page.getByLabel('Valore').fill('Delta Solutions');
      await page.getByRole('button', { name: 'Salva regola' }).click();
      await expect(page.getByText('Regola creata')).toBeVisible();

      // Edit rule note
      await page.getByRole('button', { name: /Modifica regola Delta Solutions/ }).click();
      await page.getByLabel('Nota (opzionale)').fill('Nota aggiornata Delta');
      await page.getByRole('button', { name: 'Salva regola' }).click();
      await expect(page.getByText('Regola aggiornata')).toBeVisible();
      await expect(page.getByText(/Nota aggiornata Delta/)).toBeVisible();

      // Find the switch for Delta Solutions
      const deltaSwitch = page.getByRole('switch', { name: /Delta Solutions/ });
      await expect(deltaSwitch).toBeVisible();
      await expect(deltaSwitch).toHaveAttribute('aria-checked', 'true');

      // Toggle switch off
      await deltaSwitch.click();
      await expect(deltaSwitch).toHaveAttribute('aria-checked', 'false');

      // Deleting rule asks for confirmation
      const deleteBtn = page.getByRole('button', { name: /Elimina regola Delta Solutions/ });
      await deleteBtn.click();
      const confirmModal = page.locator('dialog[open]').first();
      await expect(confirmModal.getByText(/Sei sicuro di voler eliminare la regola/)).toBeVisible();

      // Confirm deletion
      await holdButton(page, confirmModal.getByRole('button', { name: 'Tieni premuto per eliminare la regola' }));
      await expect(page.getByText('Regola eliminata')).toBeVisible();

      // Undo deletion restores rule
      const undoBtn = page.getByRole('button', { name: 'Annulla' });
      await expect(undoBtn).toBeVisible();
      await undoBtn.click();
      await expect(page.getByRole('switch', { name: /Delta Solutions/ })).toBeVisible();
    } finally {
      const list = await (await pc.get('/trpc/lavoro.list')).json();
      for (const rule of list.result.data.rules) {
        if (rule.value === 'Delta Solutions') {
          await pc.post('/trpc/lavoro.rules.delete', { data: { id: rule.id, confirmed: true } });
        }
      }
    }
  });

  test('detail Blacklist menu and Includi di nuovo', async ({ page }) => {
    await collect(page);
    await page.goto('/desk/ricerca');

    // Open detail for Frontend Engineer Vue
    await page.getByText('Frontend Engineer Vue').click();
    const dialog = page.locator('dialog[open]').first();
    await expect(dialog).toBeVisible();

    // Open Blacklist menu
    const blacklistMenuBtn = dialog.getByRole('button', { name: 'Blacklist' });
    await expect(blacklistMenuBtn).toBeVisible();
    await blacklistMenuBtn.click();

    // Menu options visible
    await expect(dialog.getByRole('button', { name: "Escludi l'azienda", exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Escludi questo annuncio' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Regola personalizzata' })).toBeVisible();

    // Click Escludi questo annuncio
    await page.getByRole('button', { name: 'Escludi questo annuncio' }).click();
    await expect(page.getByText(/Annuncio escluso/)).toBeVisible();

    // Close detail dialog
    await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();

    // Post leaves Da valutare and enters Esclusi
    await page.getByRole('button', { name: /Esclusi/ }).click();
    await expect(page.getByText('Frontend Engineer Vue')).toBeVisible();

    // Open detail from Esclusi
    await page.getByText('Frontend Engineer Vue').click();
    const blDialog = page.locator('dialog[open]').first();

    // "Includi di nuovo" button appears
    const includeAgainBtn = blDialog.getByRole('button', { name: 'Includi di nuovo' });
    await expect(includeAgainBtn).toBeVisible();
    await includeAgainBtn.click();
    await expect(page.getByText('Annuncio ripristinato in Da valutare')).toBeVisible();

    await blDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();

    // Reload page: stays in Da valutare
    await page.reload();
    await page.getByRole('button', { name: /Da valutare/ }).click();
    await expect(page.getByText('Frontend Engineer Vue')).toBeVisible();
  });

  test('import from link and duplicate conflict handling', async ({ page }) => {
    await page.goto('/desk/ricerca');

    // Open Import dialog
    await page.getByRole('button', { name: 'Altre azioni di raccolta' }).click();
    await page.getByRole('menuitem', { name: 'Importa da link' }).click();

    const importDialog = page.locator('dialog[open]').first();
    await expect(importDialog.getByText('Importa annuncio da link')).toBeVisible();

    // Fill fixture URL and click Read
    const urlInput = importDialog.getByLabel('URL annuncio');
    await urlInput.fill('https://example.com/fixture-job');
    await importDialog.getByRole('button', { name: 'Leggi pagina' }).click();

    // Form fields are populated
    const titleInput = importDialog.getByLabel('Titolo');
    await expect(titleInput).toHaveValue('Fixture React Dev');
    await expect(importDialog.getByLabel('Azienda')).toHaveValue('TechCorp');

    // Fields remain editable
    await titleInput.fill('Custom React Dev');

    // Save imported posting
    await importDialog.getByRole('button', { name: 'Salva annuncio' }).click();
    await expect(page.getByText('Annuncio importato con successo')).toBeVisible();

    // The saved posting opens; closing it leaves it in Da valutare
    const imported = page.locator('dialog[open]').first();
    await expect(imported.getByText('Custom React Dev').first()).toBeVisible();
    await imported.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(page.locator('dialog[open]')).toHaveCount(0);

    await expect(page.getByText('Custom React Dev')).toBeVisible();

    // Duplicate import attempt
    await page.getByRole('button', { name: 'Altre azioni di raccolta' }).click();
    await page.getByRole('menuitem', { name: 'Importa da link' }).click();
    const dupDialog = page.locator('dialog[open]').first();
    await dupDialog.getByLabel('URL annuncio').fill('https://example.com/fixture-job');
    await dupDialog.getByRole('button', { name: 'Leggi pagina' }).click();
    await expect(dupDialog.getByLabel('Titolo')).toHaveValue('Fixture React Dev');
    await dupDialog.getByRole('button', { name: 'Salva annuncio' }).click();

    // Shows conflict and link to existing job
    await expect(dupDialog.getByText('Questo annuncio è già presente:')).toBeVisible();
    const openExistingBtn = dupDialog.getByRole('button', { name: 'Apri annuncio esistente' });
    await expect(openExistingBtn).toBeVisible();

    // Clicking it navigates to existing job detail
    await openExistingBtn.click();
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog.getByText('Custom React Dev')).toBeVisible();
    await detailDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('edit posting from detail persists title and score after reload', async ({ page }) => {
    await collect(page);
    await page.goto('/desk/ricerca?sort=score');

    // Open detail of an existing job
    await page.getByText('Fullstack Developer Web').click();
    const detailDialog = page.locator('dialog[open]').first();
    await expect(detailDialog).toBeVisible();

    // Click Modifica
    await detailDialog.getByRole('button', { name: 'Modifica' }).click();

    // Edit dialog appears
    const editDialog = page.locator('dialog[open]').nth(1);
    await expect(editDialog.getByText('Modifica annuncio')).toBeVisible();

    // Change title and score
    const titleInput = editDialog.getByLabel('Titolo');
    await titleInput.fill('Senior Fullstack Web Engineer');
    const scoreInput = editDialog.getByLabel('Punteggio totale');
    await scoreInput.fill('42');

    // Save changes
    await editDialog.getByRole('button', { name: 'Salva modifiche' }).click();
    await expect(page.getByText('Annuncio modificato con successo')).toBeVisible();

    // Detail dialog reflects updated values
    await expect(detailDialog.getByText('Senior Fullstack Web Engineer')).toBeVisible();
    await expect(detailDialog.getByText('42', { exact: true })).toBeVisible();

    // Reload page: same job key and values persist
    await page.reload();
    const reloadedDialog = page.locator('dialog[open]').first();
    await expect(reloadedDialog.getByText('Senior Fullstack Web Engineer')).toBeVisible();
    await expect(reloadedDialog.getByText('42', { exact: true })).toBeVisible();
    await reloadedDialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  });

  test('already applied at the same company: badge and detail line on the other posting, nothing duplicated', async ({
    page,
    pc,
  }) => {
    await collect(page);
    const card = (title: string) =>
      page.locator('div.group').filter({ has: page.getByRole('heading', { level: 4, name: title }) });
    const listResponseSchema = z.object({
      result: z.object({ data: z.object({ jobs: z.array(z.object({ key: z.string(), title: z.string() })) }) }),
    });
    const keysOf = async () =>
      listResponseSchema
        .parse(await (await pc.get('/trpc/lavoro.list')).json())
        .result.data.jobs.filter((job) => job.title === 'Frontend Engineer Vue');
    await page.goto('/desk/ricerca?sort=score');
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await expect(page.getByText('Già candidato')).toHaveCount(0);

    try {
      await page.getByRole('button', { name: 'Candidato Frontend Engineer Vue' }).click();
      await expect(page.getByRole('button', { name: 'Da valutare 5' })).toBeVisible();

      // The other Gamma Tech posting carries the badge, and only it does.
      const second = card('Senior Frontend Architect');
      await expect(second.getByText('Già candidato')).toBeVisible();
      await expect(page.getByText('Già candidato')).toHaveCount(1);
      // The badge text is animated in letters that catch the pointer, so hover its focusable wrapper.
      await second.locator('[tabindex="0"]', { hasText: 'Già candidato' }).hover();
      await expect(page.getByRole('tooltip')).toContainText('Frontend Engineer Vue');
      await expect(page.getByRole('tooltip')).toContainText(/\d{1,2} \p{L}+\.?, in attesa/u);

      // The detail names the same earlier application.
      await second.getByRole('heading', { level: 4 }).click();
      const detail = page.locator('dialog[open]').first();
      await expect(detail.getByText('Già candidato')).toBeVisible();
      await expect(detail.getByText(/Frontend Engineer Vue, \d{1,2} \p{L}+\.?, in attesa/u)).toBeVisible();
      await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();
      await expect(detail).toBeHidden();

      // Applying to the second too leaves each application once in Candidature.
      await page.getByRole('button', { name: 'Candidato Senior Frontend Architect' }).click();
      await expect(page.getByRole('button', { name: 'Da valutare 4' })).toBeVisible();
      await page.getByRole('tab', { name: 'Candidature' }).click();
      const panel = page.getByRole('tabpanel', { name: 'Candidature' });
      await expect(panel.getByRole('heading', { name: 'Frontend Engineer Vue' })).toHaveCount(1);
      await expect(panel.getByRole('heading', { name: 'Senior Frontend Architect' })).toHaveCount(1);

      // Undoing the second leaves the first untouched and the badge returns on the second card.
      await page.getByRole('tab', { name: 'Annunci' }).click();
      await page.locator('[data-toast]').getByRole('button', { name: 'Annulla' }).click();
      await expect(card('Senior Frontend Architect').getByText('Già candidato')).toBeVisible();
      await page.getByRole('tab', { name: 'Candidature' }).click();
      await expect(panel.getByRole('heading', { name: 'Frontend Engineer Vue' })).toHaveCount(1);
    } finally {
      for (const job of await keysOf()) {
        await pc.post('/trpc/lavoro.setFlag', {
          data: { keys: [job.key], flag: 'applied', value: false, confirmed: true },
        });
      }
    }
  });
});
