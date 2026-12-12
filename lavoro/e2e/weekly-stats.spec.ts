import { DECK_STATE, PHONE_URL } from '../../../apps/e2e/tests/hosts.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

test.use({ timezoneId: 'Europe/Rome' });

for (const viewport of [{ width: 3840, height: 2160 }]) {
  test(`weekly statistics use local boundaries and uncertain dates at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.clock.setFixedTime(new Date('2026-01-19T12:00:00+01:00'));
    const mutations: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/trpc/') && request.method() === 'POST') mutations.push(request.url());
    });
    await page.route('**/trpc/*lavoro.list*', async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        const jobs = reply.result?.data?.jobs;
        if (!Array.isArray(jobs) || jobs.length === 0) continue;
        const application = (date: string, notes: string | null = null) => ({
          appliedAt: new Date(date).getTime(),
          status: 'pending',
          closedAt: null,
          reason: null,
          notes,
          interviews: [],
          lastMail: null,
        });
        reply.result.data.jobs = [
          { ...jobs[0], key: 'weekly-sunday', application: application('2026-01-04T23:59:59.999+01:00') },
          {
            ...jobs[0],
            key: 'weekly-monday',
            importedAt: Date.now(),
            application: application('2026-01-05T00:00:00+01:00'),
          },
          {
            ...jobs[0],
            key: 'weekly-estimated',
            application: application('2026-01-05T00:00:00+01:00', 'data stimata'),
          },
          { ...jobs[0], key: 'weekly-missing', application: { ...application('2026-01-05'), appliedAt: null } },
          { ...jobs[0], key: 'weekly-unapplied', application: null },
        ];
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto('/desk/ricerca?tab=statistiche');
    const table = page.getByRole('table', { name: 'Inviate per settimana', exact: true });
    await expect(table).toBeVisible();
    await expect(table.getByRole('columnheader')).toHaveText(['Settimana', 'Inviate']);
    await expect(table.getByRole('rowheader')).toHaveText([
      '29/12/2025 → 05/01/2026',
      '05/01/2026 → 12/01/2026',
      '12/01/2026 → 19/01/2026',
      '19/01/2026 → 26/01/2026',
    ]);
    for (const [index, count] of [1, 1, 0, 0].entries()) {
      await expect(
        table
          .getByRole('row')
          .nth(index + 1)
          .getByRole('cell'),
      ).toHaveAccessibleName(String(count));
    }
    await expect(page.getByText('Data non certa: 2', { exact: true })).toBeVisible();
    await expect(
      page.getByText(/lunedì 00:00 incluso, lunedì successivo 00:00 escluso. Fuso: Europe\/Rome/),
    ).toBeVisible();
    await table.scrollIntoViewIfNeeded();
    const box = await table.boundingBox();
    expect(box).not.toBeNull();
    expect(box?.width).toBeLessThanOrEqual(viewport.width);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport.width);
    expect(mutations).toEqual([]);
  });
}

test('deck remains usable at 375x812 without a desktop statistics table', async ({ browser }) => {
  const context = await browser.newContext({ storageState: DECK_STATE, viewport: { width: 375, height: 812 } });
  try {
    const page = await context.newPage();
    await page.goto(`${PHONE_URL}/deck`);
    await expect(page.getByRole('button', { name: /^Audio:/ })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('table', { name: 'Inviate per settimana' })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('the weekly table is hidden while there are no applications', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.route('**/trpc/*lavoro.list*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const reply of Array.isArray(body) ? body : [body]) {
      if (Array.isArray(reply.result?.data?.jobs))
        reply.result.data.jobs = reply.result.data.jobs.map((job: object) => ({ ...job, application: null }));
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto('/desk/ricerca?tab=statistiche');
  await expect(page.getByText('Nessuna candidatura inviata', { exact: false }).first()).toBeVisible();
  await expect(page.getByRole('table', { name: 'Inviate per settimana' })).toHaveCount(0);
  await page.unrouteAll({ behavior: 'wait' });
});
