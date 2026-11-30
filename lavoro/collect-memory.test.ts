import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFakeSource, makeCard } from './fake-source.ts';
import { createHarness, testProfile } from './harness.ts';
import { ingestSearch, type IngestContext } from './ingest.ts';
import { runPools } from './pool.ts';
import { createScorer } from './score.ts';
import type { Card } from './source.ts';

for (const size of [25, 50, 250, 1250]) {
  void test(`fake-clock memory census separates URL/key sets from overlapping card arrays: ${size}`, async (t) => {
    const source = createFakeSource({ describe: () => 'typescripty short description', describeDelayMs: 1 });
    const h = createHarness({ sources: [source], profile: testProfile((p) => (p.search.knownDays = 0)) });
    t.after(() => h.db.$client.close());
    const signal = new AbortController().signal;
    const context: IngestContext = {
      db: h.db,
      profile: h.deps.profile,
      scorer: createScorer(h.deps.profile),
      source,
      sourceContext: {
        signal,
        fetch: h.deps.fetch,
        now: h.clock.now,
        sleep: (ms) => h.clock.sleep(ms, signal),
        log: h.deps.log,
        isKnown: () => false,
        limits: h.deps.profile.search,
        sources: h.deps.profile.sources,
      },
      now: h.clock.now,
      signal,
      dryRun: true,
      blocked: new Set(),
      seen: new Set(),
      claimed: new Set(),
      accepted: new Map(),
    };
    globalThis.gc?.();
    const baseline = process.memoryUsage();
    let peakHeap = baseline.heapUsed;
    let peakRss = baseline.rss;
    const live = new Set<Card[]>();
    const peaks = { arrays: 0, cards: 0, cardBytes: 0 };
    const stringBytes = (values: Iterable<string>) => [...values].reduce((n, value) => n + Buffer.byteLength(value), 0);
    const inputs = ['indeed', 'linkedin'].flatMap((site) => Array.from({ length: 4 }, (_, id) => ({ site, id })));
    const start = h.clock.now();
    let repeated = 0;
    await Promise.all([
      runPools(
        inputs,
        { workersPerSite: 2, workersBySite: {}, pauseSeconds: 0 },
        h.clock,
        signal,
        async ({ site, id }) => {
          // The second wave repeats identical URLs and comparison keys in fresh card arrays.
          const base = 1000 + (site === 'indeed' ? 0 : Math.max(100, 2 * size)) + (id % 2) * size;
          const cards = Array.from({ length: size }, (_, i) => makeCard(site, base + i));
          live.add(cards);
          if (globalThis.gc) {
            globalThis.gc();
            const memory = process.memoryUsage();
            peakHeap = Math.max(peakHeap, memory.heapUsed);
            peakRss = Math.max(peakRss, memory.rss);
          }
          peaks.arrays = Math.max(peaks.arrays, live.size);
          peaks.cards = Math.max(
            peaks.cards,
            [...live].reduce((n, batch) => n + batch.length, 0),
          );
          peaks.cardBytes = Math.max(
            peaks.cardBytes,
            [...live].flat().reduce((n, card) => n + Buffer.byteLength(JSON.stringify(card)), 0),
          );
          try {
            const saved = await ingestSearch(context, cards);
            if (id >= 2) repeated += saved.counts.known;
          } finally {
            live.delete(cards);
          }
        },
        () => undefined,
      ),
      h.drain(),
    ]);
    assert.equal(h.clock.now() - start, size);
    assert.deepEqual([context.seen.size, context.claimed.size, repeated], [4 * size, 4 * size, 4 * size]);
    assert.deepEqual([peaks.arrays, peaks.cards, live.size, h.pending()], [4, 4 * size, 0, 0]);
    const seenBytes = stringBytes(context.seen);
    const claimedBytes = stringBytes(context.claimed);
    assert.equal(seenBytes, 3300 * (size / 25));
    assert.equal(claimedBytes, 3600 * (size / 25));
    assert.equal(peaks.cardBytes, 14500 * (size / 25));
    t.diagnostic(JSON.stringify({ unique: 4 * size, seenBytes, claimedBytes, ...peaks }));
    if (globalThis.gc) {
      globalThis.gc();
      const retained = process.memoryUsage();
      context.seen.clear();
      context.claimed.clear();
      context.accepted.clear();
      globalThis.gc();
      const released = process.memoryUsage();
      t.diagnostic(JSON.stringify({ gc: true, baseline, peakHeap, peakRss, retained, released }));
    }
  });
}
