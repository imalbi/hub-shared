import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, RUN_TMP } from '../../../apps/e2e/tests/hosts.ts';

test.beforeAll(async ({ request }) => {
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  await copyFile(new URL('../fixtures/example.json', import.meta.url), join(inbox, 'pane-layout.json'));
  expect((await request.post(`${PC_URL}/trpc/study.activate`, { data: { name: 'pane-layout.json' } })).ok()).toBe(true);
});

test.afterAll(async ({ request }) => {
  expect((await request.post(`${PC_URL}/trpc/study.setPlan`, { data: { id: 'example', active: false } })).ok()).toBe(
    true,
  );
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`Studio panes fit and retain rounded stable scrolling at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/desk/studio');
    const status = page.getByRole('button', { name: 'Materia: In corso' });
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
    await expect(status).toBeVisible();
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
    const subject = page.getByText('Botanica · G1 di 2', { exact: true });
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
