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

async function setNode(pc: APIRequestContext, body: { online?: boolean; localLlm?: boolean; reset?: boolean }) {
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

test.describe('Mail, brief and extraction on primary without PC peer', () => {
  test.afterAll(async ({ pc }) => {
    await pc.post('/trpc/layout.reset', { data: { zone: 'overview' } });
    await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: false, persist: true } });
    await setNode(pc, { reset: true });
  });

  test('lists and searches mail on primary while brief and extraction report PC spento', async ({ page, pc }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    expect((await pc.post(`${SERVER_URL}/__fake/assistant`, { data: { enabled: true, persist: true } })).ok()).toBe(
      true,
    );
    await setNode(pc, { online: false, localLlm: false });

    await page.goto('/desk/messaggi');
    const inbox = page.getByRole('region', { name: 'Posta in arrivo' });
    const row = (subject: string) => inbox.locator('li').filter({ hasText: subject }).locator('button[aria-pressed]');
    await expect(row('Offerta di colloquio')).toBeVisible();
    await expect(row('Newsletter di prova')).toBeVisible();

    const search = page.getByRole('textbox', { name: 'Cerca nella posta' });
    await search.fill('colloquio');
    await search.press('Enter');
    await expect(row('Offerta di colloquio')).toBeVisible();
    await expect(row('Newsletter di prova')).toHaveCount(0);

    const addedNoteRes = await pc.post('/trpc/notes.add', {
      data: { text: 'Promemoria test offline 2026-12-08' },
    });
    expect(addedNoteRes.ok()).toBe(true);
    const addedNoteBody: unknown = await addedNoteRes.json();
    const noteId =
      isRecord(addedNoteBody) &&
      isRecord(addedNoteBody.result) &&
      isRecord(addedNoteBody.result.data) &&
      typeof addedNoteBody.result.data.id === 'string'
        ? addedNoteBody.result.data.id
        : null;
    if (!noteId) throw new Error('Expected created note id');

    try {
      const extractionRes = await pc.post('/trpc/extraction.preview', {
        data: { kind: 'note', source: 'notes', id: noteId },
      });
      expect(extractionRes.status()).toBe(412);
      const extractionBody: unknown = await extractionRes.json();
      expect(
        isRecord(extractionBody) &&
          isRecord(extractionBody.error) &&
          isRecord(extractionBody.error.data) &&
          extractionBody.error.data.code === 'PRECONDITION_FAILED' &&
          extractionBody.error.message === 'Peer node offline',
      ).toBe(true);

      await pc.post('/trpc/layout.save', {
        data: { zone: 'overview', items: [{ widget: 'brief', size: 'medium', x: 0, y: 0 }] },
      });
      await page.goto('/desk');
      const panel = page.getByRole('region', { name: 'Brief del mattino' });
      await expect(panel.getByText('PC spento', { exact: true })).toBeVisible();
      await panel.getByRole('button', { name: 'Aggiorna', exact: true }).click();
      await expect(panel.getByText('PC spento', { exact: true })).toBeVisible();
      await expect(panel.getByText('Peer node offline')).toHaveCount(0);

      const briefRes = await pc.post('/trpc/calendar.brief.refresh', { data: null });
      expect(briefRes.status()).toBe(412);
      const briefBody: unknown = await briefRes.json();
      expect(
        isRecord(briefBody) &&
          isRecord(briefBody.error) &&
          isRecord(briefBody.error.data) &&
          briefBody.error.data.code === 'PRECONDITION_FAILED' &&
          briefBody.error.message === 'Peer node offline',
      ).toBe(true);
    } finally {
      await pc.post('/trpc/notes.remove', { data: { id: noteId } });
    }
  });
});
