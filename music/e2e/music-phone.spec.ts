import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '../../../apps/e2e/tests/fixtures.ts';
import { answerQueries, restoreDesktop } from '../../../apps/e2e/tests/desktop.ts';
import { PC_URL, SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';

const PHONE = { width: 390, height: 844 };
const SMALL_PHONE = { width: 375, height: 812 };
const shotDir = process.env.HUB_E2E_SHOTS;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

async function shot(page: Page, name: string) {
  if (!shotDir) return;
  mkdirSync(shotDir, { recursive: true });
  await page.screenshot({ path: join(shotDir, `${name}.png`), fullPage: false });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function expectTapTargets(locator: ReturnType<Page['locator']>) {
  const count = await locator.count();
  for (let i = 0; i < count; i++) {
    const el = locator.nth(i);
    if (!(await el.isVisible())) continue;
    const box = await el.boundingBox();
    if (!box) continue;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
}

async function postJson(pc: { post: Page['request']['post'] }, path: string, data: Record<string, unknown> = {}) {
  const response = await pc.post(path, { data, headers: { 'content-type': 'application/json' } });
  expect(response.ok()).toBe(true);
  return response;
}

async function readId(response: Awaited<ReturnType<typeof postJson>>): Promise<number> {
  const body: unknown = await response.json();
  if (
    isRecord(body) &&
    isRecord(body.result) &&
    isRecord(body.result.data) &&
    typeof body.result.data.id === 'number'
  ) {
    return body.result.data.id;
  }
  throw new Error('Expected numeric id in tRPC response');
}

async function interceptSubscriptions(
  page: Page,
  rewrite: (path: string, data: unknown) => { hold?: boolean; data: unknown },
) {
  const waiting: (string | Buffer)[] = [];
  let released = false;
  let flush: (() => void) | null = null;
  await page.routeWebSocket(/\/trpc/, (socket) => {
    const server = socket.connectToServer();
    const pathById = new Map<unknown, string>();
    flush = () => {
      released = true;
      for (const message of waiting.splice(0)) socket.send(message);
    };
    socket.onMessage((message) => {
      const parsed: unknown = JSON.parse(message.toString());
      for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
        if (isRecord(item) && isRecord(item.params) && typeof item.params.path === 'string') {
          pathById.set(item.id, item.params.path);
        }
      }
      server.send(message);
    });
    server.onMessage((message) => {
      const parsed: unknown = JSON.parse(message.toString());
      if (isRecord(parsed) && isRecord(parsed.result) && parsed.result.type === 'data') {
        const path = pathById.get(parsed.id);
        if (path) {
          const decision = rewrite(path, parsed.result.data);
          const next = JSON.stringify({ ...parsed, result: { ...parsed.result, data: decision.data } });
          if (decision.hold && !released) {
            waiting.push(next);
            return;
          }
          socket.send(next);
          return;
        }
      }
      socket.send(message);
    });
  });
  return () => flush?.();
}

function volumeReadout(container: ReturnType<Page['locator']>, text: string) {
  return container.locator('span:not([aria-hidden="true"])').getByText(text, { exact: true });
}

test.describe('Media phone layout', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(PHONE);
  });

  test.afterEach(async ({ pc }) => {
    await restoreDesktop(pc);
    await postJson(pc, '/trpc/music.setVolume', { volume: 100 });
    await postJson(pc, '/trpc/music.stop');
  });

  test('Preferiti says when playlists and songs cannot be read', async ({ page }) => {
    await page.route(/music\.(favorites|playlists)/, (route) =>
      route.fulfill({ status: 500, json: { error: { message: 'down' } } }),
    );
    await page.goto('/desk/media');
    await page.getByRole('tab', { name: 'Preferiti' }).click();
    await expect(page.getByRole('region', { name: 'Playlist' }).getByRole('status')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('region', { name: 'Preferiti' }).getByRole('status')).toHaveText(
      'Lettore musicale non raggiungibile',
      { timeout: 15_000 },
    );
  });

  test('Ascolta says when the queue cannot be read instead of loading forever', async ({ page }) => {
    await page.routeWebSocket(/\/trpc/, (socket) => {
      const server = socket.connectToServer();
      const queueIds = new Set<unknown>();
      socket.onMessage((message) => {
        const parsed: unknown = JSON.parse(message.toString());
        for (const item of Array.isArray(parsed) ? parsed : [parsed])
          if (isRecord(item) && isRecord(item.params) && item.params.path === 'music.onQueue') queueIds.add(item.id);
        server.send(message);
      });
      server.onMessage((message) => {
        const parsed: unknown = JSON.parse(message.toString());
        if (!isRecord(parsed) || !queueIds.has(parsed.id)) return socket.send(message);
        const data = { code: 'PAYLOAD_TOO_LARGE', httpStatus: 413 };
        socket.send(JSON.stringify({ id: parsed.id, error: { message: 'Response too large', code: -32013, data } }));
      });
    });
    await page.goto('/desk/media');
    await expect(page.getByText('Lettore musicale non raggiungibile')).toBeVisible({ timeout: 15_000 });
  });

  test('the volume follows a finger at once, is easy to reach, and ignores a scroll that starts on it', async ({
    page,
    pc,
  }) => {
    await postJson(pc, '/trpc/music.setVolume', { volume: 70 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await page.goto('/desk/media');
    const slider = page.getByRole('region', { name: 'Player musicale' }).getByRole('slider', { name: 'Volume musica' });
    await expect(slider).toHaveValue('70');
    const box = await slider.boundingBox();
    if (!box) throw new Error('The volume must be laid out');
    const at = (share: number) => box.x + box.width * share;
    const middle = box.y + box.height / 2;
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
    const sent: string[] = [];
    page.on('request', (r) => {
      if (r.url().includes('music.setVolume')) sent.push(r.postData() ?? '');
    });

    // A scroll that starts on the bar leaves the volume alone.
    await touch('touchStart', at(0.2), middle);
    for (let i = 1; i <= 6; i++) await touch('touchMove', at(0.2), middle - i * 12);
    await touch('touchEnd');
    await expect(slider).toHaveValue('70');
    expect(sent).toEqual([]);

    // The drag starts 14 px off the line, within a finger's reach, and the dot sits under the finger with no delay.
    await page.evaluate(() => document.querySelectorAll('*').forEach((el) => (el.scrollTop = 0)));
    await touch('touchStart', at(0.6), middle + 14);
    for (const share of [0.55, 0.45, 0.3]) await touch('touchMove', at(share), middle + 14);
    // Read again until it holds: the last move can still be waiting for its frame. The finger stays down meanwhile.
    const distance = () =>
      slider.evaluate((el, target) => {
        const thumb = el.parentElement?.parentElement?.querySelector(':scope > span');
        if (!thumb) throw new Error('The slider must draw its dot');
        const rect = thumb.getBoundingClientRect();
        return Math.abs(rect.x + rect.width / 2 - target);
      }, at(0.3));
    await expect.poll(distance, { timeout: 1_000 }).toBeLessThanOrEqual(4);
    expect(sent).toEqual([]);
    await touch('touchEnd');
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toContain('"volume":30');

    // A tap on the track moves it there.
    await touch('touchStart', at(0.8), middle);
    await touch('touchEnd');
    await expect.poll(() => sent.length).toBe(2);
    expect(sent[1]).toContain('"volume":80');
  });

  test('main view: single column, player with always-visible volume, output popover only, Prossimi with Ferma, no Per te', async ({
    page,
    pc,
  }) => {
    await postJson(pc, '/trpc/music.setVolume', { volume: 70 });
    await postJson(pc, '/trpc/music.play', { id: '00000000000' });

    await page.goto(`${PC_URL}/desk/media`);

    await expect(page.getByRole('searchbox', { name: 'Cerca musica' })).toBeVisible();
    const tablist = page.getByRole('tablist', { name: 'Libreria' });
    await expect(tablist.getByRole('tab', { name: 'Ascolta' })).toHaveAttribute('aria-selected', 'true');
    await expect(tablist.getByRole('tab', { name: 'Preferiti' })).toBeVisible();
    await expect(tablist.getByRole('tab', { name: 'Cronologia' })).toBeVisible();

    // Suggestions ("Per te") stay on the desk only.
    await expect(page.getByRole('heading', { name: 'Per te' })).toHaveCount(0);

    // The page's bar is on the screen edge, not over the cards.
    const scroller = (await page.locator('[data-music-scroller]').boundingBox())!;
    expect([scroller.x, scroller.width]).toEqual([0, page.viewportSize()?.width]);

    // Player card: controls + always-visible volume slider with percentage.
    const player = page.getByRole('region', { name: 'Player musicale' });
    await expect(player).toBeVisible();
    await expect(player.getByRole('button', { name: 'Brano precedente' })).toBeVisible();
    await expect(player.getByRole('button', { name: /Metti in pausa la musica|Riproduci musica/ })).toBeVisible();
    await expect(player.getByRole('button', { name: 'Brano successivo' })).toBeVisible();
    await expect(player.getByRole('button', { name: /^Preferito / })).toBeVisible();
    await expect(player.getByRole('slider', { name: 'Volume musica' })).toHaveValue('70');
    await expect(volumeReadout(player, '70%')).toBeVisible();

    // Output button shows headphones icon only and opens only output choice (no volume slider inside dialog).
    const outputBtn = player.getByRole('button', { name: /^Uscita audio:/ });
    await expect(outputBtn).toBeVisible();
    expect((await outputBtn.innerText()).trim()).toBe('');
    await outputBtn.click();
    const dialog = page.getByRole('dialog', { name: 'Audio' });
    await expect(dialog.getByRole('toolbar', { name: 'Uscite configurate' })).toBeVisible();
    await expect(dialog.getByRole('slider', { name: 'Volume musica' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Casse' }).click();
    await expect(dialog.getByRole('button', { name: 'Casse' })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    // The page is inert until the drawer has closed.
    await expect(dialog).toBeHidden();

    // Volume slider updates music.setVolume only (system volume stays unchanged).
    const beforeSystem = (await (await pc.get('/trpc/audio.state')).json()).result.data.volume;
    const slider = player.getByRole('slider', { name: 'Volume musica' });
    await slider.focus();
    const volumeReq = page.waitForRequest((r) => r.url().includes('music.setVolume') && r.method() === 'POST');
    await slider.press('Home');
    expect((await volumeReq).postData()).toContain('"volume":0');
    await expect(volumeReadout(player, '0%')).toBeVisible();
    const afterSystem = (await (await pc.get('/trpc/audio.state')).json()).result.data.volume;
    expect(afterSystem).toBe(beforeSystem);

    // Restore 70% for screenshot matching the board.
    const restoreMax = page.waitForResponse(
      (r) => r.url().includes('music.setVolume') && r.request().method() === 'POST',
    );
    await slider.press('End');
    await restoreMax;
    await postJson(pc, '/trpc/music.setVolume', { volume: 70 });
    await page.reload();
    await expect(volumeReadout(page.getByRole('region', { name: 'Player musicale' }), '70%')).toBeVisible();

    // Prossimi shows Ferma (no Salta button).
    const upcoming = page.getByRole('region', { name: 'Prossimi' });
    await expect(upcoming.getByRole('heading', { name: 'Prossimi' })).toBeVisible();
    await expect(upcoming.getByRole('button', { name: 'Ferma' })).toBeVisible();
    await expect(upcoming.getByRole('button', { name: 'Salta' })).toHaveCount(0);
    await expect(upcoming.getByText('Brano 2', { exact: true })).toBeVisible();

    await expectTapTargets(player.getByRole('button'));
    await expectTapTargets(upcoming.getByRole('button', { name: 'Ferma' }));
    await expectTapTargets(upcoming.getByRole('button', { name: /^Preferito / }));
    await expectTapTargets(upcoming.locator('li'));
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTel');

    // Single scroller: scrolling to the end leaves the last row clear above the bottom pill.
    const clearance = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-music-scroller]');
      const pill = document.querySelector<HTMLElement>('nav[aria-label]');
      const rows = document.querySelectorAll<HTMLElement>('section[aria-label="Prossimi"] li');
      const last = rows[rows.length - 1];
      if (!scroller || !pill || !last) return null;
      scroller.scrollTop = scroller.scrollHeight;
      return {
        lastBottom: last.getBoundingClientRect().bottom,
        pillTop: pill.getBoundingClientRect().top,
      };
    });
    expect(clearance).not.toBeNull();
    expect(clearance!.lastBottom).toBeLessThanOrEqual(clearance!.pillTop + 1);

    await page.setViewportSize(SMALL_PHONE);
    await expectNoHorizontalScroll(page);
  });

  test('search hides tabs, shows mini player above bottom pill, and last row clears it', async ({ page, pc }) => {
    await postJson(pc, '/trpc/music.play', { id: '00000000000' });
    await page.goto(`${PC_URL}/desk/media`);

    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('canzone');
    const results = page.getByRole('region', { name: 'Risultati' });
    await expect(results.getByRole('button', { name: 'Riproduci Brano 1', exact: true })).toBeVisible();
    await expect(page.getByRole('tablist', { name: 'Libreria' })).toHaveCount(0);

    // Mini player sits above bottom pill with title, artist, play/pause, next.
    const mini = page.getByRole('region', { name: 'In riproduzione', exact: true });
    await expect(mini).toBeVisible();
    await expect(mini.getByRole('button', { name: /Metti in pausa la musica|Riproduci musica/ })).toBeVisible();
    await expect(mini.getByRole('button', { name: 'Brano successivo' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Player musicale' })).toHaveCount(0);

    await expectTapTargets(mini.getByRole('button'));
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTelCerca');

    // Last search row clears the mini player top edge.
    const positions = await page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[data-music-scroller]');
      const miniBar = document.querySelector<HTMLElement>('section[aria-label="In riproduzione"]');
      const pill = document.querySelector<HTMLElement>('nav[aria-label]');
      const rows = document.querySelectorAll<HTMLElement>('section[aria-label="Risultati"] li');
      const last = rows[rows.length - 1];
      if (!scroller || !miniBar || !pill || !last) return null;
      scroller.scrollTop = scroller.scrollHeight;
      return {
        miniBottom: miniBar.getBoundingClientRect().bottom,
        pillTop: pill.getBoundingClientRect().top,
        lastBottom: last.getBoundingClientRect().bottom,
        miniTop: miniBar.getBoundingClientRect().top,
      };
    });
    expect(positions).not.toBeNull();
    expect(positions!.miniBottom).toBeLessThanOrEqual(positions!.pillTop + 1);
    expect(positions!.lastBottom).toBeLessThanOrEqual(positions!.miniTop + 1);

    await page.setViewportSize(SMALL_PHONE);
    await expectNoHorizontalScroll(page);
  });

  test('Preferiti shows playlists first without desk editing controls, Cronologia and Artist keep mini player', async ({
    page,
    pc,
  }) => {
    const playlistId = await readId(await postJson(pc, '/trpc/music.createPlaylist', { name: 'Mattina presto' }));
    try {
      await postJson(pc, '/trpc/music.addToPlaylist', {
        playlistId,
        id: '00000000000',
        title: 'Brano 1',
        artist: 'Artista',
      });
      await postJson(pc, '/trpc/music.toggleFavorite', { id: '00000000001', title: 'Brano 2', artist: 'Artista' });
      await postJson(pc, '/trpc/music.play', { id: '00000000000' });

      await page.goto(`${PC_URL}/desk/media`);
      const tablist = page.getByRole('tablist', { name: 'Libreria' });
      await tablist.getByRole('tab', { name: 'Preferiti' }).click();

      const playlistsSection = page.getByRole('region', { name: 'Playlist', exact: true });
      const favSection = page.getByRole('region', { name: 'Preferiti', exact: true });
      await expect(playlistsSection.getByRole('heading', { name: 'Playlist' })).toBeVisible();
      await expect(favSection.getByRole('heading', { name: 'Preferiti' })).toBeVisible();

      // Playlists appear before Favorites.
      const order = await page.evaluate(() => {
        const p = document.querySelector('section[aria-label="Playlist"]');
        const f = document.querySelector('section[aria-label="Preferiti"]');
        if (!p || !f) return null;
        return p.getBoundingClientRect().top < f.getBoundingClientRect().top;
      });
      expect(order).toBe(true);

      // No create/rename/reorder controls on phone.
      await expect(page.getByRole('button', { name: 'Crea playlist' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Aggiungi .* a playlist$/ })).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'In riproduzione', exact: true })).toBeVisible();
      await expectNoHorizontalScroll(page);
      await shot(page, 'MediaTelLibreria');

      // Open local playlist: play and back only (no rename, delete, move or remove).
      await playlistsSection.getByRole('button', { name: /Mattina presto/ }).click();
      await expect(page.getByRole('button', { name: 'Tutte le playlist' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Riproduci playlist' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Rinomina' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Tieni premuto per eliminare playlist' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Sposta (su|giù)/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: /^Rimuovi / })).toHaveCount(0);
      await expect(page.getByRole('region', { name: 'In riproduzione', exact: true })).toBeVisible();

      // Cronologia shows mini player.
      await tablist.getByRole('tab', { name: 'Cronologia' }).click();
      await expect(page.getByRole('region', { name: 'Cronologia' })).toBeVisible();
      await expect(page.getByRole('region', { name: 'In riproduzione', exact: true })).toBeVisible();

      // Artist view stacks in one column and keeps mini player.
      await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('canzone');
      await page.getByRole('region', { name: 'Risultati' }).getByRole('button', { name: 'Artista' }).first().click();
      await expect(page.getByRole('heading', { name: 'Artista', exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'In riproduzione', exact: true })).toBeVisible();
      await expectNoHorizontalScroll(page);
    } finally {
      await postJson(pc, '/trpc/music.deletePlaylist', { id: playlistId, confirmed: true });
      await postJson(pc, '/trpc/music.toggleFavorite', { id: '00000000001', title: 'Brano 2', artist: 'Artista' });
    }
  });

  test('nothing playing state shows Ascoltati di recente grid', async ({ page, pc }) => {
    await postJson(pc, '/trpc/music.stop');
    await pc.post(`${SERVER_URL}/__fake/player`, { data: { gone: true } });
    await answerQueries(page, {
      'music.recent': [
        { id: '00000000001', title: 'Fanali spenti', artist: 'Le Maree', cover: null },
        { id: '00000000002', title: 'Tetti di zinco', artist: 'Orchestra Minima', cover: null },
        { id: '00000000003', title: 'Neve a mezzogiorno', artist: 'Ada Torrente', cover: null },
        { id: '00000000004', title: 'Ultimo tram', artist: 'Le Maree', cover: null },
      ],
    });

    await page.goto(`${PC_URL}/desk/media`);
    await expect(page.getByText('Niente in riproduzione')).toBeVisible();
    await expect(page.getByText('Scegli un brano: si sente dal PC.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Ascoltati di recente' })).toBeVisible();
    await expect(page.getByText('Fanali spenti')).toBeVisible();
    await expect(page.getByRole('region', { name: 'In riproduzione', exact: true })).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTelStati-empty');
  });

  test('loading state shows card and list skeletons', async ({ page }) => {
    const release = await interceptSubscriptions(page, (path, data) =>
      path === 'music.onQueue' ? { hold: true, data } : { data },
    );
    try {
      await page.goto(`${PC_URL}/desk/media`);
      const statuses = page.getByRole('status', { name: 'Caricamento' });
      await expect(statuses.first()).toBeVisible();
      await expectNoHorizontalScroll(page);
      await shot(page, 'MediaTelStati-loading');
      release();
      await expect(statuses).toHaveCount(0);
    } finally {
      release();
      await page.close();
    }
  });

  test('PC off state hides search and tabs and shows Accendi PC', async ({ page }) => {
    let wakeTarget: string | null = null;
    await answerQueries(page, { 'wake.targets': ['pc-main'] });
    await page.route('**/trpc/*wake.send*', async (route) => {
      const url = new URL(route.request().url());
      const body: unknown = route.request().postDataJSON();
      const first = isRecord(body) && isRecord(body['0']) ? body['0'] : body;
      if (isRecord(first) && typeof first.target === 'string') wakeTarget = first.target;
      const result = { result: { data: { ok: true } } };
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(url.searchParams.has('batch') ? [result] : result),
      });
    });
    await interceptSubscriptions(page, (path, data) =>
      path === 'nodes.onState'
        ? {
            data: {
              role: 'primary',
              remoteModules: { music: { online: false }, media: { online: false } },
              peers: [],
            },
          }
        : { data },
    );

    await page.goto(`${PC_URL}/desk/media`);
    await expect(page.getByRole('searchbox', { name: 'Cerca musica' })).toHaveCount(0);
    await expect(page.getByRole('tablist', { name: 'Libreria' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'PC spento' })).toBeVisible();
    await expect(page.getByText('Audio, media e comandi del PC tornano appena si riaccende.')).toBeVisible();
    const wakeBtn = page.getByRole('button', { name: 'Accendi PC' });
    await expect(wakeBtn).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTelStati-off');

    await wakeBtn.click();
    await expect.poll(() => wakeTarget).toBe('pc-main');
  });

  test('search error state shows Riprova and recovers on click', async ({ page }) => {
    let fail = true;
    await page.route('**/trpc/*music.search*', async (route) => {
      if (fail) {
        await route.fulfill({
          status: 503,
          contentType: 'application/json',
          body: JSON.stringify({
            error: { message: 'YouTube unavailable', code: -32603, data: { code: 'SERVICE_UNAVAILABLE' } },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto(`${PC_URL}/desk/media`);
    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('lanterne');
    await expect(page.getByRole('heading', { name: 'YouTube non raggiungibile' })).toBeVisible();
    const retry = page.getByRole('button', { name: 'Riprova' });
    await expect(retry).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTelStati-error');

    fail = false;
    await retry.click();
    await expect(
      page.getByRole('region', { name: 'Risultati' }).getByRole('button', { name: 'Riproduci Brano 1', exact: true }),
    ).toBeVisible();
  });

  test('long titles clamp cleanly with no horizontal overflow at 390 and 375', async ({ page, pc }) => {
    await postJson(pc, '/trpc/music.setVolume', { volume: 70 });
    await postJson(pc, '/trpc/music.play', { id: '00000000000' });

    const longTitle = 'Concerto per lanterne, vento di tramontana e pianoforte scordato (dal vivo a Castelbuono)';
    const longArtist = 'Orchestra Minima, Ada Torrente, Coro della Valle';
    const longRow = 'Suite per una stazione di provincia, secondo movimento';

    await interceptSubscriptions(page, (path, data) => {
      if (path === 'media.onState' && isRecord(data)) {
        return { data: { ...data, title: longTitle, artist: longArtist, lengthMs: 213000, positionMs: 72000 } };
      }
      if (path === 'music.onQueue' && isRecord(data)) {
        const upcoming = Array.isArray(data.upcoming) ? data.upcoming : [];
        const patched = upcoming.map((item, idx) =>
          idx === 0 && isRecord(item)
            ? { ...item, title: longRow, artists: [{ name: 'Orchestra Minima, Coro della Valle' }], seconds: 702 }
            : item,
        );
        return {
          data: {
            ...data,
            current: isRecord(data.current)
              ? { ...data.current, title: longTitle, artists: [{ name: longArtist }] }
              : data.current,
            upcoming: patched,
          },
        };
      }
      return { data };
    });

    await page.goto(`${PC_URL}/desk/media`);
    await expect(page.getByRole('region', { name: 'Player musicale' }).getByText(longTitle)).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shot(page, 'MediaTelStati-long');

    await page.setViewportSize(SMALL_PHONE);
    await expectNoHorizontalScroll(page);
  });
});
