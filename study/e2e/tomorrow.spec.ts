import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { dayFrom, studyDay } from './study-fixtures.ts';

// The server places blocks by its own clock: keep the browser on the same day.
const NOW = new Date();
NOW.setHours(20, 0, 0, 0);
const AFTER = dayFrom(NOW, 2).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric' });
const QUESTION = 'Quanto tempo hai domani per lo studio?';

test.use({ viewport: { width: 375, height: 812 } });

test.afterEach(async ({ pc }) => {
  // The fake desktop is shared: the next spec finds the default Panoramica and no number for tomorrow.
  await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  await pc.post('/trpc/study.clearTomorrow', { data: { date: dayFrom(NOW, 1).toLocaleDateString('en-CA') } });
});

test('tomorrow gets one hour from the link, and goes back to the usual', async ({ page, pc }) => {
  await studyDay(pc, NOW);
  await page.clock.setFixedTime(NOW);
  const plan = async () => (await (await pc.get('/trpc/study.placement')).json()).result.data.days;
  const before = await plan();
  // Another person's shift is not one of his appointments: the sheet must not list it.
  const shift = await pc.post('/trpc/calendar.add', {
    data: {
      title: 'Turno',
      kind: 'shift',
      person: 'Persona A',
      day: dayFrom(NOW, 1).toLocaleDateString('en-CA'),
      start: '08:00',
      end: '14:00',
    },
  });
  expect(shift.ok()).toBe(true);

  await page.goto('/desk/studio?day=tomorrow');
  const sheet = page.getByRole('dialog', { name: QUESTION });
  await expect(sheet.getByText('Niente cambia finché non confermi.')).toBeVisible();
  await sheet.getByRole('button', { name: '1 ora' }).click();
  const goes = sheet.locator('section').filter({ has: page.getByRole('heading', { name: `Passa a ${AFTER}` }) });
  await expect(goes.getByRole('listitem').first()).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Resta domani' })).toBeVisible();
  await expect(sheet.getByText('impegno, non si sposta')).toHaveCount(0);
  await sheet.getByRole('button', { name: /^Sposta \d+ blocc/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/day=/);

  const note = page.getByText('1 ora, scelta da te');
  await expect(note).toBeVisible();
  // A reload does not ask again.
  await page.reload();
  await expect(note).toBeVisible();
  await expect(sheet).toHaveCount(0);

  await page.getByRole('button', { name: 'Torna al solito' }).click();
  await expect(note).toHaveCount(0);
  expect(await plan()).toEqual(before);

  // The button on tomorrow's entry asks the same question; no study leaves the day listed, to undo it.
  await page.getByRole('button', { name: QUESTION }).click();
  await sheet.getByRole('button', { name: 'Niente' }).click();
  await expect(sheet.getByRole('heading', { name: 'Domani non studi' })).toBeVisible();
  await sheet.getByRole('button', { name: /^Sposta/ }).click();
  await expect(page.getByText('Niente studio, scelto da te')).toBeVisible();

  await page.setViewportSize({ width: 3840, height: 2160 });
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'today', size: 'full', x: 0, y: 0 }] },
  });
  await page.goto('/desk');
  await expect(page.getByText('Niente studio, scelto da te')).toBeVisible();
  await page.getByRole('link', { name: /Niente studio, scelto da te/ }).click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.goto('/desk/studio');
  await page.getByRole('button', { name: 'Torna al solito' }).click();
  await expect(page.getByText('Niente studio, scelto da te')).toHaveCount(0);
  await page.goto('/desk');
  await expect(page.getByText(/^Studio · \d+ blocch/)).toBeVisible();
});
