import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

test('a state read that answers after a push does not bring the old state back', async ({ page }) => {
  let pushed = () => {};
  const push = new Promise<void>((resolve) => {
    pushed = resolve;
  });
  page.on('websocket', (socket) =>
    socket.on('framereceived', ({ payload }) => {
      if (payload.toString().includes('"llmAvailable"')) pushed();
    }),
  );
  await page.route('**/trpc/lavoro.state?*', async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body[0].result.data.pareri = { running: true, done: 4, remaining: 2, reason: null, date: Date.now() };
    await push;
    await route.fulfill({ response, json: body });
  });

  const answered = page.waitForResponse((response) => response.url().includes('/trpc/lavoro.state'));
  await page.goto('/desk/ricerca');
  await (await answered).finished();
  await expect(page.getByRole('button', { name: 'Raccogli', exact: true })).toBeVisible();
  // Two frames: a late answer that wins is on screen by then.
  await page.evaluate(
    () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
  );
  await expect(page.getByText('4 di 6')).toHaveCount(0);
});
