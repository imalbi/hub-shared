import type { Page } from '../../../apps/e2e/tests/fixtures.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { dayFrom, studyDay } from './study-fixtures.ts';

// The server places blocks by its own clock: keep the browser on the same day.
const NOW = new Date();
NOW.setHours(10, 0, 0, 0);
const TOMORROW = dayFrom(NOW, 1).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' });
const QUESTION = 'Quanto tempo ti resta per lo studio?';

async function openToday(page: Page) {
  await page.clock.setFixedTime(NOW);
  await page.goto('/desk/studio');
  await expect(page.locator('[data-study-day]').getByRole('button', { name: /La foglia/ })).toBeVisible();
}

for (const [name, viewport] of [
  ['desk', { width: 1440, height: 900 }],
  ['phone', { width: 375, height: 812 }],
] as const)
  test.describe(name, () => {
    test.use({ viewport });

    test('one hour left: the card says what moves, one tap moves it, one undoes it', async ({ page, pc }) => {
      await studyDay(pc, NOW);
      await openToday(page);
      await page.getByRole('button', { name: 'Rifai la giornata' }).click();
      const sheet = page.getByRole('dialog', { name: QUESTION });
      await expect(sheet.getByText('Niente cambia finché non confermi.')).toBeVisible();
      await sheet.getByRole('button', { name: '1 ora' }).click();
      const stay = sheet.locator('section').filter({ has: page.getByRole('heading', { name: 'Resta oggi' }) });
      await expect(stay.getByRole('listitem')).toHaveText([
        /Tessuti, passo 1.*già fatto/,
        /Tessuti, passo 2.*20 min/,
        /Matrici.*35 min/,
        /Dentista.*non si sposta.*17:00/,
      ]);
      const goes = sheet.locator('section').filter({ has: page.getByRole('heading', { name: `Passa a ${TOMORROW}` }) });
      await expect(goes.getByRole('listitem').filter({ hasText: 'La foglia' })).toHaveCount(1);
      await expect(goes.getByRole('listitem').filter({ hasText: 'Determinanti' })).toHaveCount(1);
      // Leaving changes nothing.
      await sheet.getByRole('button', { name: "Lascia com'è" }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.locator('[data-study-day]').getByRole('button', { name: /La foglia/ })).toBeVisible();

      await page.getByRole('button', { name: 'Rifai la giornata' }).click();
      await sheet.getByRole('button', { name: '1 ora' }).click();
      await sheet.getByRole('button', { name: /^Sposta \d+ blocch?i$/ }).click();
      await expect(sheet).toHaveCount(0);
      await expect(page.getByText(/^Oggi 1 ora\. \d+ blocchi passati/)).toBeVisible();
      await expect(page.locator('[data-study-day]').getByRole('button', { name: /La foglia/ })).toHaveCount(0);
      // The undo is still there after a reload.
      await page.reload();
      await page.getByRole('button', { name: "Annulla: rimetti la giornata com'era" }).click();
      await expect(page.locator('[data-study-day]').getByRole('button', { name: /La foglia/ })).toBeVisible();
      await expect(page.getByText(/^Oggi 1 ora\./)).toHaveCount(0);
    });

    test('a refused save says so and leaves the day alone', async ({ page, pc }) => {
      await studyDay(pc, NOW);
      await openToday(page);
      await page.route('**/trpc/study.redoDay*', (route) => route.abort());
      await page.getByRole('button', { name: 'Rifai la giornata' }).click();
      const sheet = page.getByRole('dialog', { name: QUESTION });
      await sheet.getByRole('button', { name: 'Niente' }).click();
      await expect(sheet.getByRole('heading', { name: 'Oggi non studi altro' })).toBeVisible();
      await sheet.getByRole('button', { name: /^Sposta/ }).click();
      await expect(sheet.getByRole('alert')).toContainText('Non ho salvato niente');
      await expect(sheet.getByRole('button', { name: /^Sposta/ })).toBeEnabled();
    });
  });

test('Altro takes the minutes by hand, and more time brings blocks forward', async ({ page, pc }) => {
  await studyDay(pc, NOW);
  await openToday(page);
  await page.getByRole('button', { name: 'Rifai la giornata' }).click();
  const sheet = page.getByRole('dialog', { name: QUESTION });
  await sheet.getByRole('button', { name: 'Altro' }).click();
  await expect(sheet.getByText('1 h 30')).toBeVisible();
  await sheet.getByRole('group', { name: 'Minuti di studio' }).press('End');
  await expect(sheet.getByText(/, da /).first()).toBeVisible();
  await expect(sheet.getByRole('button', { name: /^Aggiungi \d+ blocch/ })).toBeEnabled();
});

for (const [name, viewport] of [
  ['desk', { width: 1440, height: 900 }],
  ['phone', { width: 375, height: 812 }],
] as const)
  test(`a sentence in chat brings the same card, ${name}`, async ({ page, pc }, testInfo) => {
    await studyDay(pc, NOW);
    await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: true } });
    await page.setViewportSize(viewport);
    await page.goto('/desk/assistant');
    await page.getByRole('textbox').fill('mi sono svegliato tardi, ho un’ora');
    await page.getByRole('button', { name: 'Invia' }).click();
    const card = page.getByRole('group', { name: 'Proposta, non ancora salvata: Oggi 1 ora di studio' });
    await expect(card.getByRole('heading', { name: 'Resta oggi' })).toBeVisible();
    await expect(card.getByRole('heading', { name: /^Passa a / })).toBeVisible();
    await expect(page.getByText('Niente cambia finché non confermi.')).toBeVisible();
    // The buttons end above the message field, with no scrolling by hand.
    const field = page.getByRole('textbox');
    await expect
      .poll(async () => {
        const button = await card.getByRole('button', { name: /^Sposta/ }).boundingBox();
        const box = await field.boundingBox();
        return !!button && !!box && button.y + button.height <= box.y;
      })
      .toBe(true);
    await page.screenshot({ path: testInfo.outputPath(`card-${name}.png`) });
    const before = await (await pc.get('/trpc/study.placement')).json();
    expect(before.result.data.redo).toBeNull();

    await card.getByRole('button', { name: /^Sposta \d+ blocch/ }).click();
    await expect(page.getByRole('group', { name: /^Fatto: Oggi 1 ora\. \d+ blocchi passati/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath(`done-${name}.png`) });
    const after = await (await pc.get('/trpc/study.placement')).json();
    expect(after.result.data.dayMinutes).toBe(60);
  });
