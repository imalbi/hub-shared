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

// Each tab reads its own procedure; the one a tab waits for is the one held here.
const tabQueries = {
  Annunci: 'lavoro.page',
  Candidature: 'lavoro.applications',
  Statistiche: 'lavoro.statsRows',
  Regole: 'lavoro.counts',
} as const;

for (const tab of ['Annunci', 'Candidature', 'Statistiche', 'Regole'] as const) {
  test(`${tab} waits for the initial postings before showing content`, async ({ page }) => {
    const release = await delayQuery(page, tabQueries[tab]);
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
    if (!paths.includes('lavoro.applications')) return route.fallback();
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

test('Ricerca bar keeps its final layout while loading and hides unknown Regole count', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const release = await delayQuery(page, 'lavoro.counts');
  try {
    await page.goto('/desk/ricerca');
    const searchField = page.getByRole('searchbox', { name: 'Cerca annunci' });
    await expect(searchField).toBeVisible();
    const regoleTab = page.getByRole('tab', { name: /^Regole/ });
    await expect(regoleTab).toBeVisible();
    await expect(regoleTab).toHaveText('Regole');
    const beforeSearch = await searchField.boundingBox();
    expect(beforeSearch).not.toBeNull();

    release();
    await expect(page.getByRole('status', { name: 'Caricamento...' })).toHaveCount(0);
    await expect(regoleTab).not.toHaveText('Regole');
    const afterSearch = await searchField.boundingBox();
    expect(afterSearch).not.toBeNull();
    expect(Math.abs((afterSearch?.width ?? 0) - (beforeSearch?.width ?? 0))).toBeLessThanOrEqual(1);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('the page code still arriving shows a list skeleton, not an empty surface', async ({ page }) => {
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/ui-page/, async (route) => {
    await pending;
    await route.continue();
  });
  try {
    await page.goto('/desk/ricerca');
    await expect(page.getByRole('status', { name: 'Caricamento...' })).toBeVisible();
    const dir = process.env.HUB_E2E_SHOTS;
    if (dir) await page.screenshot({ path: `${dir}/lavoro-loading-desk.png` });
    release();
    await expect(page.getByRole('button', { name: 'Raccogli', exact: true })).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Regole keeps tabpanel top steady while counts load', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  const release = await delayQuery(page, 'lavoro.counts');
  try {
    await page.goto('/desk/ricerca?tab=regole');
    const panel = page.getByRole('tabpanel');
    await expect(panel.getByRole('status', { name: 'Caricamento...' })).toBeVisible();
    const before = await panel.boundingBox();
    release();
    await expect(panel.getByRole('switch', { name: 'Disattiva regola Zeta Mobile' })).toBeVisible();
    const after = await panel.boundingBox();
    if (!before || !after) throw new Error('missing panel box');
    expect(Math.abs(after.y - before.y)).toBeLessThanOrEqual(2);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Candidature phone keeps mail proposals below the loading gate', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const release = await delayQuery(page, 'lavoro.applications');
  try {
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    const loading = page.getByRole('status', { name: 'Caricamento candidature' });
    await expect(loading).toBeVisible();
    const before = await loading.boundingBox();
    release();
    await expect(loading).toHaveCount(0);
    if (!before) throw new Error('missing loading box');
    expect(before.y).toBeLessThanOrEqual(200);
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
