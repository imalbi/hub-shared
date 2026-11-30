import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeClock } from './fake-clock.ts';
import { runPools } from './pool.ts';

type Item = { site: string; id: number };
const items = (site: string, count: number): Item[] => Array.from({ length: count }, (_, id) => ({ site, id }));
const settings = (patch: { workersPerSite?: number; workersBySite?: { indeed?: number }; pauseSeconds?: number }) => ({
  workersPerSite: 1,
  workersBySite: {},
  pauseSeconds: 0,
  ...patch,
});

void test('a site runs at most its own number of searches at once, and sites do not wait for each other', async () => {
  const { clock, drain } = createFakeClock();
  const begin = clock.now();
  const active = new Map<string, number>();
  const peak = new Map<string, number>();
  await Promise.all([
    runPools(
      [...items('indeed', 4), ...items('linkedin', 3)],
      settings({ workersBySite: { indeed: 2 } }),
      clock,
      new AbortController().signal,
      async ({ site }) => {
        active.set(site, (active.get(site) ?? 0) + 1);
        peak.set(site, Math.max(peak.get(site) ?? 0, active.get(site) ?? 0));
        await clock.sleep(100);
        active.set(site, (active.get(site) ?? 0) - 1);
      },
      () => undefined,
    ),
    drain(),
  ]);
  assert.deepEqual([peak.get('indeed'), peak.get('linkedin')], [2, 1]);
  // linkedin: 3 searches one after another; indeed: 4 searches two at a time, which is shorter
  assert.equal(clock.now() - begin, 300);
});

void test('starts on the same site are at least pauseSeconds apart, whatever the number of workers', async () => {
  const { clock, drain } = createFakeClock();
  const begin = clock.now();
  const starts = new Map<string, number[]>();
  const waits: Array<[string, number | null]> = [];
  await Promise.all([
    runPools(
      [...items('indeed', 3), ...items('linkedin', 1)],
      settings({ workersPerSite: 2, pauseSeconds: 3 }),
      clock,
      new AbortController().signal,
      async ({ site }) => {
        starts.set(site, [...(starts.get(site) ?? []), clock.now() - begin]);
        await clock.sleep(10);
      },
      (site, seconds) => waits.push([site, seconds]),
    ),
    drain(),
  ]);
  // another site has its own rhythm: linkedin starts at once, not behind indeed's pause
  assert.deepEqual(starts.get('indeed'), [0, 3000, 6000]);
  assert.deepEqual(starts.get('linkedin'), [0]);
  // two workers wait at once: the report is the longest wait left, and it clears only when the last one ends
  assert.deepEqual(waits, [
    ['indeed', 3],
    ['indeed', 6],
    ['indeed', 3],
    ['indeed', null],
  ]);
});

void test('cancelling during a pause ends it at once and starts nothing else', async () => {
  const { clock, advance } = createFakeClock();
  const controller = new AbortController();
  const started: number[] = [];
  const pools = runPools(
    items('indeed', 3),
    settings({ pauseSeconds: 30 }),
    clock,
    controller.signal,
    async ({ id }) => {
      started.push(id);
    },
    () => undefined,
  );
  await advance(1000);
  assert.deepEqual(started, [0]);
  controller.abort();
  await pools;
  assert.deepEqual(started, [0]);
});

void test('slow single-worker A cannot block the complete multi-worker B queue', async () => {
  const { clock, advance, drain } = createFakeClock();
  const begin = clock.now();
  const starts: Array<[string, number, number]> = [];
  const finishes: Array<[string, number]> = [];
  const pools = runPools(
    [...items('indeed', 2), ...items('linkedin', 4)],
    settings({ workersPerSite: 2, workersBySite: { indeed: 1 } }),
    clock,
    new AbortController().signal,
    async ({ site, id }) => {
      starts.push([site, id, clock.now() - begin]);
      await clock.sleep(site === 'indeed' ? 10000 : 100);
      finishes.push([site, clock.now() - begin]);
    },
    () => undefined,
  );
  await advance(200);
  assert.deepEqual(
    starts.filter(([site]) => site === 'indeed'),
    [['indeed', 0, 0]],
  );
  assert.deepEqual(
    starts.filter(([site]) => site === 'linkedin').map(([, , at]) => at),
    [0, 0, 100, 100],
  );
  assert.deepEqual(finishes, [
    ['linkedin', 100],
    ['linkedin', 100],
    ['linkedin', 200],
    ['linkedin', 200],
  ]);
  await drain();
  await pools;
  assert.deepEqual(
    starts.filter(([site]) => site === 'indeed'),
    [
      ['indeed', 0, 0],
      ['indeed', 1, 10000],
    ],
  );
  assert.equal(clock.now() - begin, 20000);
});

void test('per-site limits sum without a global cap and abort clears active plus reserved waits', async () => {
  for (const pauseSeconds of [0, 3]) {
    const { clock, advance, pending } = createFakeClock();
    const controller = new AbortController();
    const started: string[] = [];
    const pools = runPools(
      ['indeed', 'linkedin', 'rss', 'ats'].flatMap((site) => items(site, 4)),
      settings({ workersPerSite: 2, pauseSeconds }),
      clock,
      controller.signal,
      async ({ site, id }) => {
        started.push(`${site}:${id}`);
        await clock.sleep(10000, controller.signal);
      },
      () => undefined,
    );
    await advance(1000);
    assert.equal(started.length, pauseSeconds ? 4 : 8);
    const before = [...started];
    controller.abort();
    await pools;
    await advance(60000);
    assert.deepEqual(started, before);
    assert.equal(pending(), 0);
  }
});

void test('a blocked site cancels reserved pauses and skips its queue without stopping other sites', async () => {
  const { clock, drain, pending } = createFakeClock();
  const started: string[] = [];
  const pools = runPools(
    [...items('linkedin', 8), ...items('indeed', 1)],
    settings({ workersPerSite: 2, pauseSeconds: 6 }),
    clock,
    new AbortController().signal,
    async ({ site }) => {
      started.push(site);
      return site === 'linkedin' ? 'stop' : undefined;
    },
    () => undefined,
  );
  const [skipped] = await Promise.all([pools, drain()]);
  assert.equal(skipped, 7);
  assert.deepEqual(started, ['linkedin', 'indeed']);
  assert.equal(pending(), 0);
});
