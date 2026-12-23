import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

// What made the volume test fail in company on 2026-12-23: a song left playing, and a title known only after a search.
for (const turn of [1, 2, 3])
  test(`turn ${turn} finds no song playing and no title from an earlier search`, async ({ pc }) => {
    const headers = { 'content-type': 'application/json' };
    const current = async () => (await (await pc.get('/trpc/music.queue')).json()).result.data.current;
    expect(await current()).toBeNull();
    expect((await pc.post('/trpc/music.play', { data: { id: '00000000006' }, headers })).ok()).toBe(true);
    expect((await current()).title).toBe('00000000006');
    const input = encodeURIComponent(JSON.stringify({ query: 'brano' }));
    expect((await pc.get(`/trpc/music.search?input=${input}`)).ok()).toBe(true);
  });
