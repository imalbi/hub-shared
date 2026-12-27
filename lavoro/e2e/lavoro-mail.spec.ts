import { dockOf } from '../../../apps/e2e/tests/dock.ts';
import { revokeDevices } from '../../../apps/e2e/tests/desktop.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { PHONE_URL, SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { buildServer } from '../../../apps/server/src/server.ts';
import { emptyConfig } from '../../../apps/server/src/core/config.ts';
import { createFakeDesktop } from '../../../apps/server/src/testing/fake-desktop.ts';
import { holdButton } from './support.ts';

test('mail suggestions, explicit links, reading and waiting segments', async ({ page, pc }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  let releaseThreads = () => {};
  let releaseRead = () => {};
  const threadsPending = new Promise<void>((resolve) => {
    releaseThreads = resolve;
  });
  const readPending = new Promise<void>((resolve) => {
    releaseRead = resolve;
  });
  const post = (name: string, data: object) => pc.post(`/trpc/lavoro.${name}`, { data });
  const appliedAt = Date.UTC(2026, 10, 8, 12);
  const original = (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs;
  const originalInterview = original.find((job: { key: string }) => job.key === 'fake-interview-key').application;
  const originalRejected = original.find((job: { key: string }) => job.key === 'fake-rejected-key').application;
  await post('edit', { key: 'fake-interview-key', job: { company: 'Offerta' } });
  await post('setApplication', { key: 'fake-interview-key', appliedAt, status: 'interviewing', closedAt: null });
  await post('setApplication', { key: 'fake-rejected-key', appliedAt, status: 'pending', closedAt: null });
  try {
    await page.clock.setFixedTime(new Date('2026-11-16T12:00:00Z'));
    await page.route('**/trpc/mail.threads*', async (route) => {
      await threadsPending;
      await route.fulfill({
        json: [
          {
            result: {
              data: {
                threads: [
                  {
                    account: 'work',
                    messageId: 'offer@example.org',
                    thread: {
                      messageId: 'offer@example.org',
                      waiting: true,
                      messages: [
                        {
                          mailbox: 'inbox',
                          id: '310',
                          messageId: 'offer@example.org',
                          inReplyTo: [],
                          subject: 'Offerta di colloquio',
                          date: '2026-11-07T09:00:00Z',
                        },
                        {
                          mailbox: 'sent',
                          id: '43',
                          messageId: 'followup@example.org',
                          inReplyTo: ['offer@example.org'],
                          subject: 'Re: Offerta di colloquio',
                          date: '2026-11-07T14:00:00Z',
                        },
                      ],
                    },
                  },
                ],
                truncated: false,
                after: '2026-09-09',
              },
            },
          },
        ],
      });
    });
    await page.route('**/trpc/mail.read*', async (route) => {
      await readPending;
      await route.continue();
    });
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    const detail = page.locator('dialog[open]').first();
    await detail.getByRole('button', { name: 'Collega mail' }).click();
    const connect = page.getByRole('dialog', { name: 'Collega mail' });
    await expect(connect.getByRole('button', { name: /Offerta di colloquio/ }).first()).toBeVisible();
    const before = await pc.get(
      `/trpc/lavoro.links.list?input=${encodeURIComponent(JSON.stringify({ key: 'fake-interview-key' }))}`,
    );
    expect((await before.json()).result.data).toHaveLength(0);
    const calls: string[][] = (await (await pc.get('/m/mail/fake-calls')).json()).calls;
    for (const mailbox of ['INBOX', 'sent'])
      for (const field of ['from', 'subject']) {
        expect(
          calls.some(
            (args) =>
              args.includes('search') &&
              args.includes(mailbox) &&
              args.includes(field) &&
              args.includes('"Offerta"') &&
              args.includes('2026-11-05'),
          ),
        ).toBeTruthy();
      }
    await connect.getByRole('searchbox', { name: 'Cerca mail' }).fill('Carla');
    await expect(connect.getByRole('button', { name: /Re: Domanda sul ruolo/ })).toBeVisible();
    await connect.getByRole('searchbox', { name: 'Cerca mail' }).fill('');
    await expect(connect.getByRole('button', { name: /Offerta di colloquio/ }).first()).toBeVisible();
    await connect
      .getByRole('button', { name: /Offerta di colloquio/ })
      .first()
      .click();
    await expect(connect).toBeHidden();
    const loadingThreads = detail.getByRole('status', { name: 'Caricamento delle conversazioni' });
    await expect(loadingThreads).toBeVisible();
    const threadsBox = await loadingThreads.boundingBox();
    releaseThreads();
    await expect(detail.getByText('Ultimo messaggio inviato')).toBeVisible();
    const conversations = await detail.getByRole('list', { name: 'Conversazioni' }).boundingBox();
    if (!threadsBox || !conversations) throw new Error('Mail conversations must be laid out');
    expect(Math.abs(threadsBox.y - conversations.y)).toBeLessThanOrEqual(8);
    expect(Math.abs(threadsBox.x - conversations.x)).toBeLessThanOrEqual(8);
    expect(Math.abs(threadsBox.width - conversations.width)).toBeLessThanOrEqual(8);
    await detail.getByRole('button', { name: 'Leggi: Offerta di colloquio' }).click();
    const loadingRead = detail.getByRole('status', { name: 'Caricamento delle conversazioni' });
    await expect(loadingRead).toBeVisible();
    const readBox = await loadingRead.boundingBox();
    releaseRead();
    await expect(detail.getByText('Buongiorno, vorremmo proporle un colloquio.', { exact: false })).toBeVisible();
    const messageBox = await detail
      .getByText('Buongiorno, vorremmo proporle un colloquio.', { exact: false })
      .boundingBox();
    if (!readBox || !messageBox) throw new Error('Mail message must be laid out');
    expect(Math.abs(readBox.y - messageBox.y)).toBeLessThanOrEqual(8);
    expect(Math.abs(readBox.x - messageBox.x)).toBeLessThanOrEqual(8);
    expect(Math.abs(readBox.width - messageBox.width)).toBeLessThanOrEqual(8);
    const afterRead: string[][] = (await (await pc.get('/m/mail/fake-calls')).json()).calls;
    expect(afterRead.some((args) => args.includes('read') && args.includes('310'))).toBeTruthy();
    expect(afterRead.flat()).not.toContain('--seen');
    await detail.getByRole('button', { name: 'Chiudi', exact: true }).click();
    await expect(detail).not.toBeVisible();
    await expect(
      page.getByRole('tabpanel', { name: 'Candidature' }).getByRole('heading', { name: 'Principal Engineer' }),
    ).toBeVisible();
  } finally {
    await post('links.remove', {
      key: 'fake-interview-key',
      account: 'work',
      messageId: 'offer@example.org',
      confirmed: true,
    });
    await post('edit', { key: 'fake-interview-key', job: { company: 'Next Wave' } });
    await post('setApplication', {
      key: 'fake-interview-key',
      appliedAt: originalInterview.appliedAt,
      status: originalInterview.status,
      closedAt: originalInterview.closedAt,
    });
    await post('setApplication', {
      key: 'fake-rejected-key',
      appliedAt: originalRejected.appliedAt,
      status: originalRejected.status,
      closedAt: originalRejected.closedAt,
    });
  }
});

test('mail disabled hides segments and explains availability in the panel', async ({ page, pc }) => {
  test.setTimeout(60_000);
  const toggle = (enabled: boolean) => pc.post('/trpc/settings.save', { data: { module: 'mail', enabled } });
  await toggle(false);
  try {
    await expect
      .poll(async () => (await pc.get('/trpc/mail.accounts').catch(() => null))?.status(), { timeout: 30_000 })
      .toBe(404);
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('button', { name: /In colloquio/ })).toBeVisible();
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await expect(page.getByText(/Impostazioni -> Catalogo/)).toBeVisible();
  } finally {
    await toggle(true);
    await expect
      .poll(async () => (await pc.get('/trpc/mail.accounts').catch(() => null))?.status(), { timeout: 30_000 })
      .toBe(200);
  }
});

test('an absent mail configuration hides mail segments and explains the panel state', async ({ page }) => {
  const app = buildServer({ dbPath: ':memory:', config: emptyConfig, deps: { run: createFakeDesktop() } });
  try {
    const missing = await app.inject('/trpc/mail.accounts');
    expect(missing.statusCode).toBe(404);
    await page.route('**/trpc/mail.accounts*', (route) =>
      route.fulfill({ status: missing.statusCode, body: missing.body, contentType: 'application/json' }),
    );
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('button', { name: /In colloquio/ })).toBeVisible();
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await expect(page.getByText(/Impostazioni -> Catalogo/)).toBeVisible();
  } finally {
    await app.close();
  }
});

test('a thread failure leaves applications available and reports an unknown state', async ({ page, pc }) => {
  const link = { key: 'fake-interview-key', account: 'work', messageId: 'offer@example.org' };
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await pc.post('/trpc/lavoro.links.add', { data: link });
  try {
    await page.route('**/trpc/mail.threads*', async (route) => {
      await pending;
      await route.abort();
    });
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('heading', { name: 'Principal Engineer' })).toBeVisible();
    release();
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await holdButton(page, page.getByRole('button', { name: 'Tieni premuto per scollegare la mail' }));
    await expect(page.getByRole('heading', { name: 'Nessuna mail collegata.' })).toBeVisible();
  } finally {
    release();
    await pc.post('/trpc/lavoro.links.remove', { data: { ...link, confirmed: true } });
  }
});

test('the postings list scrolls while its controls stay fixed', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
  await page.getByRole('button', { name: 'Opzioni vista' }).click();
  await page.getByRole('button', { name: /^Colonne:/ }).click();
  await page.getByRole('option', { name: '1', exact: true }).click();
  await page.keyboard.press('Escape');
  const list = page.locator('[data-page-scroller]');
  const search = page.getByPlaceholder(/Cerca annunci/);
  await search.focus();
  await expect(search).toBeFocused();
  await list.hover();
  await expect
    .poll(() =>
      page
        .locator('main')
        .evaluate(
          (element) =>
            element
              .getAnimations({ subtree: true })
              .filter(
                (animation) =>
                  animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime),
              ).length,
        ),
    )
    .toBe(0);
  const positions = () =>
    page
      .locator('main')
      .evaluate((main) =>
        [
          main.querySelector('h1'),
          main.querySelector('[role="tablist"]'),
          main.querySelector('input[aria-label="Cerca annunci"]'),
          [...main.querySelectorAll('button')].find((button) => button.textContent?.includes('Da valutare')),
        ].map((element) => element?.getBoundingClientRect().y),
      );
  const before = await positions();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await positions()).toEqual(before);
  // The tab bar lives in the top island straddling the surface top edge (step 162 Part B).
  await expect(page.locator('[data-page-surface]')).toHaveCount(1);
  const bar = await page.getByRole('tablist').boundingBox();
  const surfaceBox = await page.locator('[data-page-surface]').boundingBox();
  expect(bar && surfaceBox && bar.y < surfaceBox.y && bar.y + bar.height > surfaceBox.y).toBe(true);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.getByRole('button', { name: 'Ordina: Possibilità, poi interesse' }).click();
  await page.getByRole('option', { name: 'Interesse', exact: true }).click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  await list.evaluate((element) => element.scrollTo(0, 500));
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Archiviate 0' }).click();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
});

test('statistics scrolls the surface while the tab bar stays fixed', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 400 });
  await page.goto('/desk/ricerca?tab=statistiche');
  const tab = page.getByRole('tab', { name: 'Statistiche' });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  const before = await tab.boundingBox();
  const surface = page.locator('[data-page-scroller]');
  await expect
    .poll(() => surface.evaluate((element) => (element.scrollTo(0, 500), element.scrollTop)))
    .toBeGreaterThan(0);
  expect((await tab.boundingBox())?.y).toBe(before?.y);
  expect(await page.getByRole('tabpanel').evaluate((element) => element.scrollTop)).toBe(0);
});

test('closing a detail returns to the last posting shown', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 750 });
  await page.goto('/desk/ricerca?sort=score');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
  const list = page.locator('[data-page-scroller]');
  const cards = list.getByRole('heading', { level: 4 });
  await expect(cards).toHaveCount(6);
  const lastTitle = await cards.last().textContent();
  await cards.first().click();
  const dialog = page.locator('dialog[open]').first();
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  await expect(dialog.getByText('6 di 6')).toBeVisible();
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const last = cards.filter({ hasText: lastTitle ?? '' });
  await expect
    .poll(async () =>
      last.evaluate((element) => {
        const listElement = element.closest('[data-page-scroller]');
        if (!listElement) return false;
        const card = element.getBoundingClientRect();
        const bounds = listElement.getBoundingClientRect();
        return card.top >= bounds.top && card.bottom <= bounds.bottom;
      }),
    )
    .toBe(true);
});

test('applications and rules keep their controls fixed while their lists scroll', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 750 });
  await page.goto('/desk/ricerca?sort=score');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible({ timeout: 10000 });
  for (let i = 0; i < 6; i++) {
    const button = page.getByRole('button', { name: /^Candidato / }).first();
    await button.click();
    await expect(page.getByRole('button', { name: `Da valutare ${5 - i}` })).toBeVisible();
  }
  await page.getByRole('tab', { name: 'Candidature' }).click();
  const applications = page.locator('[data-page-scroller]');
  const search = page.getByPlaceholder('Cerca per titolo, azienda, note...');
  await search.focus();
  await expect(search).toBeFocused();
  const before = await search.boundingBox();
  await applications.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => applications.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await search.boundingBox())?.y).toBe(before?.y);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole('tab', { name: /Regole/ }).click();
  const value = page.getByLabel('Valore');
  for (let i = 0; i < 10; i++) {
    await value.fill(`Example rule ${i}`);
    await page.getByRole('button', { name: 'Salva regola' }).click();
    await expect(page.getByRole('button', { name: `Modifica regola Example rule ${i}` })).toBeVisible();
  }
  const rules = page.locator('[data-page-scroller]');
  const filter = page.getByPlaceholder('Cerca regole...');
  await filter.focus();
  await expect(filter).toBeFocused();
  const top = await filter.boundingBox();
  await rules.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => rules.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await filter.boundingBox())?.y).toBe(top?.y);
  await page.getByRole('button', { name: 'Attive', exact: true }).click();
  await expect.poll(() => rules.evaluate((element) => element.scrollTop)).toBe(0);
  await rules.hover();
  await page.mouse.wheel(0, 1500);
  await expect.poll(() => rules.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Modifica regola Example rule 9' }).click();
  await expect.poll(() => rules.evaluate((element) => element.scrollTop)).toBe(0);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('mail section deduplicates linked conversations but keeps a different thread', async ({ page, pc }) => {
  const links = ['a@example.com', 'b@example.com', 'c@example.com'].map((messageId) => ({
    key: 'fake-interview-key',
    account: 'work',
    messageId,
  }));
  for (const link of links) await pc.post('/trpc/lavoro.links.add', { data: link });
  try {
    await page.route('**/trpc/mail.threads*', (route) =>
      route.fulfill({
        json: [
          {
            result: {
              data: {
                threads: links.map((link) => ({
                  account: link.account,
                  messageId: link.messageId,
                  thread: {
                    messageId: link.messageId,
                    key: link.messageId === 'c@example.com' ? 'c@example.com' : 'a@example.com',
                    waiting: false,
                    messages: [
                      {
                        mailbox: 'inbox',
                        id: link.messageId === 'c@example.com' ? '2' : '1',
                        messageId: link.messageId,
                        inReplyTo: [],
                        subject: link.messageId === 'c@example.com' ? 'Different topic' : 'Project meeting',
                        date: null,
                        counterpart: 'person@example.com',
                      },
                    ],
                  },
                })),
                truncated: false,
                after: '2026-09-09',
              },
            },
          },
        ],
      }),
    );
    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    const section = page.getByRole('region', { name: 'Mail' });
    await expect(section.getByRole('list', { name: 'Conversazioni' }).getByRole('listitem')).toHaveCount(2);
    await expect(section.getByRole('button', { name: 'Tieni premuto per scollegare la mail' })).toHaveCount(3);
    await expect(section.getByText('Project meeting', { exact: true })).toHaveCount(1);
    await expect(section.getByText('Different topic', { exact: true })).toHaveCount(1);
  } finally {
    for (const link of links) await pc.post('/trpc/lavoro.links.remove', { data: { ...link, confirmed: true } });
  }
});

test('mail proposals from the local model: single confirm creates interview and links mail (A3)', async ({
  page,
  pc,
}) => {
  const link = { key: 'fake-interview-key', account: 'work', messageId: 'offer@example.org' };
  await page.goto('/desk/ricerca?tab=candidature&candidature=all');
  let proposalId: number | null = null;
  try {
    await page.getByRole('button', { name: 'Controlla posta' }).click();
    const confirm = page.getByRole('button', { name: 'Conferma: Offerta di colloquio' });
    await expect(confirm).toHaveCount(1);
    await expect(confirm).toBeVisible();
    await expect(page.getByText(/sembra riguardare Next Wave/)).toHaveCount(0);
    // A long reason line is cut, never widening the page into a sideways scroll (2026-12-10).
    const scroller = page.locator('.overscroll-contain').filter({ has: confirm }).first();
    expect(await scroller.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    // Two lines at most, the whole reason on hover.
    await expect(page.locator('p[title*="collegamento alla videochiamata indicato nella mail"]').first()).toBeVisible();
    // Nothing is linked before the tap.
    const before = await (
      await pc.get('/trpc/lavoro.links.list?input=' + encodeURIComponent(JSON.stringify({ key: link.key })))
    ).json();
    expect(before.result.data).toEqual([]);
    const proposalsBefore = await (await pc.get('/trpc/lavoro.mailCheck.proposals')).json();
    proposalId = proposalsBefore.result.data[0]?.id ?? null;
    expect(proposalId).not.toBeNull();

    await confirm.click();
    const interviewRow = page
      .getByRole('listitem')
      .filter({ hasText: 'Colloquio, Sede esempio https://meet.example.test/abc il' });
    await expect(interviewRow).toBeVisible();
    await expect(interviewRow).toContainText('da recruiter@example.org');
    await expect(interviewRow.locator('a')).toHaveCount(0);
    // Single confirm creates the link as a by-product and clears remaining proposals.
    await expect(page.getByRole('button', { name: /^Conferma:/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Controlla posta' })).toBeVisible();
    await expect(page.getByText('Nessuna proposta dalla posta.')).toHaveCount(0);

    const linkedAfter = await (
      await pc.get('/trpc/lavoro.links.list?input=' + encodeURIComponent(JSON.stringify({ key: link.key })))
    ).json();
    expect(linkedAfter.result.data).toEqual([
      expect.objectContaining({ account: link.account, messageId: link.messageId }),
    ]);

    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await expect(
      page.getByText('Colloquio, Sede esempio https://meet.example.test/abc', { exact: true }),
    ).toBeVisible();
  } finally {
    await pc.post('/trpc/lavoro.links.remove', { data: { ...link, confirmed: true } }).catch(() => {});
    if (proposalId !== null) {
      await pc.post('/trpc/lavoro.mailCheck.undoProposal', { data: { id: proposalId } }).catch(() => {});
    }
    const list = await (await pc.get('/trpc/lavoro.list')).json();
    const row = list.result.data.jobs.find((job: { key: string }) => job.key === link.key);
    for (const interview of row.application.interviews)
      if (interview.label === 'Colloquio, Sede esempio https://meet.example.test/abc')
        await pc.post('/trpc/lavoro.deleteInterview', { data: { id: interview.id, confirmed: true } });
  }
});

async function trpcResultData(res: { json(): Promise<unknown> }): Promise<unknown> {
  const body: unknown = await res.json();
  if (typeof body !== 'object' || body === null || !('result' in body)) return undefined;
  const result = body.result;
  if (typeof result !== 'object' || result === null || !('data' in result)) return undefined;
  return result.data;
}

function hasInboxWriter(data: unknown, writer: string): boolean {
  if (!Array.isArray(data)) return false;
  return data.some((item) => typeof item === 'object' && item !== null && 'writer' in item && item.writer === writer);
}

test('recap posts Inbox questions, Inbox confirm/undo and Candidature dismiss stay in sync (A1, A2)', async ({
  page,
  pc,
}) => {
  const link = { key: 'fake-interview-key', account: 'work', messageId: 'offer@example.org' };
  const existingInbox = await trpcResultData(await pc.get('/trpc/inbox.list'));
  await pc.post('/trpc/lavoro.mailCheck.run', { data: {} });
  let proposalId: number | undefined;
  await expect
    .poll(async () => {
      const res = await (await pc.get('/trpc/lavoro.mailCheck.proposals')).json();
      proposalId = res.result.data[0]?.id;
      return proposalId;
    })
    .toBeDefined();

  if (!hasInboxWriter(existingInbox, 'lavoro')) {
    await pc.post(`${SERVER_URL}/__fake/inbox`, { data: { mode: 'clear' } });
    const recapRes = await pc.post('/trpc/lavoro.recap', { data: {} });
    expect(recapRes.ok()).toBe(true);
    const recapData = await trpcResultData(recapRes);
    expect(recapData).toMatchObject({ skipped: null });
    expect(
      typeof recapData === 'object' && recapData !== null && 'written' in recapData ? recapData.written : 0,
    ).toBeGreaterThanOrEqual(3);
  }

  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/desk');
    const dock = dockOf(page);
    await dock.getByRole('button', { name: /Assistente/ }).click();

    const panel = page.getByRole('complementary', { name: 'Assistente' });
    await panel.getByRole('tab', { name: /Inbox/ }).click();
    await panel.getByRole('button', { name: /^Ricerca lavoro,/ }).click();

    // Opening Lavoro thread clears unread badge and shows intro + proposal + ask mail.
    await expect(dock.getByRole('button', { name: 'Assistente', exact: true })).toBeVisible();
    await expect(panel.getByText(/Dalla posta, 2 novità:/)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Segna colloquio' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Già risposto' })).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Non mi interessa' })).toBeVisible();

    // A1: Confirm in Inbox -> Candidature creates interview & hides card -> Undo restores both.
    await panel.getByRole('button', { name: 'Segna colloquio' }).click();
    await expect(panel.getByText(/Colloquio segnato alle /)).toBeVisible();
    const undoBtn = panel.getByRole('button', { name: 'Annulla', exact: true });
    await expect(undoBtn).toBeVisible();

    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    await expect(page.getByRole('button', { name: 'Conferma: Offerta di colloquio' })).toHaveCount(0);
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await expect(
      page.getByText('Colloquio, Sede esempio https://meet.example.test/abc', { exact: true }),
    ).toBeVisible();
    await page.keyboard.press('Escape');

    await dock.getByRole('button', { name: 'Assistente', exact: true }).click();
    await panel.getByRole('tab', { name: /Inbox/ }).click();
    await panel.getByRole('button', { name: /^Ricerca lavoro,/ }).click();
    await panel.getByRole('button', { name: 'Annulla', exact: true }).click();
    await expect(panel.getByRole('button', { name: 'Segna colloquio' })).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Conferma: Offerta di colloquio' })).toBeVisible();
    await page.getByRole('heading', { name: 'Principal Engineer' }).click();
    await expect(page.getByText('Colloquio, Sede esempio https://meet.example.test/abc', { exact: true })).toHaveCount(
      0,
    );
    await page.keyboard.press('Escape');

    // A2: Dismiss in Candidature resolves the matching Inbox proposal card.
    await page.getByRole('button', { name: 'Scarta: Offerta di colloquio' }).click();
    await expect(page.getByRole('button', { name: 'Conferma: Offerta di colloquio' })).toHaveCount(0);

    await dock.getByRole('button', { name: 'Assistente', exact: true }).click();
    await panel.getByRole('tab', { name: /Inbox/ }).click();
    await panel.getByRole('button', { name: /^Ricerca lavoro,/ }).click();
    await expect(panel.getByText(/Ignorata alle /)).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Segna colloquio' })).toHaveCount(0);
  } finally {
    await pc.post('/trpc/lavoro.links.remove', { data: { ...link, confirmed: true } }).catch(() => {});
    if (proposalId !== undefined) {
      await pc.post('/trpc/lavoro.mailCheck.undoProposal', { data: { id: proposalId } }).catch(() => {});
    }
  }
});

test('Lavoro specialist thread asks questions, folds previous turns, and keeps open proposals above divider (01, 03)', async ({
  browser,
  page,
  pc,
}) => {
  const deviceName = `iPhone Lavoro ${Date.now()}`;
  const phoneContext = await browser.newContext({
    baseURL: PHONE_URL,
    viewport: { width: 390, height: 844 },
  });
  const phonePage = await phoneContext.newPage();

  await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: true } });
  const inboxBefore = await trpcResultData(await pc.get('/trpc/inbox.list'));
  if (!hasInboxWriter(inboxBefore, 'lavoro')) {
    await pc.post('/trpc/lavoro.mailCheck.run', { data: {} });
    await expect
      .poll(async () => (await (await pc.get('/trpc/lavoro.mailCheck.proposals')).json()).result.data.length)
      .toBeGreaterThan(0);
    await pc.post('/trpc/lavoro.recap', { data: {} });
  }

  try {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await page.goto('/desk');
    const dock = dockOf(page);
    await dock.getByRole('button', { name: 'Assistente', exact: true }).click();

    const panel = page.getByRole('complementary', { name: 'Assistente' });
    await panel.getByRole('tab', { name: /Inbox/ }).click();
    await panel.getByRole('button', { name: /^Ricerca lavoro,/ }).click();

    await expect(panel.getByText('Annunci, candidature, colloqui')).toBeVisible();
    const composer = panel.getByPlaceholder('Chiedi a Ricerca lavoro');
    await expect(composer).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Nuova conversazione', exact: true })).toBeVisible();

    await composer.fill('come funziona Hub?');
    await panel.getByRole('button', { name: 'Invia', exact: true }).click();
    await expect(panel.getByText('Hub controlla il PC dalla scrivania o dal telefono.')).toBeVisible();

    // 03: Pencil folds previous turns and keeps open proposal cards above the dashed divider.
    await panel.getByRole('button', { name: 'Nuova conversazione', exact: true }).click();
    const foldToggle = panel.getByRole('button', { name: /Conversazione precedente, / });
    await expect(foldToggle).toBeVisible();
    const divider = panel.getByText(/Nuova conversazione, \d{2}:\d{2}/);
    await expect(divider).toBeVisible();

    const openProposalButton = panel.getByRole('button', { name: 'Già risposto', exact: true });
    await expect(openProposalButton).toBeVisible();
    const openBox = await openProposalButton.boundingBox();
    const dividerBox = await divider.boundingBox();
    expect(openBox).not.toBeNull();
    expect(dividerBox).not.toBeNull();
    if (openBox && dividerBox) {
      expect(openBox.y).toBeLessThan(dividerBox.y);
    }

    await foldToggle.click();
    await expect(panel.getByText('Hub controlla il PC dalla scrivania o dal telefono.')).toBeVisible();

    // Phone bottom pill reflects active Lavoro specialist thread composer.
    const codeRes = await pc.post('/trpc/pairing.createCode', {
      data: { scope: 'owner-desk' },
      headers: { 'content-type': 'application/json' },
    });
    expect(codeRes.ok()).toBe(true);
    const code = (await codeRes.json()).result.data.code;
    await phonePage.goto('/desk/assistant?tab=inbox&writer=lavoro');
    await phonePage.getByLabel('Codice').fill(code);
    await phonePage.getByLabel('Nome del dispositivo').fill(deviceName);
    await phonePage.getByRole('button', { name: 'Abbina' }).click();
    await expect(phonePage.locator('nav[aria-label="Zone"]').getByPlaceholder('Chiedi a Ricerca lavoro')).toBeVisible();
  } finally {
    await fetch(`${SERVER_URL}/__fake/assistant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    }).catch(() => {});
    await revokeDevices(pc, deviceName).catch(() => {});
    await phoneContext.close().catch(() => {});
  }
});

test('Oggi lists what the mail asks as Lavoro rows, with its deadline, and a dismissed item is hidden', async ({
  page,
  pc,
}) => {
  // The mail is read once per database: whichever test ran first did it, and this one only needs its result.
  await pc.post('/trpc/lavoro.mailCheck.run', { data: {} });
  await expect
    .poll(async () => (await (await pc.get('/trpc/lavoro.mailCheck.todos')).json()).result.data.length)
    .toBeGreaterThan(0);
  // Esteso shows six lines a day, so the todo is not cut behind "e altre N" by the other modules' lines.
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'today', size: 'full', x: 0, y: 0 }] },
  });
  await page.goto('/desk');
  const todo = page.getByRole('list', { name: 'Righe di oggi' });
  const todoRow = todo
    .getByRole('listitem')
    .filter({ hasText: 'Rispondere con la disponibilità su https://calendly.example.test/slot' });
  await expect(todoRow).toBeVisible();
  await expect(todoRow).toContainText('da carla@example.org, entro 10 gen');
  await expect(todoRow.locator('a')).toHaveCount(0);
  await todo
    .getByRole('button', { name: 'Nascondi: Rispondere con la disponibilità su https://calendly.example.test/slot' })
    .click();
  await expect(todo.getByText('Rispondere con la disponibilità su https://calendly.example.test/slot')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Rispondere con la disponibilità su https://calendly.example.test/slot')).toHaveCount(0);
  await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  await expect(pc.get('/trpc/lavoro.mailCheck.todos').then((response) => response.json())).resolves.toMatchObject({
    result: { data: [] },
  });
});

test.describe('in a zone east of UTC', () => {
  // Pinned so the check bites on any machine: 23:30 UTC on the 16th is 00:30 on the 17th in Rome, the 16th in UTC.
  test.use({ timezoneId: 'Europe/Rome' });
  test('the Timeline tooltip dates an interview just after midnight on its local day', async ({ page, pc }) => {
    await page.clock.install({ time: Date.UTC(2026, 10, 15, 8, 0) });
    const added = await pc.post('/trpc/lavoro.addInterview', {
      data: {
        key: 'fake-interview-key',
        scheduledAt: Date.UTC(2026, 10, 16, 23, 30),
        label: 'Colloquio mezzanotte',
      },
    });
    const { id } = (await added.json()).result.data;
    try {
      await page.goto('/desk/ricerca?tab=candidature&candidature=all');
      await page.getByRole('button', { name: 'Cronologia' }).click();
      await expect(page.getByRole('button', { name: 'Colloquio mezzanotte (2026-11-17)' })).toBeVisible();
    } finally {
      await pc.post('/trpc/lavoro.deleteInterview', { data: { id, confirmed: true } });
    }
  });
});

test('Calendario shows a saved interview as a calendar event that follows it', async ({ page, pc }) => {
  await page.clock.install({ time: new Date(2026, 10, 15, 9, 0) });
  const added = await pc.post('/trpc/lavoro.addInterview', {
    data: {
      key: 'fake-interview-key',
      scheduledAt: new Date(2026, 10, 19, 10, 0).getTime(),
      label: 'Colloquio calendario',
    },
  });
  const { id } = (await added.json()).result.data;
  try {
    await page.goto('/desk/calendar');
    const month = page.getByRole('region', { name: 'novembre 2026' });
    // A click in the cell's corner: the middle may land on its chips, which open the item.
    await month.getByRole('button', { name: 'giovedì 19 novembre' }).click({ position: { x: 20, y: 6 } });
    const panel = page.getByRole('complementary', { name: 'giovedì 19 novembre' });
    await expect(panel.getByText(/Colloquio calendario/)).toBeVisible();
    await expect(panel.getByText('10:00')).toBeVisible();
  } finally {
    await pc.post('/trpc/lavoro.deleteInterview', { data: { id, confirmed: true } });
  }
  // Deleting the interview takes its event with it.
  await page.reload();
  await page
    .getByRole('region', { name: 'novembre 2026' })
    .getByRole('button', { name: 'giovedì 19 novembre' })
    .click({ position: { x: 20, y: 6 } });
  await expect(
    page.getByRole('complementary', { name: 'giovedì 19 novembre' }).getByText(/Colloquio calendario/),
  ).toHaveCount(0);
});

test('Statistiche lists the postings just under the threshold with what is missing and why', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca?tab=statistiche');
  const table = page.getByRole('table', { name: 'Appena sotto soglia' });
  await expect(table).toBeVisible({ timeout: 10000 });
  const row = table.getByRole('row', { name: /Tecnico manutentore/ });
  await expect(row.getByRole('link', { name: 'Tecnico manutentore' })).toHaveAttribute(
    'href',
    'https://example.com/near/1',
  );
  await expect(row.getByRole('cell', { name: 'Near Works', exact: true })).toBeVisible();
  await expect(row.getByText('mancano 2 punti')).toBeVisible();
  await expect(row.getByText('tecnico:+2, manutentore:+1')).toBeVisible();
  await expect(table.getByRole('row', { name: /Addetto manutentore/ }).getByText('manca 1 punto')).toBeVisible();
  // "manutentore" is in both titles and each posting would clear the score with +2.
  await expect(
    page
      .getByRole('table', { name: 'Parole da promuovere' })
      .getByText('2 annunci, con +2 nel titolo ne entrerebbero 2'),
  ).toBeVisible();
});

test('Oggi shows five asks and says how many more', async ({ page, pc }) => {
  const asks = Array.from({ length: 7 }, (_, index) => ({
    id: 900 + index,
    subject: `Oggetto ${index + 1}`,
    sender: 'ufficio@example.org',
    ask: `Inviare il modulo ${index + 1}`,
    deadline: null,
    receivedAt: 0,
  }));
  // The queries of a page travel in one batch: change the to-dos' own answer and leave the rest.
  await page.route(/\/trpc\/[^?]*lavoro\.mailCheck\.todos/, async (route) => {
    const paths = new URL(route.request().url()).pathname.split('/trpc/')[1]?.split(',') ?? [];
    const answers = await (await route.fetch()).json();
    answers[paths.indexOf('lavoro.mailCheck.todos')] = { result: { data: asks } };
    await route.fulfill({ json: answers });
  });
  // Lavoro's own lines of the day would push the sixth line past the six that Esteso shows.
  await page.route(/\/trpc\/[^?]*lavoro\.summary/, async (route) => {
    const paths = new URL(route.request().url()).pathname.split('/trpc/')[1]?.split(',') ?? [];
    const answers = await (await route.fetch()).json();
    const { data } = answers[paths.indexOf('lavoro.summary')].result;
    Object.assign(data, { reviewToday: 0, interviewsThisWeek: 0 });
    await route.fulfill({ json: answers });
  });
  await pc.post('/trpc/layout.save', {
    data: { zone: 'overview', items: [{ widget: 'today', size: 'full', x: 0, y: 0 }] },
  });
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk');
  const lines = page.getByRole('list', { name: 'Righe di oggi' });
  await expect(lines.getByRole('listitem').filter({ hasText: 'Inviare il modulo' })).toHaveCount(5);
  await expect(lines.getByText('e altre 2', { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('todos-more.png') });
  await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
});
