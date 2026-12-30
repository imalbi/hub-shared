import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { DECK_STATE, PHONE_URL, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

test('Deck avoids the desk-only Lavoro page; desk loads it on demand', async ({ browser, page }) => {
  const phone = await browser.newContext({
    baseURL: PHONE_URL,
    storageState: DECK_STATE,
    viewport: { width: 375, height: 812 },
  });
  try {
    const deck = await phone.newPage();
    const deckScripts: string[] = [];
    deck.on('request', (request) => {
      if (request.resourceType() === 'script') deckScripts.push(request.url());
    });
    const started = performance.now();
    await deck.goto('/deck');
    await expect(deck.getByRole('button', { name: /^Audio:/ })).toBeVisible();
    process.stdout.write(JSON.stringify({ rendering: 'deck-cold', ms: performance.now() - started }) + '\n');
    // Development imports route declarations eagerly; production desk chunks must stay absent.
    expect(deckScripts.filter((url) => /(?:ui-page|\/desk-[\w-]+\.js)/.test(url))).toEqual([]);
    const deskScripts: string[] = [];
    page.on('request', (request) => {
      if (request.resourceType() === 'script') deskScripts.push(request.url());
    });
    await page.setViewportSize({ width: 3840, height: 2160 });
    // Keep the empty-page measurement independent of jobs left by earlier fixture files.
    await page.route('**/trpc/*', async (route) => {
      if (!route.request().url().includes('lavoro.page')) return route.fallback();
      const response = await route.fetch();
      const body = await response.json();
      for (const reply of Array.isArray(body) ? body : [body]) {
        if (Array.isArray(reply.result?.data?.rows)) reply.result.data.rows = [];
      }
      await route.fulfill({ response, json: body });
    });
    const deskStarted = performance.now();
    await page.goto('/desk/ricerca');
    await expect(page.getByRole('button', { name: 'Raccogli', exact: true })).toBeVisible();
    await expect(page.getByText('Nessun annuncio da valutare', { exact: true })).toBeVisible();
    process.stdout.write(JSON.stringify({ rendering: 'desk-cold', ms: performance.now() - deskStarted }) + '\n');
    for (const [name, target] of [
      ['deck', deck],
      ['desk', page],
    ] satisfies readonly (readonly [string, typeof page])[]) {
      const resources = await target.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter(
            (entry): entry is PerformanceResourceTiming =>
              entry instanceof PerformanceResourceTiming && /\.(?:js|css)(?:\?|$)/.test(entry.name),
          )
          .reduce(
            (sum, entry) => ({
              count: sum.count + 1,
              encoded: sum.encoded + entry.encodedBodySize,
              decoded: sum.decoded + entry.decodedBodySize,
              transfer: sum.transfer + entry.transferSize,
            }),
            { count: 0, encoded: 0, decoded: 0, transfer: 0 },
          ),
      );
      process.stdout.write(JSON.stringify({ resources: name, ...resources }) + '\n');
    }
    await deck.screenshot({ path: test.info().outputPath('deck.png') });
    await page.screenshot({ path: test.info().outputPath('desk.png') });
    expect(deskScripts.some((url) => /ui-page(?:\.tsx|-[\w-]+\.js)/.test(url))).toBe(true);
    for (const [name, target, landmark] of [
      ['deck-warm', deck, deck.getByRole('button', { name: /^Audio:/ })],
      ['desk-warm', page, page.getByRole('button', { name: 'Raccogli', exact: true })],
    ] satisfies readonly (readonly [string, typeof page, ReturnType<typeof page.getByRole>])[]) {
      const reloadStarted = performance.now();
      await target.reload();
      await expect(landmark).toBeVisible();
      process.stdout.write(JSON.stringify({ rendering: name, ms: performance.now() - reloadStarted }) + '\n');
    }
  } finally {
    // A handler still inside route.fetch when the test ends throws "Test ended" (see docs/agents/e2e-traps.md).
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await phone.close();
  }
});

for (const count of [1000, 5000]) {
  test(`synthetic desk rendering: ${count} rows`, async ({ page }) => {
    // A benchmark with no time budget: under the full parallel e2e queue 5000 rows of 4 KB exceed the default 30 s.
    test.setTimeout(120_000);
    const db = new DatabaseSync(fakeStoragePath('modules', 'lavoro.db'));
    const insert = db.prepare(`INSERT INTO jobs
      (key, comparison_key, title, company, location, site, url, score, total, reasons, categories,
       description, is_remote, details_missing, first_seen)
      VALUES (?, ?, ?, 'Fixture company', 'Torino', 'indeed', ?, 999, 999, '[]', '[]', ?, 0, 0, ?)`);
    try {
      db.exec('BEGIN');
      for (let index = 0; index < count; index++) {
        const key = `render-benchmark-${index}`;
        insert.run(
          key,
          key,
          `Synthetic developer ${index}`,
          `https://example.invalid/${key}`,
          'Typescript developer with salary EUR 30000. '.repeat(100),
          // Top score and a future date: other specs' jobs in the shared fake storage never take a first-page slot.
          Date.now() + 86_400_000,
        );
      }
      db.exec('COMMIT');
      await page.setViewportSize({ width: 3840, height: 2160 });
      const started = performance.now();
      const list = page.waitForResponse((response) => response.url().includes('lavoro.page'));
      await page.goto('/desk/ricerca');
      expect((await list).status()).toBe(200);
      // Measure after data and the render frame, without imposing an invented five-second performance budget.
      await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      const rows = page.getByRole('heading', { name: /^Synthetic developer / });
      await expect(rows).toHaveCount(50);
      await expect(rows.first()).toBeVisible();
      process.stdout.write(
        JSON.stringify({
          rendering: 'desk-thousands',
          count,
          ms: performance.now() - started,
          domElements: await page.locator('*').count(),
        }) + '\n',
      );
      await rows.last().scrollIntoViewIfNeeded();
      await page.getByText('Carico altri annunci').scrollIntoViewIfNeeded();
      await expect(rows).toHaveCount(100);
    } finally {
      if (db.isTransaction) db.exec('ROLLBACK');
      db.exec("DELETE FROM jobs WHERE key LIKE 'render-benchmark-%'");
      db.close();
    }
  });
}
