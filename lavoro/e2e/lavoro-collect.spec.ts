import { rmSync, writeFileSync } from 'node:fs';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';
import { holdFile, opinionHoldFile } from './hold.ts';
import { buildServer } from '../../../apps/server/src/server.ts';
import { emptyConfig } from '../../../apps/server/src/core/config.ts';
import { createFakeDesktop } from '../../../apps/server/src/testing/fake-desktop.ts';
import { inventedProfile } from '../invented-profile.ts';
import { fakePostings, listRows } from './fake-postings.ts';
import { holdButton } from './support.ts';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

for (const kind of ['raccogli', 'prova']) {
  test(`tracked collection ${kind} has one rich activity and streams into Jobs until cancelled`, async ({
    page,
    pc,
  }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await pc.post(`${SERVER_URL}/__fake/player`, { data: { gone: true } });
    writeFileSync(holdFile(), '');
    try {
      await page.goto('/desk/ricerca');
      if (kind === 'prova') {
        await pc.post('/trpc/lavoro.prova', { data: {} });
      } else {
        await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
      }
      const label = kind === 'prova' ? 'Prova di raccolta' : 'Raccogli annunci';
      const jobLabel = kind === 'prova' ? 'Prova raccolta' : 'Raccogli offerte';
      const ball = page.getByRole('button', { name: label, exact: true });
      await expect(page.getByText('Raccolta in corso...')).toHaveCount(0);
      await expect(ball).toBeVisible();
      await ball.click();
      await expect(page.getByRole('progressbar', { name: label })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Tieni premuto per annullare job' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Apri', exact: true })).toHaveCount(1);
      await expect(page.getByRole('button', { name: /Apri.*job/ })).toHaveCount(0);
      await page.getByRole('button', { name: 'Apri', exact: true }).click();
      await expect(page).toHaveURL(/\/desk\/system\?tab=jobs$/);
      await expect(page.getByRole('button', { name: `${jobLabel} In esecuzione` })).toBeVisible();
      await expect(page.getByText(`lavoro.${kind}`, { exact: true })).toHaveCount(0);
      await expect(page.getByText(/0\/\d+ ricerche/).first()).toBeVisible();
      await expect(ball).toBeVisible();
      await holdButton(page, page.getByRole('button', { name: 'Tieni premuto per annullare job' }));
      await expect(page.getByRole('button', { name: `${jobLabel} Annullato` }).first()).toBeVisible();
      await expect(ball).toHaveCount(0);
    } finally {
      // Cancel first: a run that failed half way would otherwise still be collecting under the next test.
      await pc.post('/trpc/lavoro.annulla', { data: {} });
      rmSync(holdFile(), { force: true });
      await pc.post(`${SERVER_URL}/__fake/player`, { data: { gone: false } });
    }
  });
}

test('empty rules and an empty trial show their empty states', async ({ page }) => {
  await page.route('**/trpc/*', async (route) => {
    if (!route.request().url().includes('lavoro.counts') && !route.request().url().includes('lavoro.state'))
      return route.fallback();
    const response = await route.fetch();
    const body = await response.json();
    for (const reply of Array.isArray(body) ? body : [body]) {
      if (reply.result?.data?.rules) reply.result.data.rules = [];
      if (reply.result?.data?.status === 'ready') reply.result.data.dryRun = [];
    }
    await route.fulfill({ response, json: body });
  });
  // The pushed state is the one that counts: the same empty trial goes in it.
  await page.routeWebSocket(/\/trpc/, (socket) => {
    const server = socket.connectToServer();
    server.onMessage((message) => {
      const value: unknown = JSON.parse(message.toString());
      const data = isRecord(value) && isRecord(value.result) ? value.result.data : undefined;
      if (isRecord(data) && data.status === 'ready' && 'llmAvailable' in data) data.dryRun = [];
      socket.send(JSON.stringify(value));
    });
  });
  await page.goto('/desk/ricerca');
  await page.getByRole('tab', { name: /Regole/ }).click();
  await expect(page.getByRole('heading', { name: 'Nessuna regola definita' })).toBeVisible();
  await page.getByRole('tab', { name: /Annunci/ }).click();
  await page.getByRole('button', { name: 'Altre azioni' }).click();
  await page.getByRole('menuitem', { name: 'Vedi prova' }).click();
  await expect(page.getByRole('heading', { name: 'Nessun nuovo annuncio trovato durante la prova.' })).toBeVisible();
});

test('switching postings morphs the header and crossfades the description', async ({ page }) => {
  // Asserts the motion itself: opt out of the config's reduced motion.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca?sort=score');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await page.getByText('Addetto sportello').first().click();
  const dialog = page.locator('dialog[open]').first();
  const header = dialog.getByRole('heading', { level: 2 });
  await expect(header.locator('.sr-only')).toHaveText('Addetto sportello');
  const description = dialog.locator('[data-posting-description]');
  await expect(description).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Precedente' }).click();
  await expect(header.locator('.sr-only')).not.toHaveText('Addetto sportello');
  await expect(description).toHaveCount(2);
  await expect(description).toHaveCount(1);
  await page.screenshot({ path: '/tmp/hub88-b-lavoro.png', animations: 'disabled' });
});

test('CV folder buttons work in posting cards, rows and detail without opening detail from the icon', async ({
  page,
}) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Raccogli annunci' })).toHaveCount(0);
  const card = page.locator('[data-posting-key]').filter({ hasText: 'Frontend Developer React' });
  const sibling = page.locator('[data-posting-key]').filter({ hasText: 'Web Developer Junior' });
  const cv = card.getByRole('button', { name: 'CV pronto: apri cartella', exact: true });
  await expect(cv).toBeVisible();
  await expect(sibling.getByRole('button', { name: 'CV pronto: apri cartella' })).toHaveCount(0);
  for (const view of ['cards', 'rows']) {
    if (view === 'rows') {
      await page.getByRole('button', { name: 'Opzioni vista' }).click();
      await page.getByRole('button', { name: 'Righe', exact: true }).click();
      await page.keyboard.press('Escape');
    }
    const opened = page.waitForResponse((response) => response.url().includes('lavoro.openCvFolder'));
    await cv.click();
    expect((await opened).ok()).toBe(true);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
  }
  await card.getByRole('heading').click();
  const dialog = page.locator('dialog[open]');
  const action = dialog.getByRole('button', { name: 'Apri cartella CV', exact: true });
  await expect(action).toBeVisible();
  const opened = page.waitForResponse((response) => response.url().includes('lavoro.openCvFolder'));
  await action.click();
  expect((await opened).ok()).toBe(true);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  await sibling.getByRole('heading').click();
  await expect(dialog.getByRole('button', { name: 'Apri cartella CV', exact: true })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
});

test('CV folder buttons appear only on applied cards with PDFs', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca?tab=candidature&candidature=all');
  const card = page
    .locator('.group')
    .filter({ has: page.getByRole('heading', { name: 'Principal Engineer', exact: true }) });
  const sibling = page
    .locator('.group')
    .filter({ has: page.getByRole('heading', { name: 'Staff Developer', exact: true }) });
  await expect(sibling).toBeVisible();
  await expect(sibling.getByRole('button', { name: 'CV pronto: apri cartella' })).toHaveCount(0);
  const opened = page.waitForResponse((response) => response.url().includes('lavoro.openCvFolder'));
  await card.getByRole('button', { name: 'CV pronto: apri cartella', exact: true }).click();
  expect((await opened).ok()).toBe(true);
  await expect(page.locator('dialog[open]')).toHaveCount(0);
});

test('posting capture stacks and returns focus to the detail', async ({ page, pc }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await page.getByText('Frontend Developer React').first().click();
  const key = new URL(page.url()).searchParams.get('job');
  const detail = page.getByRole('dialog', { name: 'Frontend Developer React' });
  await detail.getByRole('button', { name: 'Aggiungi un post-it', exact: true }).click();
  const capture = page.getByRole('dialog', { name: 'Nuovo post-it' });
  await expect(capture.getByText('Riguarda: Frontend Developer React')).toBeVisible();
  await expect(capture.locator('[data-modal-panel]')).toHaveCSS('opacity', '1');
  await page.screenshot({ path: '/tmp/hub71-lavoro-stacked.png' });
  await capture.getByRole('textbox', { name: 'Testo del post-it' }).fill('Promemoria annuncio');
  await page.keyboard.press('Enter');
  await expect(capture).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Aggiungi un post-it', exact: true })).toBeFocused();
  await expect(detail.getByText('Promemoria annuncio')).toBeVisible();
  await detail.getByRole('button', { name: 'Successiva' }).click();
  await expect(detail.getByText('Promemoria annuncio')).toHaveCount(0);
  const response = await pc.get('/trpc/notes.open');
  const notes: Array<{ id: string; text: string }> = (await response.json()).result.data;
  try {
    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'notes', size: 'wide', x: 0, y: 0 }] },
    });
    await page.goto('/desk');
    const card = page
      .getByRole('region', { name: 'Post-it', exact: true })
      .locator('li')
      .filter({ hasText: 'Promemoria annuncio' });
    await card.getByRole('link', { name: 'Frontend Developer React' }).click();
    await expect(page).toHaveURL((url) => url.searchParams.get('job') === key);
    await expect(page.getByRole('dialog', { name: 'Frontend Developer React' })).toBeVisible();
  } finally {
    for (const note of notes.filter((entry) => entry.text === 'Promemoria annuncio'))
      await pc.post('/trpc/notes.remove', { data: { id: note.id } });
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
  }
});

/** Hold a hold-to-confirm button past its 800 ms by a real pointer. */

test('Oggi Lavoro links to review and the validated waiting segment', async ({ page, pc }) => {
  const link = { key: 'fake-interview-key', account: 'work', messageId: 'offer@example.org' };
  await pc.post('/trpc/lavoro.links.add', { data: link });
  try {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.route('**/trpc/mail.threads*', (route) =>
      route.fulfill({
        json: [
          {
            result: {
              data: {
                threads: [
                  {
                    account: 'work',
                    messageId: 'offer@example.org',
                    thread: {
                      waiting: true,
                      messages: [{ date: new Date(Date.now() - 10 * 86_400_000).toISOString() }],
                    },
                  },
                ],
                truncated: false,
                after: '',
              },
            },
          },
        ],
      }),
    );
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    // Esteso shows six lines (step 66): Largo's three would cut the waiting row behind "e altre N".
    await pc.post('/trpc/layout.save', {
      data: { zone: 'overview', items: [{ widget: 'today', size: 'full', x: 0, y: 0 }] },
    });
    await page.goto('/desk');
    await expect(page.getByRole('link', { name: /nuove da valutare/ })).toBeVisible();
    // Step 66: each part is an Oggi row with the chip "Lavoro".
    await expect(page.getByRole('link', { name: /nuove da valutare/ })).toContainText('Ricerca lavoro');
    await expect(page.getByRole('link', { name: /colloqu.*questa settimana/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /in attesa di risposta/ })).toHaveCount(0);
    await page.getByRole('link', { name: /nuove da valutare/ }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    for (const old of ['waiting', 'active', 'invalid']) {
      await page.goto(`/desk/ricerca?tab=candidature&candidature=${old}`);
      await expect(page.getByRole('button', { name: /^In attesa/ })).toHaveAttribute('aria-pressed', 'true');
    }
  } finally {
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
    await pc.post('/trpc/lavoro.links.remove', { data: { ...link, confirmed: true } });
  }
});

test('Oggi Lavoro omits waiting when mail is not configured', async ({ page }) => {
  const app = buildServer({ dbPath: ':memory:', config: emptyConfig, deps: { run: createFakeDesktop() } });
  try {
    const missing = await app.inject('/trpc/mail.accounts');
    await page.route('**/trpc/mail.accounts*', (route) =>
      route.fulfill({ status: missing.statusCode, body: missing.body, contentType: 'application/json' }),
    );
    await page.goto('/desk');
    await expect(page.getByRole('link', { name: /colloqu.*questa settimana/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /in attesa di risposta/ })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('Profilo multilinea conserva gli a capo nelle impostazioni', async ({ page, pc }) => {
  const initial = { ...inventedProfile(), parere: { profile: 'Profilo inventato' } };
  const save = await pc.post('/trpc/settings.save', { data: { module: 'lavoro', enabled: true, value: initial } });
  expect(save.ok()).toBe(true);
  await expect
    .poll(async () => (await pc.get('/trpc/settings.modules').catch(() => null))?.ok() ?? false, { timeout: 30_000 })
    .toBe(true);
  await page.goto('/desk/settings/lavoro');
  const profile = page.getByRole('textbox', { name: 'Profilo', exact: true });
  await expect(profile).toHaveValue('Profilo inventato');
  await expect(profile).toHaveJSProperty('tagName', 'TEXTAREA');
  await profile.fill('Prima riga inventata\nSeconda riga inventata');
  await page.getByRole('button', { name: 'Salva e riavvia' }).click();
  await expect(page.getByText('Impostazioni salvate, Hub è di nuovo attivo')).toBeVisible({ timeout: 30_000 });
  const response = await pc.get(
    '/trpc/settings.config?input=' + encodeURIComponent(JSON.stringify({ module: 'lavoro' })),
  );
  expect((await response.json()).result.data.value.parere.profile).toBe('Prima riga inventata\nSeconda riga inventata');
});

test('Impostazioni: i punteggi si muovono di 1', async ({ page, pc }) => {
  const save = await pc.post('/trpc/settings.save', {
    data: { module: 'lavoro', enabled: true, value: inventedProfile() },
  });
  expect(save.ok()).toBe(true);
  await expect
    .poll(async () => (await pc.get('/trpc/settings.modules').catch(() => null))?.ok() ?? false, { timeout: 30_000 })
    .toBe(true);
  await page.goto('/desk/settings/lavoro');
  const min = page.getByRole('group', { name: 'Punteggio minimo', exact: true }).getByRole('status');
  await expect(min).toHaveText('5 punti');
  await page.getByRole('button', { name: 'Aumenta Punteggio minimo', exact: true }).click();
  await expect(min).toHaveText('6 punti');
  // Plan 229: Lavoro settings no longer expose provider, key, model, fallback or Gemini rpm fields.
  for (const label of ['Provider', 'Chiave', 'Modello', 'Modello di riserva', 'Richieste al minuto']) {
    await expect(page.getByLabel(label, { exact: true })).toHaveCount(0);
  }
});

test('Parere mostra e conserva il verdetto nella scheda', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli' }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await page.getByText('Frontend Developer React').first().click();
  const dialog = page.locator('dialog[open]');
  const block = dialog.getByRole('region', { name: 'Parere IA' });
  await block.getByRole('button', { name: 'Chiedi parere' }).click();
  for (const name of ['Verdetto', 'Fit', 'Contro', 'Prossimo passo', 'Non verificato']) {
    await expect(block.getByRole('heading', { name })).toBeVisible();
  }
  for (const label of ['Dominio', 'Sede', 'RAL'])
    await expect(block.getByText(label, { exact: true }).first()).toBeVisible();
  await expect(block.getByText('Ruolo coerente')).toBeVisible();
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  let releaseOpinion = () => {};
  const opinionPending = new Promise<void>((resolve) => {
    releaseOpinion = resolve;
  });
  await page.route('**/trpc/lavoro.opinion*', async (route) => {
    await opinionPending;
    await route.continue();
  });
  await page.getByText('Frontend Developer React').first().click();
  await expect(block.getByRole('button', { name: 'Chiedi parere' })).toHaveCount(0);
  await expect(block.getByRole('status', { name: 'Caricamento parere' })).toBeVisible();
  await dialog.locator('[data-modal-panel]').evaluate(async (panel) => {
    await Promise.all(panel.getAnimations().map((animation) => animation.finished));
  });
  // The sheet is centred on the screen, so a taller opinion moves the whole panel: measure the block from the panel top.
  const panel = dialog.locator('[data-modal-panel]');
  const inPanel = async () => {
    const [box, frame] = [await block.boundingBox(), await panel.boundingBox()];
    return box && frame ? { ...box, y: box.y - frame.y } : null;
  };
  const opinionBefore = await inPanel();
  releaseOpinion();
  await expect(block.getByRole('button', { name: 'Rifai' })).toBeVisible();
  await expect(block.getByText('Ruolo coerente')).toBeVisible();
  const opinionAfter = await inPanel();
  if (!opinionBefore || !opinionAfter) throw new Error('Opinion must be laid out');
  expect(Math.abs(opinionBefore.x - opinionAfter.x)).toBeLessThanOrEqual(8);
  expect(Math.abs(opinionBefore.y - opinionAfter.y)).toBeLessThanOrEqual(8);
  expect(Math.abs(opinionBefore.width - opinionAfter.width)).toBeLessThanOrEqual(8);
});

test('long source and empty location keep the card date on one line', async ({ page, pc }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await fakePostings(page, async () =>
    (await listRows(pc)).map((job) => ({
      ...job,
      site: 'Un sito con un nome molto lungo che deve essere troncato nella scheda',
      company: 'Esempio Srl',
      location: '',
    })),
  );
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  const card = page
    .locator('[data-posting-key]')
    .filter({ has: page.getByRole('heading', { name: 'Frontend Developer React' }) });
  await expect(card).toBeVisible();
  await expect(card.getByText('Esempio Srl', { exact: true })).toBeVisible();
  const date = card.locator('span.whitespace-nowrap').first();
  const dimensions = await date.evaluate((element) => ({
    height: element.getBoundingClientRect().height,
    lineHeight: Number.parseFloat(getComputedStyle(element).lineHeight),
  }));
  expect(Math.abs(dimensions.height - dimensions.lineHeight)).toBeLessThan(1);
});

test('A6: the opinion shows the fallback model name next to the date', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.route(/trpc\/lavoro\.(opinion|requestOpinion)/, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const reply of Array.isArray(body) ? body : [body]) {
      if (reply.result?.data) reply.result.data.model = 'gemini-3.5-flash-lite';
    }
    await route.fulfill({ response, json: body });
  });
  try {
    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli' }).click();
    await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
    await page.getByText('Frontend Developer React').first().click();
    const block = page.locator('dialog[open]').getByRole('region', { name: 'Parere IA' });
    await block.getByRole('button', { name: /^(Chiedi parere|Rifai)$/ }).click();
    await expect(block.getByText('gemini-3.5-flash-lite')).toBeVisible();
  } finally {
    // A late opinion read still in the handler failed the run with "route.fetch: Test ended" outside any test.
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('Parere indica quando manca il profilo', async ({ page }) => {
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli' }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await page.getByText('Frontend Developer React').first().click();
  await page.route('**/trpc/lavoro.requestOpinion*', (route) =>
    route.fulfill({
      status: 412,
      json: { error: { message: 'Inserisci il profilo nelle impostazioni', code: -32012 } },
    }),
  );
  const block = page.locator('dialog[open]').getByRole('region', { name: 'Parere IA' });
  await block.getByRole('button', { name: /^(Chiedi parere|Rifai)$/ }).click();
  await expect(block.getByRole('alert')).toContainText('Inserisci il profilo nelle impostazioni');
  await expect(block.getByRole('link', { name: 'Impostazioni' })).toHaveAttribute('href', '/desk/settings/lavoro');
});

test('Pareri mancanti shows progress and does not start twice', async ({ page, pc }) => {
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  // Earlier specs may have judged every posting: a new description (unique per run) makes one opinion
  // outdated, so one is always missing.
  const rows = (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs;
  const target = rows.find((job: { title: string }) => job.title === 'Web Developer Junior');
  const original: string = target.description;
  await pc.post('/trpc/lavoro.edit', {
    data: { key: target.key, job: { description: `Descrizione per pareri mancanti ${Date.now()}` } },
  });
  await page.reload();
  // The provider waits while the file exists, so one missing opinion still shows a running job.
  writeFileSync(opinionHoldFile(), '');
  try {
    // Earlier specs leave the count on screen before this collection even starts, and a collection
    // starting or ending loses a menu opened meanwhile: reopen until the item can be clicked.
    const more = page.getByRole('button', { name: 'Altre azioni di raccolta' });
    await expect(async () => {
      if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click({ timeout: 2000 });
      await page.getByRole('menuitem', { name: /^Pareri mancanti \(\d+\)$/ }).click({ timeout: 2000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole('status').filter({ hasText: /^Pareri \d+ di \d+$/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /^Pareri/ })).toBeVisible();
    await more.click();
    await expect(page.getByRole('menuitem', { name: /^Pareri \d+ di \d+$/ })).toBeDisabled();
    await page.keyboard.press('Escape');
    const second = await pc.post('/trpc/lavoro.pareriMancanti', { data: {} });
    expect((await second.json()).result.data.started).toBe(false);
    await page.getByRole('button', { name: /^Pareri/ }).click();
    await page.getByRole('button', { name: 'Apri', exact: true }).click();
    await expect(page).toHaveURL(/\/desk\/system\?tab=jobs$/);
    await expect(page.getByRole('button', { name: /lavoro\.pareri In esecuzione/ })).toBeVisible();
  } finally {
    rmSync(opinionHoldFile(), { force: true });
    // Later specs read this posting's seeded description.
    await pc.post('/trpc/lavoro.edit', { data: { key: target.key, job: { description: original } } });
    // The job ends on its own: wait, or the next spec meets "Pareri 1 di 1" in the menu.
    await expect
      .poll(async () => (await (await pc.get('/trpc/lavoro.state')).json()).result.data.pareri?.running, {
        timeout: 30_000,
      })
      .toBe(false);
  }
});

test('a verdict appears beside the score in cards and rows', async ({ page }) => {
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  await page.getByText('Frontend Developer React').first().click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('button', { name: /Chiedi parere|Rifai/ }).click();
  await expect(dialog.getByRole('button', { name: 'Rifai' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Chiudi', exact: true }).click();
  const card = page.locator('[data-posting-key]').filter({ hasText: 'Frontend Developer React' });
  await expect(card.getByRole('img', { name: 'Parere: Possibilità alta, motivi Dominio, RAL' })).toBeVisible();
  await page.getByRole('button', { name: 'Opzioni vista' }).click();
  await page.getByRole('button', { name: 'Righe' }).click();
  await expect(card.getByRole('img', { name: 'Parere: Possibilità alta, motivi Dominio, RAL' })).toBeVisible();
});

test('verdict variants remain readable in the 4K posting list', async ({ page, pc }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 3840, height: 2160 });
  await page.goto('/desk/ricerca?sort=score');
  await page.getByRole('button', { name: 'Raccogli', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Da valutare 6' })).toBeVisible();
  const rows = (await (await pc.get('/trpc/lavoro.list')).json()).result.data.jobs;
  const ask = rows.find((job: { title: string }) => job.title === 'Web Developer Junior');
  const reject = rows.find((job: { title: string }) => job.title === 'Fullstack Developer Web');
  await pc.post('/trpc/lavoro.requestOpinion', { data: { key: ask.key, redo: true } });
  await pc.post('/trpc/lavoro.requestOpinion', { data: { key: reject.key, redo: true } });
  await pc.post('/trpc/lavoro.edit', {
    data: { key: ask.key, job: { description: 'Descrizione inventata modificata' } },
  });
  await page.reload();
  const askCard = page.locator('[data-posting-key]').filter({ hasText: 'Web Developer Junior' });
  const rejectCard = page.locator('[data-posting-key]').filter({ hasText: 'Fullstack Developer Web' });
  const badge = askCard.getByRole('img', { name: 'Parere: Possibilità media, motivi Dominio' });
  await expect(badge).toHaveClass(/opacity-50/);
  await badge.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Da aggiornare');
  const rejected = rejectCard.getByRole('img', { name: /Parere: Possibilità bassa/ });
  await expect(rejected).toBeVisible();
  await expect(rejected).not.toHaveClass(/danger/);
  await expect(askCard.getByText('Non detto: Azienda', { exact: true })).toBeVisible();
  await page.screenshot({ path: '/tmp/hub-23p3-cards.png' });
  await page.getByRole('button', { name: 'Opzioni vista' }).click();
  await page.getByRole('button', { name: 'Righe' }).click();
  await page.keyboard.press('Escape');
  await expect(askCard.getByRole('img', { name: /Parere: Possibilità media/ })).toBeVisible();
  await page.screenshot({ path: '/tmp/hub-23p3-rows.png' });
  await pc.post('/trpc/lavoro.edit', { data: { key: ask.key, job: { description: ask.description } } });
});

test('the empty state does not show while the first list is loading', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/trpc/*lavoro.page*', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/desk/ricerca');
  await expect(page.getByRole('button', { name: 'Altre azioni di raccolta' })).toBeVisible();
  await expect(page.getByText('Nessun annuncio da valutare')).toHaveCount(0);
  release();
  await expect(page.getByRole('button', { name: /^Da valutare/ })).toBeVisible();
});

// After Pareri mancanti on purpose: its menu item shows while a posting still lacks an opinion.
test('the Raccogli menu lists only the actions that apply', async ({ page }) => {
  await page.goto('/desk/ricerca');
  await page.getByRole('button', { name: 'Altre azioni di raccolta' }).click();
  const menu = page.getByRole('menu', { name: 'Altre azioni di raccolta' });
  await expect(menu.getByRole('menuitem', { name: 'Importa da link' })).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: /^Pareri/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
});
