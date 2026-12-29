import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { settled } from '../../../apps/e2e/tests/dock.ts';
import { legiblePlan, setUpAvailability } from './study-fixtures.ts';

function expectStablePosition(
  before: { x: number; y: number; width: number; height: number } | null,
  after: { x: number; y: number; width: number; height: number } | null,
) {
  if (!before || !after) throw new Error('Content must be laid out');
  expect(Math.abs(before.x - after.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.y - after.y)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.width - after.width)).toBeLessThanOrEqual(8);
}

const cases = [
  {
    name: 'Studio Oggi',
    url: '/desk/studio',
    query: 'study.index',
    label: 'Caricamento',
    selectors: ['[role="tablist"]', '[data-study-day]'],
    first: '',
  },
  {
    name: 'Studio Piano',
    url: '/desk/studio?tab=piano',
    query: 'study.index',
    label: 'Caricamento',
    selectors: ['[role="tablist"]', '[data-panel]', '[data-panel] > div:first-child'],
    first: '',
  },
  {
    name: 'Studio Ripasso',
    url: '/desk/studio?tab=ripasso',
    query: 'study.review',
    label: 'Caricamento',
    selectors: ['[role="tablist"]', '[data-panel]', '[data-panel] > div:first-child', '[data-panel] [role="toolbar"]'],
    first: '[data-panel] > :nth-child(3)',
  },
];

for (const entry of cases) {
  test(`${entry.name} holds its position while loading`, async ({ page, pc }) => {
    {
      const inbox = fakeStoragePath('study', 'in-arrivo');
      await mkdir(inbox, { recursive: true });
      await writeFile(
        join(inbox, 'geometry.json'),
        JSON.stringify({ ...(await legiblePlan()), id: 'loading-geometry' }),
      );
      expect((await pc.post('/trpc/study.activate', { data: { name: 'geometry.json' } })).ok()).toBe(true);
      await setUpAvailability(pc);
    }
    await page.setViewportSize({ width: 3840, height: 2160 });
    let release = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route('**/trpc/*', async (route) => {
      if (!decodeURIComponent(route.request().url()).includes(entry.query)) return route.fallback();
      await pending;
      await route.continue();
    });
    await page.goto(entry.url);
    const skeleton = page.getByRole('status', { name: entry.label }).first();
    await expect(skeleton).toBeVisible();
    // The island widens and the page fades in on arrival: measure once they rest.
    await settled(page);
    const boxes = await Promise.all(entry.selectors.map((selector) => page.locator(selector).first().boundingBox()));
    const firstBlock = entry.first ? await skeleton.boundingBox() : null;
    release();
    await expect(skeleton).toHaveCount(0);
    await settled(page);
    for (const [index, selector] of entry.selectors.entries()) {
      const target = page.locator(selector).first();
      await expect(target).toBeVisible();
      expectStablePosition(boxes[index] ?? null, await target.boundingBox());
    }
    if (entry.first) expectStablePosition(firstBlock, await page.locator(entry.first).first().boundingBox());
  });
}

test('Studio day details hold their position while loading', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(
    join(inbox, 'geometry-day.json'),
    JSON.stringify({ ...(await legiblePlan()), id: 'loading-geometry' }),
  );
  expect((await pc.post('/trpc/study.activate', { data: { name: 'geometry-day.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.setViewportSize({ width: 3840, height: 2160 });
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*study.daysById*', async (route) => {
    await pending;
    await route.continue();
  });
  await page.goto('/desk/studio?tab=piano');
  const block = page.getByRole('button', { name: /^Mattino / }).first();
  await block.click();
  const row = block.locator('..');
  const skeleton = row.getByRole('status', { name: 'Caricamento' });
  await expect(skeleton).toBeVisible();
  await settled(page);
  const before = await row.boundingBox();
  release();
  await expect(skeleton).toHaveCount(0);
  await expect(row.getByRole('checkbox').first()).toBeVisible();
  expectStablePosition(before, await row.boundingBox());
});

test('Studio Piani holds Cartella piani behind skeleton until queries settle', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(
    join(inbox, 'geometry-plans.json'),
    JSON.stringify({ ...(await legiblePlan()), id: 'loading-geometry' }),
  );
  expect((await pc.post('/trpc/study.activate', { data: { name: 'geometry-plans.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.setViewportSize({ width: 1920, height: 1080 });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let seen = 0;
  await page.route('**/trpc/*', async (route) => {
    const url = decodeURIComponent(route.request().url());
    if (!url.includes('study.active') && !url.includes('study.index') && !url.includes('study.paused'))
      return route.fallback();
    seen += 1;
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/desk/studio?tab=piani');
    await expect.poll(() => seen).toBeGreaterThanOrEqual(1);
    await expect(page.getByRole('heading', { name: 'Cartella piani' })).toHaveCount(0);
    release();
    await expect(page.getByRole('heading', { name: 'Cartella piani' })).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});

test('Studio Oggi phone keeps page surface top steady while loading', async ({ page, pc }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await writeFile(
    join(inbox, 'geometry-phone.json'),
    JSON.stringify({ ...(await legiblePlan()), id: 'loading-geometry' }),
  );
  expect((await pc.post('/trpc/study.activate', { data: { name: 'geometry-phone.json' } })).ok()).toBe(true);
  await setUpAvailability(pc);
  await page.setViewportSize({ width: 375, height: 812 });
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/*', async (route) => {
    if (!decodeURIComponent(route.request().url()).includes('study.index')) return route.fallback();
    await gate;
    await route.continue();
  });
  try {
    await page.goto('/desk/studio');
    await expect(page.getByRole('tablist')).toBeVisible();
    await expect(page.getByRole('status', { name: 'Caricamento' })).toBeVisible();
    const surface = page.locator('[data-page-surface]');
    await expect(surface).toBeVisible();
    await settled(page);
    const before = await surface.boundingBox();
    release();
    await expect(page.locator('[data-study-day]').getByRole('button').first()).toBeVisible();
    await settled(page);
    expectStablePosition(before, await surface.boundingBox());
  } finally {
    release();
    await page.unrouteAll({ behavior: 'wait' });
  }
});
