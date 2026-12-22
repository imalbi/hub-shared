// The private folder cannot resolve `@playwright/test`, so the request type comes through the shared fixtures.
import type { APIRequestContext } from '../../../apps/e2e/tests/fixtures.ts';

export async function holdButton(
  page: { mouse: { down(): Promise<void>; up(): Promise<void> }; waitForTimeout(ms: number): Promise<void> },
  button: { hover(): Promise<void> },
) {
  await button.hover();
  await page.mouse.down();
  await page.waitForTimeout(1200);
  await page.mouse.up();
}

/** Reading a linked thread stores its sender as an address of the application: left there, later specs would see it. */
export async function clearThreadAddresses(pc: APIRequestContext) {
  const input = encodeURIComponent(JSON.stringify({ key: 'fake-interview-key' }));
  const result = await (await pc.get(`/trpc/lavoro.addresses.list?input=${input}`)).json();
  for (const row of result.result.data)
    if (row.origin === 'thread')
      await pc.post('/trpc/lavoro.addresses.remove', { data: { key: 'fake-interview-key', address: row.address } });
}
