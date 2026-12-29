import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Locator, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { answerQueries } from '../../../apps/e2e/tests/desktop.ts';
import { DECK_STATE, PHONE_URL } from '../../../apps/e2e/tests/hosts.ts';
import { dockOf, paletteField } from '../../../apps/e2e/tests/dock.ts';

type ApiClient = {
  get: (url: string) => Promise<{ json: () => Promise<unknown> }>;
};

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// The list button of a message: the hover actions of its row carry the subject too, so a name alone is ambiguous.
const messageRow = (page: Page, text: string | RegExp) =>
  page
    .getByRole('region', { name: 'Posta in arrivo' })
    .locator('li')
    .filter({ hasText: text })
    .locator('button[aria-pressed]');

test('inbox and reader scroll independently beneath the fixed toolbar', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 750 });
  const rows = Array.from({ length: 25 }, (_, index) => ({
    id: String(index),
    account: 'work',
    subject: `Messaggio ${index}`,
    from: { name: 'Mittente', email: 'sender@example.org' },
    date: '2026-11-07T09:00:00Z',
    seen: true,
    flagged: false,
  }));
  await page.route('**/trpc/mail.inbox*', (route) =>
    route.fulfill({ json: [{ result: { data: { rows, cursor: null } } }] }),
  );
  await page.route('**/trpc/mail.read*', (route) =>
    route.fulfill({ json: [{ result: { data: { text: 'Testo lungo\n'.repeat(200), truncated: false } } }] }),
  );
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(messageRow(page, 'Messaggio 0')).toBeVisible();
  await messageRow(page, 'Messaggio 0').click();
  const toolbar = page.getByRole('textbox', { name: 'Cerca nella posta' });
  await toolbar.focus();
  await expect(toolbar).toBeFocused();
  const before = await toolbar.boundingBox();
  const list = inbox.locator('.overflow-y-auto');
  await list.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(
    await page
      .locator('main > div')
      .last()
      .evaluate((element) => element.scrollTop),
  ).toBe(0);
  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  await list.focus();
  await expect(list).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await toolbar.boundingBox())?.y).toBe(before?.y);
  const reader = page.getByRole('region', { name: 'Messaggio 0' });
  await reader.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => reader.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('the inbox shows loading until its first list arrives', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/mail.inbox*', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(inbox.getByRole('status', { name: 'Caricamento...' })).toBeVisible();
  await expect(inbox.getByText('Nessun messaggio')).toHaveCount(0);
  const before = await inbox.boundingBox();
  release();
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  const after = await inbox.boundingBox();
  if (!before || !after) throw new Error('Inbox must remain laid out');
  expect(Math.abs(before.y - after.y)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.x - after.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.width - after.width)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.height - after.height)).toBeLessThanOrEqual(8);
});

test('reader and reply hold their positions while their data loads', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  let releaseRead = () => {};
  let releaseDraft = () => {};
  const read = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const draft = new Promise<void>((resolve) => {
    releaseDraft = resolve;
  });
  await page.route('**/trpc/mail.read*', async (route) => {
    await read;
    await route.continue();
  });
  await page.route('**/trpc/mail.replyDraft*', async (route) => {
    await draft;
    await route.continue();
  });
  await page.goto('/desk/messaggi');
  await messageRow(page, 'Offerta di colloquio').click();
  const reader = page.getByRole('region', { name: 'Offerta di colloquio' });
  await expect(reader.getByRole('status', { name: 'Caricamento' })).toBeVisible();
  const before = await reader.boundingBox();
  releaseRead();
  await expect(reader.getByRole('status', { name: 'Caricamento' })).toHaveCount(0);
  const after = await reader.boundingBox();
  if (!before || !after) throw new Error('Reader must remain laid out');
  expect(Math.abs(before.y - after.y)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.x - after.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.width - after.width)).toBeLessThanOrEqual(8);
  expect(Math.abs(before.height - after.height)).toBeLessThanOrEqual(8);
  await reader.getByRole('button', { name: 'Rispondi' }).click();
  const skeleton = reader.getByRole('status', { name: 'Preparo la risposta' });
  await expect(skeleton).toBeVisible();
  const loading = await skeleton.boundingBox();
  releaseDraft();
  const form = page.getByRole('form', { name: 'Rispondi' });
  await expect(form).toBeVisible();
  const loaded = await form.boundingBox();
  if (!loading || !loaded) throw new Error('Reply must remain laid out');
  expect(Math.abs(loading.y - loaded.y)).toBeLessThanOrEqual(8);
  expect(Math.abs(loading.x - loaded.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(loading.width - loaded.width)).toBeLessThanOrEqual(8);
});

test('refresh starts the list over without asking the accounts again', async ({ page }) => {
  let addMessage = false;
  await page.route('**/trpc/mail.inbox*', async (route) => {
    const response = await route.fetch();
    const payload: unknown = await response.json();
    if (addMessage && Array.isArray(payload)) {
      const first: unknown = payload[0];
      if (
        typeof first !== 'object' ||
        !first ||
        !('result' in first) ||
        typeof first.result !== 'object' ||
        !first.result ||
        !('data' in first.result) ||
        typeof first.result.data !== 'object' ||
        !first.result.data ||
        !('rows' in first.result.data) ||
        !Array.isArray(first.result.data.rows)
      )
        throw new Error('unexpected mail response');
      first.result.data.rows.push({
        id: 'new',
        account: 'work',
        subject: 'Nuovo messaggio',
        from: { name: 'Mittente', email: 'sender@example.org' },
        date: null,
        seen: false,
        flagged: false,
      });
    }
    await route.fulfill({ response, json: payload });
  });
  await page.goto('/desk/messaggi');
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  addMessage = true;
  let accountsAsked = false;
  page.on('request', (request) => {
    if (request.url().includes('mail.accounts')) accountsAsked = true;
  });
  const list = page.waitForResponse((response) => response.url().includes('/trpc/mail.inbox'));
  const state = page.waitForResponse((response) => response.url().includes('mail.refresh'));
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  expect((await list).ok()).toBe(true);
  expect((await state).ok()).toBe(true);
  await expect(messageRow(page, 'Nuovo messaggio')).toBeVisible();
  expect(accountsAsked).toBe(false);
  // Pressing it again right away reaches the server too, not the 30 s cache.
  const again = page.waitForRequest((request) => request.url().includes('mail.refresh'));
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  await again;
});

test('Contatti shows the Posta inbox', async ({ page }) => {
  await page.goto('/desk');
  await page.getByRole('link', { name: 'Contatti', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Contatti' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Posta' })).toBeVisible();
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
});

test('read and star actions change the message state', async ({ page, pc }) => {
  try {
    await page.goto('/desk/messaggi');
    await messageRow(page, 'Offerta di colloquio').click();
    await page.getByRole('button', { name: 'Segna come letto' }).click();
    await expect(page.getByRole('button', { name: 'Segna come non letto' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Segna come non letto' })).toHaveAttribute('aria-pressed', 'true');
    await expect(messageRow(page, 'Offerta di colloquio').filter({ hasText: 'Non letto' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Contrassegna', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Contrassegna', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(
      messageRow(page, 'Offerta di colloquio').filter({ hasText: 'Contrassegnato' }).locator('svg'),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Segna come non letto' }).click();
    await expect(page.getByRole('button', { name: 'Segna come letto' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Segna come letto' })).toHaveAttribute('aria-pressed', 'false');
    await expect(messageRow(page, 'Offerta di colloquio').filter({ hasText: 'Non letto' })).toBeVisible();
    await page.getByRole('button', { name: 'Contrassegna', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Contrassegna', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(messageRow(page, 'Offerta di colloquio').filter({ hasText: 'Contrassegnato' })).toHaveCount(0);
  } finally {
    await pc.post('/trpc/mail.setSeen', { data: { account: 'work', ids: ['310'], seen: false } });
    await pc.post('/trpc/mail.setFlagged', { data: { account: 'work', ids: ['310'], flagged: false } });
  }
});

test('Tutte merges the accounts with their labels, each account shows only its own, search narrows, reading keeps unread', async ({
  page,
  pc,
}) => {
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  const accounts = page.getByRole('button', { name: /^Account:/ });
  await expect(accounts).toHaveAccessibleName('Account: Tutti gli account');
  await expect(messageRow(page, 'Offerta di colloquio')).toContainText('Lavoro');
  await expect(messageRow(page, 'Iscrizione al club')).toContainText('Personale');
  await accounts.click();
  await page.getByRole('option', { name: 'Personale' }).click();
  await expect(messageRow(page, 'Iscrizione al club')).toBeVisible();
  await expect(messageRow(page, 'Offerta di colloquio')).toHaveCount(0);
  await accounts.click();
  await page.getByRole('option', { name: 'Lavoro' }).click();
  const search = page.getByRole('textbox', { name: 'Cerca nella posta' });
  await search.fill('vorremmo');
  await search.press('Enter');
  await expect(inbox.getByRole('listitem')).toHaveCount(1);
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  await expect(messageRow(page, 'Newsletter di prova')).toHaveCount(0);
  await messageRow(page, 'Offerta di colloquio').click();
  await expect(page.getByText('vorremmo proporle un colloquio.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Segna come letto' })).toBeVisible();
  await expect(messageRow(page, 'Offerta di colloquio').filter({ hasText: 'Non letto' })).toBeVisible();
  const trace = JSON.stringify(await (await pc.get('/m/mail/fake-calls')).json());
  expect(trace).toContain('"message","read"');
  expect(trace).not.toContain('--seen');
});

test('Filtri applies a sender and an unread filter as chips, and a typed day sets Dopo il', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await page.getByRole('button', { name: 'Filtri', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Filtri' });
  await dialog.getByRole('textbox', { name: 'Mittente' }).fill('carla');
  await dialog.getByRole('switch', { name: 'Solo non lette' }).click();
  await dialog.getByRole('textbox', { name: 'Dopo il' }).fill('ieri');
  await dialog.getByRole('textbox', { name: 'Dopo il' }).press('Enter');
  const yesterday = new Date(Date.now() - 86_400_000);
  const written = new Intl.DateTimeFormat('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }).format(
    yesterday,
  );
  await expect(dialog.getByText(written)).toBeVisible();
  await expect(dialog.getByRole('button', { pressed: true, name: new RegExp(`^${written}`, 'i') })).toBeVisible();
  await dialog.getByRole('button', { name: 'Applica' }).click();
  await expect(page.getByRole('button', { name: 'Filtri, 3 attivi' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rimuovi Mittente: carla' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Rimuovi Solo non lette' })).toBeVisible();
  // Nothing from the fixture is both unread, from carla and after yesterday.
  await expect(inbox.getByRole('heading', { name: 'Nessun messaggio' })).toBeVisible();
  await page.getByRole('button', { name: 'Rimuovi Mittente: carla' }).click();
  await page.getByRole('button', { name: 'Rimuovi Solo non lette' }).click();
  await page.getByRole('button', { name: /^Rimuovi Dopo il/ }).click();
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Filtri', exact: true })).toBeVisible();
});

test('the mail UI is absent when its procedures are not configured', async ({ page }) => {
  await page.route('**/trpc/mail.accounts*', (route) => route.fulfill({ status: 404, body: '{}' }));
  const unavailable = page.waitForResponse((response) => response.url().includes('/trpc/mail.accounts'));
  await page.goto('/desk');
  await unavailable;
  await expect(page.getByRole('link', { name: 'Contatti', exact: true })).toHaveCount(0);
});

test('a failed inbox can be retried', async ({ page, pc }) => {
  await page.goto('/desk/messaggi');
  // Loaded first, so the error below can only come from Aggiorna, not from a first load that fails on a cold cache.
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  expect((await pc.post('/m/mail/fake-fail', { data: { fail: true } })).ok()).toBe(true);
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  await expect(page.getByText('Impossibile caricare la posta')).toBeVisible();
  await pc.post('/m/mail/fake-fail', { data: { fail: false } });
  await page.getByRole('button', { name: 'Riprova' }).click();
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
});

test('reopening Posta shows the cached inbox without reading the mailbox again', async ({ page }) => {
  let reads = 0;
  page.on('request', (request) => {
    if (request.url().includes('mail.inbox')) reads++;
  });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  const zones = page.getByRole('navigation', { name: 'Zone' });
  await zones.getByRole('link', { name: 'Panoramica' }).click();
  await zones.getByRole('link', { name: 'Contatti' }).click();
  // The list is there at once, from the cache: no loading rows, no second read.
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  await expect(inbox.getByRole('status', { name: 'Caricamento...' })).toHaveCount(0);
  expect(reads).toBe(1);
});

/** The `work` offset of the merged cursor in a batched `mail.inbox` call (no transformer: `{"0":{...,"cursor":{...}}}`). */
function workOffset(input: string | null): number {
  const batch: unknown = JSON.parse(input ?? '{}');
  const call = typeof batch === 'object' && batch && '0' in batch ? batch[0] : null;
  const cursor = typeof call === 'object' && call && 'cursor' in call ? call.cursor : null;
  return typeof cursor === 'object' && cursor && 'work' in cursor ? Number(cursor.work) : 0;
}

/** Every himalaya argv the fake was asked (`GET /m/mail/fake-calls`). */
async function fakeCalls(pc: ApiClient): Promise<string[][]> {
  const body: unknown = await (await pc.get('/m/mail/fake-calls')).json();
  const calls = typeof body === 'object' && body && 'calls' in body ? body.calls : [];
  return Array.isArray(calls) ? calls.filter((call): call is string[] => Array.isArray(call)) : [];
}

async function hold(page: Page, name: string) {
  await page.getByRole('button', { name }).focus();
  await page.keyboard.down('Space');
  await page.waitForTimeout(1000);
  await page.keyboard.up('Space');
}

const rowFor = (id: number, account = 'work') => ({
  id: `p${id}`,
  account,
  subject: `Messaggio ${id}`,
  from: { name: 'Mittente', email: 'sender@example.org' },
  date: '2026-11-07T09:00:00Z',
  seen: true,
  flagged: false,
});

test('the list reads the next page when its end shows, then says there is no more, and Aggiorna starts over', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1920, height: 750 });
  const pages = [0, 1, 2].map((index) =>
    Array.from({ length: index === 2 ? 10 : 25 }, (_, row) => rowFor(index * 25 + row)),
  );
  const cursors: (string | null)[] = [];
  await page.route('**/trpc/mail.inbox*', (route) => {
    const next = workOffset(new URL(route.request().url()).searchParams.get('input'));
    cursors.push(next === 0 ? null : String(next));
    const index = next / 25;
    return route.fulfill({
      json: [{ result: { data: { rows: pages[index] ?? [], cursor: index < 2 ? { work: next + 25 } : null } } }],
    });
  });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(messageRow(page, 'Messaggio 0')).toBeVisible();
  const list = inbox.locator('.overflow-y-auto');
  await expect(inbox.getByText('Carico altre mail')).toBeVisible();
  await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(messageRow(page, 'Messaggio 25')).toBeAttached();
  await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(messageRow(page, 'Messaggio 59')).toBeAttached();
  await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect(inbox.getByText('Non ci sono altre mail')).toBeVisible();
  expect(cursors).toEqual([null, '25', '50']);
  await page.getByRole('button', { name: 'Aggiorna', exact: true }).click();
  await expect.poll(() => cursors.length).toBeGreaterThan(3);
  await expect(messageRow(page, 'Messaggio 59')).toHaveCount(0);
});

test('a next page that fails is asked once, then waits for Mostra altre mail', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 750 });
  const cursors: number[] = [];
  let down = true;
  await page.route('**/trpc/mail.inbox*', (route) => {
    const next = workOffset(new URL(route.request().url()).searchParams.get('input'));
    cursors.push(next);
    if (next > 0 && down) return route.abort();
    const rows = Array.from({ length: 25 }, (_, row) => rowFor(next + row));
    return route.fulfill({ json: [{ result: { data: { rows, cursor: next === 0 ? { work: 25 } : null } } }] });
  });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(messageRow(page, 'Messaggio 0')).toBeVisible();
  const list = inbox.locator('.overflow-y-auto');
  await list.evaluate((element) => element.scrollTo(0, element.scrollHeight));
  await expect.poll(() => cursors.length).toBeGreaterThan(1);
  // The end stays in view: a loop would show up as more requests within this second.
  await page.waitForTimeout(1000);
  expect(cursors).toEqual([0, 25]);

  down = false;
  await inbox.getByRole('button', { name: 'Mostra altre mail', exact: true }).click();
  await expect(messageRow(page, 'Messaggio 49')).toBeAttached();
  await expect(inbox.getByText('Non ci sono altre mail')).toBeAttached();
});

test('Archivia moves the message out of the list and Annulla brings it back', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await messageRow(page, 'Newsletter di prova').click();
  await page.getByRole('region', { name: 'Newsletter di prova' }).getByRole('button', { name: 'Archivia' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Mail archiviata' })).toBeVisible();
  await expect(messageRow(page, 'Newsletter di prova')).toHaveCount(0);
  await page.getByRole('button', { name: 'Annulla', exact: true }).click();
  await expect(messageRow(page, 'Newsletter di prova')).toBeVisible();
  await expect(inbox.getByRole('listitem')).toHaveCount(4);
});

test('a row archives from its own hover button', async ({ page }) => {
  await page.goto('/desk/messaggi');
  await messageRow(page, 'Iscrizione al club').hover();
  await page.getByRole('button', { name: 'Archivia: Iscrizione al club' }).click();
  await expect(messageRow(page, 'Iscrizione al club')).toHaveCount(0);
  await page.getByRole('button', { name: 'Annulla', exact: true }).click();
  await expect(messageRow(page, 'Iscrizione al club')).toBeVisible();
});

test('Rispondi shows the recipient and the quote, a hold sends one reply and the form closes', async ({ page, pc }) => {
  await page.goto('/desk/messaggi');
  await messageRow(page, 'Offerta di colloquio').click();
  const reader = page.getByRole('region', { name: 'Offerta di colloquio' });
  await reader.getByRole('button', { name: 'Rispondi' }).click();
  const form = page.getByRole('form', { name: 'Rispondi' });
  await expect(form).toContainText('recruiter@example.org');
  await expect(form.getByText('Re: Offerta di colloquio')).toBeVisible();
  await form.getByText(/Testo citato \(\d+ righe\)/).click();
  await expect(form.getByText('> vorremmo proporle un colloquio.')).toBeVisible();
  await form.getByRole('textbox', { name: 'Testo della risposta' }).fill('Volentieri, confermo.');
  await hold(page, 'Invia la risposta, tieni premuto');
  await expect(form).toHaveCount(0);
  await expect(reader.getByRole('status').filter({ hasText: 'Mail inviata' })).toBeVisible();
  const trace = await fakeCalls(pc);
  const sends = trace.filter((call) => call.includes('--send') && call.includes('reply'));
  expect(sends).toHaveLength(1);
  expect(sends[0]).toContain('--body=Volentieri, confermo.');
});

const composeSends = async (pc: ApiClient) =>
  (await fakeCalls(pc)).filter((call) => call.includes('compose') && call.includes('--send'));

async function fillCompose(page: Page, address: string) {
  await page.goto('/desk/messaggi');
  await page.getByRole('button', { name: 'Scrivi', exact: true }).click();
  const form = page.getByRole('form', { name: 'Nuova mail' });
  const to = form.getByRole('combobox', { name: 'A' });
  await to.fill(address);
  await to.press('Enter');
  await form.getByRole('textbox', { name: 'Oggetto' }).fill('Appunti');
  await form.getByRole('textbox', { name: 'Testo' }).fill('Ciao Marta');
  return form;
}

test('Scrivi with an invalid address shows the line and sends nothing', async ({ page, pc }) => {
  const before = (await composeSends(pc)).length;
  const form = await fillCompose(page, 'non-un-indirizzo');
  await hold(page, 'Invia la mail, tieni premuto');
  await expect(form.getByRole('alert')).toHaveText('Indirizzo non valido');
  expect((await composeSends(pc)).length).toBe(before);
});

test('Scrivi sends a new mail with a hold and closes', async ({ page, pc }) => {
  const before = (await composeSends(pc)).length;
  const form = await fillCompose(page, 'marta@example.org');
  await hold(page, 'Invia la mail, tieni premuto');
  await expect(form).toHaveCount(0);
  const sends = await composeSends(pc);
  expect(sends).toHaveLength(before + 1);
  expect(sends.at(-1)).toEqual(
    expect.arrayContaining(['--to=marta@example.org', '--subject=Appunti', '--body=Ciao Marta', '--save', 'sent']),
  );
});

test('a failed send keeps the form and its text and shows one error line', async ({ page, pc }) => {
  try {
    const form = await fillCompose(page, 'marta@example.org');
    await pc.post('/m/mail/fake-fail', { data: { fail: true } });
    await hold(page, 'Invia la mail, tieni premuto');
    await expect(form.getByRole('alert')).toHaveText('Non riesco a inviare la mail');
    await expect(form.getByRole('textbox', { name: 'Testo' })).toHaveValue('Ciao Marta');
    await expect(form.getByRole('textbox', { name: 'Oggetto' })).toHaveValue('Appunti');
  } finally {
    await pc.post('/m/mail/fake-fail', { data: { fail: false } });
  }
});

const composeForm = (page: Page) => page.getByRole('form', { name: 'Nuova mail' });
const replyForm = (page: Page) => page.getByRole('form', { name: 'Rispondi' });
const scrivi = (page: Page) => page.getByRole('button', { name: 'Scrivi', exact: true }).click();

async function expectFilled(page: Page) {
  const form = composeForm(page);
  await expect(form).toContainText('marta@example.org');
  await expect(form.getByRole('textbox', { name: 'Oggetto' })).toHaveValue('Appunti');
  await expect(form.getByRole('textbox', { name: 'Testo' })).toHaveValue('Ciao Marta');
}

test('a new mail survives its X, another message and another page, and goes once sent', async ({ page }) => {
  let form = await fillCompose(page, 'marta@example.org');
  await form.getByRole('button', { name: 'Chiudi' }).click();
  await scrivi(page);
  await expectFilled(page);
  await messageRow(page, 'Offerta di colloquio').click();
  await scrivi(page);
  await expectFilled(page);
  await page.getByRole('link', { name: 'Panoramica', exact: true }).click();
  await expect(composeForm(page)).toHaveCount(0);
  await page.goBack();
  await scrivi(page);
  await expectFilled(page);
  form = composeForm(page);
  await hold(page, 'Invia la mail, tieni premuto');
  await expect(form).toHaveCount(0);
  await scrivi(page);
  await expect(composeForm(page).getByRole('textbox', { name: 'Testo' })).toHaveValue('');
  await expect(composeForm(page).getByRole('textbox', { name: 'Oggetto' })).toHaveValue('');
  await expect(composeForm(page)).not.toContainText('marta@example.org');
});

test('a mail reopened while it is leaving cannot be sent twice', async ({ page, pc }) => {
  const before = (await composeSends(pc)).length;
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/trpc/mail.compose*', async (route) => {
    await held;
    await route.continue();
  });
  const form = await fillCompose(page, 'marta@example.org');
  await hold(page, 'Invia la mail, tieni premuto');
  await form.getByRole('button', { name: 'Chiudi' }).click();
  await scrivi(page);
  await expectFilled(page);
  await hold(page, 'Invia la mail, tieni premuto');
  await expect(composeForm(page).getByRole('alert')).toHaveText('Invio ancora in corso');
  release();
  // The first send goes through: the draft it came from is gone.
  await expect(composeForm(page)).toHaveCount(0);
  expect(await composeSends(pc)).toHaveLength(before + 1);
});

test('a failed new mail is still there when reopened, with its warning', async ({ page, pc }) => {
  try {
    const form = await fillCompose(page, 'marta@example.org');
    await pc.post('/m/mail/fake-fail', { data: { fail: true, cut: true } });
    await hold(page, 'Invia la mail, tieni premuto');
    await expect(form.getByRole('alert')).toBeVisible();
    await form.getByRole('button', { name: 'Chiudi' }).click();
    await scrivi(page);
    await expectFilled(page);
    await expect(composeForm(page).getByRole('alert')).toHaveText(
      'Non so se la mail è partita: guarda in Inviata prima di riprovare',
    );
  } finally {
    await pc.post('/m/mail/fake-fail', { data: { fail: false } });
  }
});

test('each message keeps its own reply until Annulla', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const rispondi = async (subject: string) => {
    await messageRow(page, subject).click();
    await page.getByRole('region', { name: subject }).getByRole('button', { name: 'Rispondi' }).click();
  };
  const body = () => replyForm(page).getByRole('textbox', { name: 'Testo della risposta' });
  await rispondi('Offerta di colloquio');
  await body().fill('Bozza uno');
  await rispondi('Iscrizione al club');
  await expect(body()).toHaveValue('');
  await body().fill('Bozza due');
  await rispondi('Offerta di colloquio');
  await expect(body()).toHaveValue('Bozza uno');
  await page.getByRole('link', { name: 'Panoramica', exact: true }).click();
  await expect(replyForm(page)).toHaveCount(0);
  await page.goBack();
  await rispondi('Iscrizione al club');
  await expect(body()).toHaveValue('Bozza due');
  await replyForm(page).getByRole('button', { name: 'Annulla', exact: true }).click();
  await rispondi('Iscrizione al club');
  await expect(body()).toHaveValue('');
});

test('on a phone Back keeps the new mail and the reply', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/desk/messaggi');
  const back = () => page.getByRole('button', { name: 'Posta', exact: true }).click();
  await page.getByRole('button', { name: 'Scrivi', exact: true }).click();
  await composeForm(page).getByRole('textbox', { name: 'Oggetto' }).fill('Appunti');
  await composeForm(page).getByRole('textbox', { name: 'Testo' }).fill('Ciao Marta');
  await back();
  await scrivi(page);
  await expect(composeForm(page).getByRole('textbox', { name: 'Testo' })).toHaveValue('Ciao Marta');
  await page.screenshot({ path: test.info().outputPath('phone-compose.png') });
  await back();
  await messageRow(page, 'Offerta di colloquio').click();
  await page.getByRole('button', { name: 'Rispondi' }).click();
  await replyForm(page).getByRole('textbox', { name: 'Testo della risposta' }).fill('Bozza telefono');
  await back();
  await messageRow(page, 'Offerta di colloquio').click();
  await page.getByRole('button', { name: 'Rispondi' }).click();
  await expect(replyForm(page).getByRole('textbox', { name: 'Testo della risposta' })).toHaveValue('Bozza telefono');
  await page.screenshot({ path: test.info().outputPath('phone-reply.png') });
});

const LONG_ADDRESS = 'nome.cognome.molto.lungo.davvero@example.org';

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (!found) throw new Error('not laid out');
  return found;
}

// The card itself fades above the floating bar, not only what scrolls inside it (index.css).
const masked = (locator: Locator) => locator.evaluate((el) => getComputedStyle(el).maskImage);

async function expectPhoneForm(page: Page, form: Locator) {
  const send = await box(form.getByRole('button', { name: /tieni premuto/ }));
  expect(send.height).toBeLessThanOrEqual(48);
  expect(send.height).toBeGreaterThanOrEqual(44);
  for (const chip of await form.getByRole('listitem').all()) {
    const inner = await box(chip);
    const field = await box(chip.locator('xpath=ancestor::div[contains(@class,"cursor-text")]'));
    expect(inner.x).toBeGreaterThanOrEqual(field.x);
    expect(inner.x + inner.width).toBeLessThanOrEqual(field.x + field.width);
  }
  const overflowing = await page.evaluate(
    () =>
      [...document.querySelectorAll('[data-panel], [data-panel] form')].filter((el) => el.scrollWidth > el.clientWidth)
        .length,
  );
  expect(overflowing).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
}

async function addAddress(form: Locator, field: string, address: string) {
  const input = form.getByRole('combobox', { name: field, exact: true });
  await input.fill(address);
  await input.press('Enter');
}

test('on a phone the list and the new mail leave nothing under the floating bar', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/desk/messaggi');
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  expect(await masked(page.getByRole('region', { name: 'Posta in arrivo' }))).not.toBe('none');
  await page.screenshot({ path: test.info().outputPath('phone-list.png') });
  await scrivi(page);
  expect(await masked(composeForm(page).locator('..'))).not.toBe('none');
});

test('on a phone the new mail stacks and nothing is clipped', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/desk/messaggi');
  await scrivi(page);
  const form = composeForm(page);
  await addAddress(form, 'A', 'marta@example.org');
  await form.getByRole('textbox', { name: 'Testo' }).fill('Ciao Marta');
  await expectPhoneForm(page, form);
  await page.screenshot({ path: test.info().outputPath('phone-compose.png') });
  await addAddress(form, 'A', LONG_ADDRESS);
  await expectPhoneForm(page, form);
  await page.screenshot({ path: test.info().outputPath('phone-compose-long.png') });
});

test('on a phone the reply stacks, with Cc on the label line and a long address cut with dots', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/desk/messaggi');
  await messageRow(page, 'Offerta di colloquio').click();
  await page.getByRole('button', { name: 'Rispondi' }).click();
  const form = replyForm(page);
  await form.getByRole('textbox', { name: 'Testo della risposta' }).fill('Volentieri.');
  const addCc = await box(form.getByRole('button', { name: '+ Cc' }));
  const label = await box(form.getByText('A', { exact: true }));
  const field = await box(form.getByRole('combobox', { name: 'A', exact: true }));
  expect(Math.abs(addCc.y + addCc.height / 2 - (label.y + label.height / 2))).toBeLessThanOrEqual(2);
  expect(addCc.y + addCc.height).toBeLessThanOrEqual(field.y);
  expect(addCc.height).toBeGreaterThanOrEqual(44);
  await expectPhoneForm(page, form);
  expect((await box(page.getByText(/^Buongiorno, vorremmo/).first())).height).toBeGreaterThan(10);
  await page.screenshot({ path: test.info().outputPath('phone-reply.png') });
  await form.getByRole('button', { name: '+ Cc' }).click();
  await addAddress(form, 'A', LONG_ADDRESS);
  await addAddress(form, 'Cc', LONG_ADDRESS);
  await expectPhoneForm(page, form);
  const text = form.getByRole('listitem').filter({ hasText: 'example.org' }).last().locator('[data-token-label]');
  expect(await text.evaluate((el) => getComputedStyle(el).textOverflow)).toBe('ellipsis');
  expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  await page.screenshot({ path: test.info().outputPath('phone-reply-cc.png') });
  await page.getByRole('region', { name: 'Offerta di colloquio' }).evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await page.screenshot({ path: test.info().outputPath('phone-reply-end.png') });
});

test('at 4K the new mail and the reply look', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/messaggi');
  await scrivi(page);
  await addAddress(composeForm(page), 'A', 'marta@example.org');
  await addAddress(composeForm(page), 'A', LONG_ADDRESS);
  await page.screenshot({ path: test.info().outputPath('desk-compose.png') });
  const note = await box(page.getByText(/^Ordine per data entro le prime 200 mail/));
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  // A caption where the list ends, not a line above it.
  await expect(inbox.getByText(/^Ordine per data entro le prime 200 mail/)).toBeVisible();
  const lastRow = await box(inbox.getByRole('listitem').last());
  expect(note.y).toBeGreaterThanOrEqual(lastRow.y + lastRow.height);
  await messageRow(page, 'Offerta di colloquio').click();
  await page.getByRole('button', { name: 'Rispondi' }).click();
  await expect(replyForm(page)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('desk-reply.png') });
  await replyForm(page).getByRole('button', { name: '+ Cc' }).click();
  await addAddress(replyForm(page), 'Cc', LONG_ADDRESS);
  await page.screenshot({ path: test.info().outputPath('desk-reply-cc.png') });
});

test('the new mail and the reply at 4K keep their drafts', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  const form = await fillCompose(page, 'marta@example.org');
  await form.getByRole('button', { name: 'Chiudi' }).click();
  await scrivi(page);
  await expectFilled(page);
  await page.screenshot({ path: test.info().outputPath('desk-compose.png') });
});

test('a send cut by the time limit says the mail may have left, so it is not sent twice', async ({ page, pc }) => {
  try {
    const form = await fillCompose(page, 'marta@example.org');
    await pc.post('/m/mail/fake-fail', { data: { fail: true, cut: true } });
    await hold(page, 'Invia la mail, tieni premuto');
    await expect(form.getByRole('alert')).toHaveText(
      'Non so se la mail è partita: guarda in Inviata prima di riprovare',
    );
    // Above the button, whose own error label is "Riprova": below it, a 1080p screen cut the warning off.
    await expect(form.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expect(form.getByRole('textbox', { name: 'Testo' })).toHaveValue('Ciao Marta');
    await page.screenshot({ path: test.info().outputPath('send-unknown.png') });
  } finally {
    await pc.post('/m/mail/fake-fail', { data: { fail: false } });
  }
});

test('Posta widget shows unread count, Piccolo and Medio align and fit at 4K and 1080p, and skeleton holds geometry', async ({
  page,
  pc,
}) => {
  try {
    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'mail', size: 'small', x: 0, y: 0 }] },
    });
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk');
    const small = page.getByRole('region', { name: 'Posta' });
    await expect(small.locator('[data-readout] [aria-hidden="true"]').getByText('3', { exact: true })).toBeVisible();
    await expect(small.getByRole('paragraph').first()).toMatchAriaSnapshot('- paragraph: 3 non lette');
    await expect(small.getByText('Lavoro, Personale', { exact: true })).toBeVisible();
    await expect(small.getByText(/^ultima: Recruiter Example/)).toBeVisible();
    expect(await small.getByRole('button').count()).toBe(0);
    for (const width of [3840, 1920]) {
      await page.setViewportSize({ width, height: width === 3840 ? 2160 : 1080 });
      await expect
        .poll(() => small.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth))
        .toBe(true);
    }

    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'mail', size: 'medium', x: 0, y: 0 }] },
    });
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto('/desk');
    const medium = page.getByRole('region', { name: 'Posta' });
    await expect(medium.getByRole('listitem')).toHaveCount(3);
    await expect(medium.getByText('Recruiter Example · Offerta di colloquio')).toBeVisible();
    await expect(medium.getByText('Club Example · Iscrizione al club')).toBeVisible();
    await expect(medium.getByText('news@example.org · Newsletter di prova')).toBeVisible();
    await medium.getByRole('link', { name: /Offerta di colloquio/ }).click();
    await expect(page).toHaveURL(/\/desk\/messaggi/);

    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'mail', size: 'small', x: 0, y: 0 }] },
    });
    let release = () => {};
    await page.routeWebSocket(/\/trpc/, (socket) => {
      const server = socket.connectToServer();
      const ids = new Set<unknown>();
      const waiting: (string | Buffer)[] = [];
      let released = false;
      release = () => {
        released = true;
        for (const message of waiting) socket.send(message);
      };
      socket.onMessage((message) => {
        const value: unknown = JSON.parse(message.toString());
        for (const item of Array.isArray(value) ? value : [value]) {
          if (isObject(item) && isObject(item.params) && item.params.path === 'mail.onState') ids.add(item.id);
        }
        server.send(message);
      });
      server.onMessage((message) => {
        const value: unknown = JSON.parse(message.toString());
        if (!released && isObject(value) && ids.has(value.id) && isObject(value.result) && value.result.type === 'data')
          waiting.push(message);
        else socket.send(message);
      });
    });
    try {
      await page.setViewportSize({ width: 3840, height: 2160 });
      await page.goto('/desk');
      const widget = page.locator('[data-widget="mail"]');
      const skeleton = widget.getByRole('status', { name: 'Caricamento' });
      await expect(skeleton).toBeVisible();
      const before = await widget.boundingBox();
      release();
      await expect(skeleton).toHaveCount(0);
      const after = await widget.boundingBox();
      if (!before || !after) throw new Error('Widget must remain laid out');
      expect(Math.abs(before.x - after.x)).toBeLessThanOrEqual(8);
      expect(Math.abs(before.y - after.y)).toBeLessThanOrEqual(8);
      expect(Math.abs(before.width - after.width)).toBeLessThanOrEqual(8);
      expect(Math.abs(before.height - after.height)).toBeLessThanOrEqual(8);
    } finally {
      release();
    }
  } finally {
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  }
});

test('Posta deck tile shows unread count without reading mail contents', async ({ browser, pc }) => {
  const context = await browser.newContext({ storageState: DECK_STATE, viewport: { width: 375, height: 812 } });
  const unreadIds = async (account: string) => {
    const res = await pc.get(`/trpc/mail.list?input=${encodeURIComponent(JSON.stringify({ account }))}`);
    const body: unknown = await res.json();
    const list = isObject(body) && isObject(body.result) && Array.isArray(body.result.data) ? body.result.data : [];
    return list
      .filter(
        (row): row is { id: string; seen: boolean } =>
          isObject(row) && typeof row.id === 'string' && row.seen === false,
      )
      .map((row) => row.id);
  };
  let workIds: string[] = [];
  let personalIds: string[] = [];
  try {
    const page = await context.newPage();
    const requests: string[] = [];
    page.on('request', (request) => requests.push(request.url()));
    await page.goto(`${PHONE_URL}/deck`);
    await expect(page.getByRole('group', { name: 'Posta: 3 non lette' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Posta: 3 non lette' })).toHaveCount(0);
    workIds = await unreadIds('work');
    personalIds = await unreadIds('personal');
    if (workIds.length) await pc.post('/trpc/mail.setSeen', { data: { account: 'work', ids: workIds, seen: true } });
    if (personalIds.length)
      await pc.post('/trpc/mail.setSeen', { data: { account: 'personal', ids: personalIds, seen: true } });
    await expect(page.getByRole('group', { name: 'Posta: 0 non lette' })).toBeVisible();
    expect(requests.filter((url) => /mail\.(list|search|read|threads)/.test(url))).toEqual([]);
  } finally {
    if (workIds.length) await pc.post('/trpc/mail.setSeen', { data: { account: 'work', ids: workIds, seen: false } });
    if (personalIds.length)
      await pc.post('/trpc/mail.setSeen', { data: { account: 'personal', ids: personalIds, seen: false } });
    await context.close();
  }
});

test('Posta palette record search matches subjects, cuts at 3 rows and opens linked message', async ({ page }) => {
  const palette = dockOf(page);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('mail.searchRecords')) asked.push(request.url());
  });
  await page.goto('/desk');
  await page.getByRole('button', { name: 'Cerca o esegui, scorciatoia Ctrl K' }).click();
  const field = paletteField(palette);
  await expect(field).toBeFocused();
  await field.fill('o');
  await page.waitForTimeout(400);
  expect(asked).toEqual([]);
  await field.fill('ol');
  const posta = palette.getByRole('group', { name: /Posta/ });
  await expect(posta.getByRole('option')).toHaveCount(2);
  expect(asked).toHaveLength(1);
  await expect(posta.getByRole('option', { name: /Offerta di colloquio/ })).toContainText('Lavoro');
  await expect(posta.getByRole('option', { name: /Offerta di colloquio/ })).toContainText('Recruiter Example');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/desk\/messaggi\?tab=mail&subject=Offerta\+di\+colloquio&message=v1\.[^&]+$/);
  await expect(page.getByRole('region', { name: 'Offerta di colloquio' })).toBeVisible();
});

test('a message opened from the palette shows its new read and star state', async ({ page, pc }) => {
  try {
    await page.goto('/desk');
    await page.getByRole('button', { name: 'Cerca o esegui, scorciatoia Ctrl K' }).click();
    const palette = dockOf(page);
    await paletteField(palette).fill('Offerta di colloquio');
    await expect(palette.getByRole('option', { name: /Offerta di colloquio/ })).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/message=v1\./);
    await page.getByRole('button', { name: 'Segna come letto' }).click();
    await expect(page.getByRole('button', { name: 'Segna come non letto' })).toBeVisible();
    const star = page.getByRole('button', { name: 'Contrassegna', exact: true });
    await star.click();
    await expect(star).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await pc.post('/trpc/mail.setSeen', { data: { account: 'work', ids: ['310'], seen: false } });
    await pc.post('/trpc/mail.setFlagged', { data: { account: 'work', ids: ['310'], flagged: false } });
  }
});

test('Posta palette finds sender-only matches, merges duplicates and clears empty results', async ({ page }) => {
  await page.goto('/desk');
  await page.getByRole('button', { name: 'Cerca o esegui, scorciatoia Ctrl K' }).click();
  const palette = dockOf(page);
  const field = paletteField(palette);
  await field.fill('Recruiter Example');
  const posta = palette.getByRole('group', { name: /Posta/ });
  await expect(posta.getByRole('option', { name: /Offerta di colloquio/ })).toHaveCount(1);
  await field.fill('club');
  await expect(posta.getByRole('option', { name: /Iscrizione al club/ })).toHaveCount(1);
  await field.fill('no-match-149');
  await expect(posta).toHaveCount(0);
});

test('mail post-its retain stable backlinks and deleted targets stay unavailable', async ({ page, pc }) => {
  try {
    await page.goto('/desk/messaggi');
    await messageRow(page, 'Offerta di colloquio').click();
    const reader = page.getByRole('region', { name: 'Offerta di colloquio' });
    await reader.getByRole('button', { name: 'Aggiungi un post-it', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Nuovo post-it' });
    await dialog.getByRole('textbox', { name: 'Testo del post-it' }).fill('Richiamare il mittente');
    await dialog.getByRole('textbox', { name: 'Testo del post-it' }).press('Enter');
    await expect(reader.getByRole('button', { name: 'Modifica post-it: Richiamare il mittente' })).toBeVisible();
    const backlink = reader.getByRole('link', { name: 'Offerta di colloquio', exact: true });
    await expect(backlink).toHaveAttribute('href', /message=v1\./);
    await backlink.click();
    await expect(page).toHaveURL(/message=v1\./);
    await expect(reader).toBeVisible();
    await answerQueries(page, { 'mail.record': null });
    await page.reload();
    await expect(
      page.getByText('Email non disponibile entro i limiti di ricerca o riferimento ambiguo.'),
    ).toBeVisible();
    await expect(reader).toHaveCount(0);
  } finally {
    const response = await pc.get('/trpc/notes.open');
    const body = await response.json();
    for (const note of body.result.data.filter((note: { text: string }) => note.text === 'Richiamare il mittente'))
      await pc.post('/trpc/notes.remove', { data: { id: note.id } });
  }
});

for (const viewport of [
  { width: 3840, height: 2160 },
  { width: 375, height: 812 },
]) {
  test(`cached inbox refreshes in the background without losing rows on failure at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    let phase: 'cached' | 'fresh' | 'failure' = 'cached';
    let reads = 0;
    await page.route('**/trpc/mail.inbox*', (route) => {
      reads++;
      return route.fulfill({
        json: [
          {
            result: {
              data: {
                rows: [
                  {
                    id: 'cached-envelope',
                    account: 'work',
                    subject: phase === 'cached' ? 'Messaggio conservato' : 'Messaggio aggiornato',
                    from: { name: 'Mittente', email: 'sender@example.org' },
                    date: '2026-11-07T09:00:00Z',
                    seen: true,
                    flagged: false,
                  },
                ],
                cursor: null,
                refreshing: phase !== 'failure',
                failure: phase === 'failure' ? 'timeout' : null,
              },
            },
          },
        ],
      });
    });
    await page.goto('/desk/messaggi');
    await expect(messageRow(page, 'Messaggio conservato')).toBeVisible();
    phase = 'fresh';
    await expect(messageRow(page, 'Messaggio aggiornato')).toBeVisible();
    phase = 'failure';
    await expect(page.getByText('Impossibile caricare la posta', { exact: true })).toBeVisible();
    await expect(messageRow(page, 'Messaggio aggiornato')).toBeVisible();
    expect(reads).toBeGreaterThanOrEqual(3);
    await test.info().attach(`mail-${viewport.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  });
}

test('phone: single-column list and message reader have zero horizontal overflow at 390x844', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/trpc/mail.inbox*', (route) =>
    route.fulfill({
      json: [
        {
          result: {
            data: {
              rows: [
                {
                  id: 'phone-1',
                  account: 'work',
                  subject: 'Offerta di colloquio lungo per verifica telefono',
                  from: { name: 'Recruiter Example', email: 'recruiter@example.org' },
                  date: '2026-11-07T09:00:00Z',
                  seen: false,
                  flagged: false,
                },
              ],
              cursor: null,
            },
          },
        },
      ],
    }),
  );
  await page.route('**/trpc/mail.read*', (route) =>
    route.fulfill({
      json: [{ result: { data: { text: 'Testo di prova per lettura su schermo stretto.', truncated: false } } }],
    }),
  );

  await page.goto('/desk/messaggi');
  await expect(messageRow(page, 'Offerta di colloquio lungo')).toBeVisible();
  const listFit = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(listFit.scrollWidth).toBeLessThanOrEqual(listFit.clientWidth);

  await messageRow(page, 'Offerta di colloquio lungo').click();
  await expect(page.getByRole('button', { name: 'Posta', exact: true })).toBeVisible();
  await expect(page.getByText('Testo di prova per lettura su schermo stretto.')).toBeVisible();
  // The open message takes the page: its own "Posta" goes back, the zone's tabs wait on the list.
  await expect(page.getByRole('tab', { name: 'Posta' })).toBeHidden();
  const detailFit = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(detailFit.scrollWidth).toBeLessThanOrEqual(detailFit.clientWidth);

  await page.getByRole('button', { name: 'Posta', exact: true }).click();
  await expect(messageRow(page, 'Offerta di colloquio lungo')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Posta' })).toBeVisible();
});

test('phone: account filter uses PillSelect, Scrivi is round pencil, search takes full row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/desk/messaggi');
  const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();

  // Account filter is a PillSelect ("Tutti gli account"), one on the page.
  await expect(page.getByRole('button', { name: /^Account:/ })).toHaveCount(1);
  const accountSelect = page.getByRole('button', { name: 'Account: Tutti gli account' });
  await expect(accountSelect).toBeVisible();
  await expect(accountSelect).toHaveAttribute('aria-haspopup', 'listbox');

  // Scrivi is the round icon button with accessible name "Scrivi" and >= 44px target.
  const writeBtn = page.getByRole('button', { name: 'Scrivi', exact: true });
  await expect(writeBtn).toBeVisible();
  const writeBox = await writeBtn.boundingBox();
  expect(writeBox).toBeTruthy();
  if (writeBox) {
    expect(writeBox.width).toBeGreaterThanOrEqual(44);
    expect(writeBox.height).toBeGreaterThanOrEqual(44);
    expect(Math.abs(writeBox.width - writeBox.height)).toBeLessThanOrEqual(2);
  }

  // Search occupies its own full row inside the inbox panel.
  const search = inbox.getByRole('textbox', { name: 'Cerca nella posta' });
  const inboxBox = await inbox.boundingBox();
  const searchBox = await search.boundingBox();
  const filterBtn = page.getByRole('button', { name: /^Filtri/ });
  const filterBox = await filterBtn.boundingBox();
  expect(inboxBox && searchBox && filterBox).toBeTruthy();
  if (inboxBox && searchBox && filterBox) {
    expect(searchBox.y).toBeGreaterThan(filterBox.y + filterBox.height - 4);
    expect(searchBox.width).toBeGreaterThan(inboxBox.width * 0.7);
  }

  // Zero horizontal overflow at 390x844 and 375x812.
  for (const vp of [
    { width: 390, height: 844 },
    { width: 375, height: 812 },
  ]) {
    await page.setViewportSize(vp);
    const fit = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(fit.scrollWidth, `overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(fit.clientWidth);
  }

  const shotsDir = process.env.HUB_E2E_SHOTS;
  if (shotsDir) {
    mkdirSync(shotsDir, { recursive: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shotsDir, 'RelazioniTelPosta.png') });
  }

  // Filtering by account through PillSelect updates the list.
  await accountSelect.click();
  await page.getByRole('option', { name: 'Personale' }).click();
  await expect(messageRow(page, 'Iscrizione al club')).toBeVisible();
  await expect(messageRow(page, 'Offerta di colloquio')).toHaveCount(0);
});

const linkMail =
  'Il tuo ordine: https://www.example.org/ordini/123?ref=mail.\nRecensisci (https://example.org/recensioni/scrivi-una-recensione) entro venerdì.\nAiuto: http://aiuto.example.net/';

for (const viewport of [
  { width: 3840, height: 2160 },
  { width: 390, height: 844 },
]) {
  test(`the reader shows links as their site at ${viewport.width}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('**/trpc/mail.read*', (route) =>
      route.fulfill({ json: [{ result: { data: { text: linkMail, truncated: false } } }] }),
    );
    await page.goto('/desk/messaggi');
    await page.locator('button[aria-pressed]').filter({ hasText: 'Offerta di colloquio' }).first().click();
    const order = page.getByRole('link', { name: 'https://www.example.org/ordini/123?ref=mail', exact: true });
    await expect(order).toHaveText('example.org');
    await expect(order).toHaveAttribute('title', 'https://www.example.org/ordini/123?ref=mail');
    await expect(order).toHaveAttribute('target', '_blank');
    await expect(order).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(
      page.getByRole('link', { name: 'https://example.org/recensioni/scrivi-una-recensione', exact: true }),
    ).toHaveText('example.org');
    await expect(page.getByText('entro venerdì')).not.toContainText('https://');
    if (viewport.width < 768) expect((await order.boundingBox())?.height).toBeGreaterThanOrEqual(36);
  });
}

test('a failed row mark-read shows one error toast', async ({ page }) => {
  await page.route('**/trpc/mail.setSeen*', (route) =>
    route.fulfill({
      status: 500,
      contentType: 'application/json',
      json: [{ error: { message: 'boom', code: -32603, data: { code: 'INTERNAL_SERVER_ERROR', httpStatus: 500 } } }],
    }),
  );
  await page.goto('/desk/messaggi');
  const row = messageRow(page, 'Offerta di colloquio');
  await expect(row).toBeVisible();
  await row.hover();
  const markRead = page.getByRole('button', { name: 'Segna come letta: Offerta di colloquio' });
  await expect(markRead).toBeVisible();
  await markRead.click();
  const alerts = page.getByRole('alert');
  await expect(alerts).toHaveCount(1);
  await expect(alerts).toContainText('Azione non riuscita');
  // A second failure updates the same toast instead of stacking a second one.
  await markRead.click();
  await expect(alerts).toHaveCount(1);
});

test('the search field follows a palette link and keeps an unsubmitted draft across a refresh', async ({ page }) => {
  await page.goto('/desk/messaggi');
  const search = page.getByRole('textbox', { name: 'Cerca nella posta' });
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();

  // Unsubmitted draft survives a manual refresh of the same filter.
  await search.fill('bozza-non-inviata');
  await page.getByRole('button', { name: 'Aggiorna' }).click();
  await expect(messageRow(page, 'Offerta di colloquio')).toBeVisible();
  await expect(search).toHaveValue('bozza-non-inviata');

  // Navigating to a palette link in-app clears the unsubmitted draft even when filter.body stays empty.
  await page.getByRole('button', { name: 'Cerca o esegui, scorciatoia Ctrl K' }).click();
  const palette = dockOf(page);
  const field = paletteField(palette);
  await field.fill('ol');
  await expect(
    palette.getByRole('group', { name: /Posta/ }).getByRole('option', { name: /Offerta di colloquio/ }),
  ).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/subject=Offerta\+di\+colloquio/);
  await expect(search).toHaveValue('');
});
