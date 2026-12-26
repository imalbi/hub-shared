import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { seedPhone } from './study-fixtures.ts';

test.beforeEach(async ({ request }) => {
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'pane-layout.json'));
  expect((await request.post(`${PC_URL}/trpc/study.activate`, { data: { name: 'pane-layout.json' } })).ok()).toBe(true);
  expect(
    (
      await request.post(`${PC_URL}/trpc/study.setMix`, {
        data: { hours: 10, mix: { 'example:a': 100, 'example:b': 0 } },
      })
    ).ok(),
  ).toBe(true);
  expect(
    (
      await request.post(`${PC_URL}/trpc/study.setAvailability`, {
        data: { weekdays: [new Date().getDay()], maxSubjects: 2 },
      })
    ).ok(),
  ).toBe(true);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`Studio panes fit and retain rounded stable scrolling at ${viewport.width}`, async ({ page, request }) => {
    // One hour a week: the work spills into the following weeks, so Prossimi giorni has rows.
    const mix = { hours: 1, mix: { 'example:a': 100, 'example:b': 0 } };
    expect((await request.post(`${PC_URL}/trpc/study.setMix`, { data: mix })).ok()).toBe(true);
    await page.setViewportSize(viewport);
    await page.goto('/desk/studio');
    const status = page.getByRole('button', { name: 'Materia: In corso' });
    // Drawn with the day's body: before it the columns are another tree, replaced when the body arrives.
    await expect(status).toBeVisible();
    await expect(page.locator('[data-study-day]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);

    const measurements = await page
      .locator('[data-page-scroller], [data-study-day], [data-study-dial], [data-study-next]')
      .evaluateAll((elements) =>
        elements.map((element) => ({
          pane: element.getAttributeNames().find((name) => name.startsWith('data-')),
          client: element.clientWidth,
          scroll: element.scrollWidth,
        })),
      );
    for (const measurement of measurements)
      expect.soft(measurement.scroll, measurement.pane).toBeLessThanOrEqual(measurement.client);
    // Prossimi giorni, longest day and hours: the hours never wrap and the button stays inside the row.
    const next = page.locator('[data-study-next] li').first();
    await expect(next).toBeVisible();
    const row = await next.evaluate((element) => {
      const head = element.firstElementChild;
      const hours = head?.querySelector('.tabular-nums');
      const day = head?.querySelector('.text-body');
      const button = head?.querySelector('button');
      if (!head || !hours || !day || !button) throw new Error('next day row not found');
      day.textContent = 'Mercoledì 30';
      hours.textContent = '2 h di 2 h 30';
      return {
        height: hours.getBoundingClientRect().height,
        line: Number.parseFloat(getComputedStyle(hours).lineHeight),
        past: button.getBoundingClientRect().right - head.getBoundingClientRect().right,
      };
    });
    expect.soft(row.height, 'hours wrap').toBeLessThanOrEqual(row.line + 1);
    expect.soft(row.past, 'button past the row').toBeLessThanOrEqual(0.5);
    const label = await status.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return {
        height: range.getBoundingClientRect().height,
        line: Number.parseFloat(getComputedStyle(element).lineHeight),
        scroll: element.scrollWidth,
        client: element.clientWidth,
      };
    });
    expect.soft(label.height).toBeLessThanOrEqual(label.line + 1);
    expect.soft(label.scroll).toBeLessThanOrEqual(label.client);
    const subject = page.locator('.study-header-actions').getByText(/^Botanica · /);
    expect
      .soft(await subject.evaluate((element) => element.getBoundingClientRect().height))
      .toBeLessThanOrEqual(
        (await subject.evaluate((element) => Number.parseFloat(getComputedStyle(element).lineHeight))) + 1,
      );
    for (const name of ['Oggi', 'Piano', 'Ripasso', 'Libreria', 'Materie', 'Backlog']) {
      await page.getByRole('tab', { name, exact: true }).click();
      const scroller = page.locator('[data-page-scroller]');
      await expect(scroller).toBeVisible();
      const widths = await scroller.evaluate((element) => {
        const original = element.style.overflowY;
        element.style.overflowY = 'hidden';
        const hidden = element.clientWidth;
        element.style.overflowY = 'scroll';
        const scrolling = element.clientWidth;
        element.style.overflowY = original;
        return { hidden, scrolling, gutter: getComputedStyle(element).scrollbarGutter };
      });
      expect.soft(widths.gutter).toBe('stable');
      expect.soft(widths.scrolling).toBe(widths.hidden);
      expect
        .soft(await scroller.evaluate((element) => Number.parseFloat(getComputedStyle(element).paddingRight)))
        .toBeGreaterThanOrEqual(12);
    }
    const frame = page.locator('[data-page-surface]');
    expect(await frame.evaluate((element) => getComputedStyle(element).clipPath)).toMatch(/^inset\(0px round /);
    expect(
      await frame.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return element.contains(document.elementFromPoint(rect.right - 1, rect.top + 1));
      }),
    ).toBe(false);
  });
}

// Plan 247: the narrow Desk (below 48rem) shows the six Studio tabs one column, touchable, without hover-only controls.
test('Studio at 390x844 fits the width, has touch-sized controls and none hover-only', async ({ page, request }) => {
  // The fuller example (errors, resources, backlog, long day) so every tab has content to measure.
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const undo = seedPhone(db);
  // A long event title in Oggi's calendar line once pushed the page past the phone width.
  const added = await request.post(`${PC_URL}/trpc/calendar.add`, {
    data: {
      title: 'Colloquio Studio Esempio & Partners (Esempio) (Chiacchierata con Persona Esempio (CTO))',
      day: new Date().toLocaleDateString('en-CA'),
      start: '11:30',
    },
  });
  expect(added.ok()).toBe(true);
  try {
    await checkNarrowTabs(page);
  } finally {
    await request.post(`${PC_URL}/trpc/calendar.remove`, { data: { id: (await added.json()).result.data.id } });
    undo();
    db.close();
  }
});

async function checkNarrowTabs(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/desk/studio');
  await expect(page.locator('[data-study-day]')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  for (const name of ['Oggi', 'Piano', 'Ripasso', 'Libreria', 'Materie', 'Backlog']) {
    const tab = page.getByRole('tab', { name, exact: true });
    await tab.scrollIntoViewIfNeeded();
    await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(tab).toBeInViewport();
    await expect(page.locator('[data-page-scroller]')).toBeVisible();
    // The tab before slides out first: measured at once, the page was still empty and every check passed.
    await expect(page.locator('[data-page-scroller] button:visible').first()).toBeVisible();
    // A button that has just become enabled is still fading in: that is not a hover-only control.
    await page.waitForFunction(() =>
      document
        .getAnimations()
        .every((item) => item.playState !== 'running' || item.effect?.getTiming().iterations === Infinity),
    );
    const measure = () =>
      page.locator('main').evaluate((main) => {
        const width = document.documentElement.clientWidth;
        const scroller = main.querySelector('[data-page-scroller]');
        // Tab chips may scroll sideways inside their own row; nothing else may pass the viewport edge.
        const inScrollingRow = (element: Element) => element.closest('[role="tablist"]') !== null;
        // A glyph cut off by a truncating box inside the viewport is not visible past the edge.
        const clippedInside = (element: Element) => {
          for (let box = element.parentElement; box && box !== main; box = box.parentElement) {
            const rect = box.getBoundingClientRect();
            if (getComputedStyle(box).textOverflow === 'ellipsis' && rect.right <= width + 1 && rect.left >= -1)
              return true;
          }
          return false;
        };
        const overflow = [...main.querySelectorAll('*')]
          .filter((element) => !inScrollingRow(element) && !clippedInside(element))
          .filter((element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0 && (rect.right > width + 1 || rect.left < -1);
          })
          .map((element) => `${element.tagName.toLowerCase()}.${element.className}`.slice(0, 80));
        const controls = [...main.querySelectorAll('button, a[href], [role="tab"], input, select, textarea')].filter(
          (element) => {
            const rect = element.getBoundingClientRect();
            return rect.width > 0 && rect.height > 0;
          },
        );
        const small = controls
          // The section chips are the shell's LiquidTabs, the same on every narrow page (plan 199): not Studio's to resize.
          .filter((element) => !inScrollingRow(element) && element.getBoundingClientRect().height < 44)
          .map((element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40));
        const hidden = controls
          .filter((element) => Number.parseFloat(getComputedStyle(element).opacity) < 0.5)
          .map((element) => (element.getAttribute('aria-label') ?? element.textContent ?? '').trim().slice(0, 40));
        return {
          pageScroll: document.documentElement.scrollWidth - width,
          scroller: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
          overflow,
          small,
          hidden,
        };
      });
    const report = await measure();
    expect.soft(report.pageScroll, `${name}: page scrolls sideways`).toBeLessThanOrEqual(0);
    expect.soft(report.scroller, `${name}: scroller scrolls sideways`).toBeLessThanOrEqual(0);
    expect.soft(report.overflow, `${name}: elements past the edge`).toEqual([]);
    expect.soft(report.small, `${name}: controls under 44px`).toEqual([]);
    // A button enabled by a late answer fades in after the wait above; a hover-only one never appears.
    await expect.poll(async () => (await measure()).hidden, { message: `${name}: hover-only controls` }).toEqual([]);
  }
}
