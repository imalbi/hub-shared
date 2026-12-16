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

async function setNode(
  pc: APIRequestContext,
  body: { online?: boolean; localLlm?: boolean; localLlmReply?: string; reset?: boolean },
) {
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

async function readFakeNodeStats(
  pc: APIRequestContext,
): Promise<{ online: boolean; localLlm: boolean; llmCalls: number }> {
  const res = await pc.get(`${SERVER_URL}/__fake/node`);
  expect(res.ok()).toBe(true);
  const body: unknown = await res.json();
  if (
    !isRecord(body) ||
    typeof body.online !== 'boolean' ||
    typeof body.localLlm !== 'boolean' ||
    typeof body.llmCalls !== 'number'
  ) {
    throw new Error(`Unexpected /__fake/node response: ${JSON.stringify(body)}`);
  }
  return { online: body.online, localLlm: body.localLlm, llmCalls: body.llmCalls };
}

test.describe('Lavoro over the node link', () => {
  test.afterAll(async ({ pc }) => {
    await setNode(pc, { reset: true });
  });

  test('waits on offline PC, shows launcher offline toast, and runs pending Pareri once on connect', async ({
    page,
    pc,
  }) => {
    await page.setViewportSize({ width: 3840, height: 2160 });
    await setNode(pc, { online: false, localLlm: false });
    expect((await readFakeNodeStats(pc)).llmCalls).toBe(0);

    await page.goto('/desk/ricerca');
    await page.getByRole('button', { name: 'Raccogli', exact: true }).click();

    const pareriOutput = page.locator('output').filter({ hasText: /Fermo a 0 di \d+: IA non raggiungibile/ });
    await expect(pareriOutput).toBeVisible(RESTARTED);
    const stoppedText = (await pareriOutput.textContent()) ?? '';
    const match = /Fermo a 0 di (\d+): IA non raggiungibile/.exec(stoppedText);
    expect(match).not.toBeNull();
    const totalPending = Number(match?.[1] ?? 0);
    expect(totalPending).toBeGreaterThan(0);

    await page.goto('/desk/ricerca?tab=candidature&candidature=all');
    const candidatureCard = page
      .locator('.group')
      .filter({ has: page.getByRole('heading', { name: 'Principal Engineer', exact: true }) });
    await candidatureCard.getByRole('button', { name: 'CV pronto: apri cartella', exact: true }).click();
    const toast = page.locator('[data-toast]').filter({ hasText: 'PC spento' });
    await expect(toast).toBeVisible();

    await page.goto('/desk/ricerca');
    const localLlmReply = JSON.stringify({
      verdict: 'alta',
      why: 'Esperienza coerente',
      fit: ['Dominio', 'RAL'],
      contro: [],
      next: 'Candidati',
      unverified: ['Sede'],
      codes: [],
    });
    await setNode(pc, { online: true, localLlm: true, localLlmReply });

    await expect(page.locator('output').filter({ hasText: `${totalPending} pareri fatti` })).toBeVisible(RESTARTED);
    await expect(page.getByText('IA non raggiungibile')).not.toBeVisible();
    await expect(
      page
        .locator('[data-posting-key]')
        .first()
        .getByRole('img', { name: /Parere: Possibilità alta/ }),
    ).toBeVisible();

    const statsAfterConnect = await readFakeNodeStats(pc);
    expect(statsAfterConnect.llmCalls).toBe(totalPending);
    await page.waitForTimeout(300);
    expect((await readFakeNodeStats(pc)).llmCalls).toBe(totalPending);
  });
});
