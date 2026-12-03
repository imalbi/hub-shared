import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';

async function delayQuery(page: Page, path: string) {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*', async (route) => {
    const paths = new URL(route.request().url()).pathname.replace('/trpc/', '').split(',');
    if (!paths.includes(path)) return route.fallback();
    await pending;
    await route.continue();
  });
  return release;
}

for (const tab of ['Annunci', 'Candidature', 'Statistiche', 'Regole']) {
  test(`${tab} waits for the initial postings before showing content`, async ({ page }) => {
    const release = await delayQuery(page, 'lavoro.list');
    try {
      await page.goto('/desk/ricerca?candidature=all');
      await page.getByRole('tab', { name: new RegExp(`^${tab}`) }).click();
      const content = page.getByRole('tabpanel');
      const loading = content.getByRole('status', { name: 'Caricamento...' });
      await expect(loading).toBeVisible();
      await expect(content.locator('[data-empty-variant]')).toHaveCount(0);
      release();
      await expect(loading).toHaveCount(0);
      await expect(content).toBeVisible();
      if (tab === 'Candidature') await expect(content.getByText('Principal Engineer', { exact: true })).toBeVisible();
      if (tab === 'Regole')
        await expect(content.getByRole('switch', { name: 'Disattiva regola Zeta Mobile' })).toBeVisible();
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
  });
}

test('reopening Ricerca shows cached rows with no skeleton while refreshing in the background', async ({ page }) => {
  await page.goto('/desk/ricerca?candidature=all');
  await page.getByRole('tab', { name: /^Candidature/ }).click();
  const row = page.getByRole('tabpanel').getByText('Principal Engineer', { exact: true });
  await expect(row).toBeVisible();

  const rail = page.getByRole('navigation', { name: 'Zone' });
  await rail.getByRole('link', { name: 'Panoramica', exact: true }).click();
  await expect(page).toHaveURL(/\/desk\/?$/);
  await expect(page.getByRole('heading', { name: 'Panoramica', level: 1 })).toBeVisible();
  await expect(row).toHaveCount(0);

  let refetches = 0;
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*', async (route) => {
    const paths = decodeURIComponent(new URL(route.request().url()).pathname).replace('/trpc/', '').split(',');
    if (!paths.includes('lavoro.list')) return route.fallback();
    refetches += 1;
    await pending;
    await route.continue();
  });

  try {
    await page.goBack();
    await expect(page).toHaveURL(/\/desk\/ricerca/);

    const content = page.getByRole('tabpanel');
    await expect(content.getByRole('status', { name: 'Caricamento...' })).toHaveCount(0);
    await expect(row).toBeVisible();
    await expect.poll(() => refetches).toBeGreaterThanOrEqual(1);
    await expect(content.getByRole('status', { name: 'Caricamento...' })).toHaveCount(0);

    release();
    await expect(row).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
