import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 3840, height: 2160 },
]) {
  test(`Mail panes clip native tracks and keep inside padding at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/desk/messaggi');
    const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
    await inbox.locator('button[aria-pressed]').filter({ hasText: 'Offerta di colloquio' }).click();
    const reader = page.getByRole('region', { name: 'Offerta di colloquio', exact: true });
    await expect(reader).toBeVisible();
    for (const frame of [inbox, reader]) {
      const style = await frame.evaluate((element) => ({
        clip: getComputedStyle(element).clipPath,
        radius: getComputedStyle(element).borderTopRightRadius,
      }));
      expect.soft(style.clip).toBe(`inset(0px round ${style.radius})`);
      expect
        .soft(
          await frame.evaluate((element) => {
            const rect = element.getBoundingClientRect();
            return element.contains(document.elementFromPoint(rect.right - 1, rect.top + 1));
          }),
        )
        .toBe(false);
    }
    for (const scroller of [inbox.locator('.overflow-y-auto'), reader]) {
      const metrics = await scroller.evaluate((element) => {
        const style = getComputedStyle(element);
        const original = element.style.overflowY;
        element.style.overflowY = 'hidden';
        const without = element.clientWidth;
        element.style.overflowY = 'scroll';
        const withTrack = element.clientWidth;
        element.style.overflowY = original;
        return {
          gutter: style.scrollbarGutter,
          padding: Number.parseFloat(style.paddingRight),
          without,
          withTrack,
          client: element.clientWidth,
          scroll: element.scrollWidth,
        };
      });
      expect.soft(metrics.gutter).toBe('stable');
      expect.soft(metrics.padding).toBeGreaterThanOrEqual(12);
      expect.soft(metrics.withTrack).toBe(metrics.without);
      expect.soft(metrics.scroll).toBeLessThanOrEqual(metrics.client);
    }
  });
}
