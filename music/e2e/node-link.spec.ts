import { expect, test, type APIRequestContext } from '../../../apps/e2e/tests/fixtures.ts';
import { SERVER_URL } from '../../../apps/e2e/tests/hosts.ts';

const RESTARTED = { timeout: 30_000 };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

async function readNodeState(
  pc: APIRequestContext,
): Promise<{ role: string; peers: Array<{ nodeId: string; online: boolean }> } | null> {
  try {
    const res = await pc.get('/trpc/nodes.state');
    if (!res.ok()) return null;
    const body: unknown = await res.json();
    if (!isRecord(body) || !isRecord(body.result) || !isRecord(body.result.data)) return null;
    const data = body.result.data;
    if (typeof data.role !== 'string' || !Array.isArray(data.peers)) return null;
    const peers = data.peers.filter(
      (item): item is { nodeId: string; online: boolean } =>
        isRecord(item) && typeof item.nodeId === 'string' && typeof item.online === 'boolean',
    );
    return { role: data.role, peers };
  } catch {
    return null;
  }
}

async function setNode(pc: APIRequestContext, body: { online?: boolean; reset?: boolean }) {
  const res = await pc.post(`${SERVER_URL}/__fake/node`, { data: body });
  expect(res.ok()).toBe(true);
  const payload: unknown = await res.json();
  const pendingRestart = isRecord(payload) && (payload.restarting === true || payload.resetting === true);
  if (body.reset) {
    const expectedRole = process.env.HUB_E2E_NODE === '1' ? 'primary' : 'standalone';
    await expect
      .poll(async () => {
        const state = await readNodeState(pc);
        if (!state || state.role !== expectedRole) return false;
        return expectedRole === 'primary'
          ? state.peers.some((peer) => peer.nodeId === 'pc-main' && peer.online)
          : state.peers.length === 0;
      }, RESTARTED)
      .toBe(true);
    return;
  }
  if (pendingRestart || body.online !== undefined) {
    const expectedOnline = body.online ?? true;
    await expect
      .poll(async () => {
        const state = await readNodeState(pc);
        if (!state || state.role !== 'primary') return null;
        return state.peers.find((peer) => peer.nodeId === 'pc-main')?.online ?? null;
      }, RESTARTED)
      .toBe(expectedOnline);
  }
}

test.describe('Music over the node link', () => {
  test.afterAll(async ({ pc }) => {
    await setNode(pc, { reset: true });
  });

  test('music.play on primary reaches the fake PC player and streams queue state back', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await setNode(pc, { online: true });
    await pc.post('/trpc/music.stop', { data: {}, headers: { 'content-type': 'application/json' } });

    await page.goto('/desk/media');
    await page.getByRole('searchbox', { name: 'Cerca musica' }).fill('canzone');

    const played = page.waitForResponse(
      (response) => response.url().includes('music.play') && response.request().method() === 'POST',
    );
    await page
      .getByRole('region', { name: 'Risultati' })
      .getByRole('button', { name: 'Riproduci Brano 1', exact: true })
      .click();
    expect((await played).ok()).toBe(true);

    const stateRes = await pc.get('/trpc/music.state');
    expect(stateRes.ok()).toBe(true);
    const stateBody: unknown = await stateRes.json();
    const playing =
      isRecord(stateBody) &&
      isRecord(stateBody.result) &&
      isRecord(stateBody.result.data) &&
      isRecord(stateBody.result.data.playing)
        ? stateBody.result.data.playing
        : null;
    expect(playing?.id).toBe('00000000000');

    await page.getByRole('button', { name: 'Ascolta', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Prossimi' }).getByText('Brano 2')).toBeVisible();

    await pc.post('/trpc/music.stop', { data: {}, headers: { 'content-type': 'application/json' } });
  });

  test('with node off the player area shows PC spento and renaming a playlist still works', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await setNode(pc, { online: false });

    const createdRes = await pc.post('/trpc/music.createPlaylist', {
      data: { name: 'Da rinominare' },
      headers: { 'content-type': 'application/json' },
    });
    expect(createdRes.ok()).toBe(true);
    const createdBody: unknown = await createdRes.json();
    const playlistId =
      isRecord(createdBody) &&
      isRecord(createdBody.result) &&
      isRecord(createdBody.result.data) &&
      typeof createdBody.result.data.id === 'number'
        ? createdBody.result.data.id
        : null;
    if (playlistId === null) throw new Error('Expected created playlist id');

    try {
      const offlinePlay = await pc.post('/trpc/music.play', {
        data: { id: '00000000000' },
        headers: { 'content-type': 'application/json' },
      });
      expect(offlinePlay.status()).toBe(412);

      await page.goto('/desk/media');
      await expect(page.getByRole('region', { name: 'Prossimi' }).getByText('PC spento')).toBeVisible();

      const library = page.getByRole('region', { name: 'Playlist', exact: true });
      await library.getByRole('button', { name: /^Da rinominare \d+ bran[io]$/ }).click();
      await page.getByRole('button', { name: 'Rinomina', exact: true }).click();
      const input = page.getByRole('textbox', { name: 'Nome playlist', exact: true });
      await input.fill('Playlist offline');
      await input.press('Enter');

      await expect(page.getByRole('region', { name: 'Playlist offline' })).toBeVisible();
      await expect(library.getByRole('button', { name: /^Playlist offline \d+ bran[io]$/ })).toBeVisible();
    } finally {
      await pc.post('/trpc/music.deletePlaylist', {
        data: { id: playlistId, confirmed: true },
        headers: { 'content-type': 'application/json' },
      });
    }
  });

  test('playlist created on primary plays on the fake PC player with its songs', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await setNode(pc, { online: true });
    await pc.post('/trpc/music.stop', { data: {}, headers: { 'content-type': 'application/json' } });

    const createdRes = await pc.post('/trpc/music.createPlaylist', {
      data: { name: 'Mix primario' },
      headers: { 'content-type': 'application/json' },
    });
    expect(createdRes.ok()).toBe(true);
    const createdBody: unknown = await createdRes.json();
    const playlistId =
      isRecord(createdBody) &&
      isRecord(createdBody.result) &&
      isRecord(createdBody.result.data) &&
      typeof createdBody.result.data.id === 'number'
        ? createdBody.result.data.id
        : null;
    if (playlistId === null) throw new Error('Expected created playlist id');

    try {
      for (const track of [
        { id: 'plsong00001', title: 'Prima traccia', artist: 'Artista A' },
        { id: 'plsong00002', title: 'Seconda traccia', artist: 'Artista B' },
      ]) {
        const added = await pc.post('/trpc/music.addToPlaylist', {
          data: { playlistId, ...track },
          headers: { 'content-type': 'application/json' },
        });
        expect(added.ok()).toBe(true);
      }

      const played = await pc.post('/trpc/music.playPlaylist', {
        data: { id: playlistId },
        headers: { 'content-type': 'application/json' },
      });
      expect(played.ok()).toBe(true);

      const stateRes = await pc.get('/trpc/music.state');
      expect(stateRes.ok()).toBe(true);
      const stateBody: unknown = await stateRes.json();
      const playing =
        isRecord(stateBody) &&
        isRecord(stateBody.result) &&
        isRecord(stateBody.result.data) &&
        isRecord(stateBody.result.data.playing)
          ? stateBody.result.data.playing
          : null;
      expect(playing?.id).toBe('plsong00001');
      expect(playing?.title).toBe('Prima traccia');

      await page.goto('/desk/media');
      await page.getByRole('button', { name: 'Ascolta', exact: true }).click();
      await expect(page.getByRole('region', { name: 'Prossimi' }).getByText('Seconda traccia')).toBeVisible();
    } finally {
      await pc.post('/trpc/music.stop', { data: {}, headers: { 'content-type': 'application/json' } });
      await pc.post('/trpc/music.deletePlaylist', {
        data: { id: playlistId, confirmed: true },
        headers: { 'content-type': 'application/json' },
      });
    }
  });
});
