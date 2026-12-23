import type { FastifyInstance } from '../../apps/server/src/core/module.ts';
export type CoverImage = {
  mime: 'image/png' | 'image/jpeg' | 'image/webp';
  bytes: Buffer;
};

export type CoverSize = 'tile';

const trackIdPattern = /^[A-Za-z0-9_-]{11}$/;
const artIdPattern = /^[A-Za-z0-9_-]{16,64}$/;

/** Relative routes: the module scope enforces Host, Origin, Sec-Fetch-Site and paired-device authentication. */
export function registerMusicCoverRoute(
  app: FastifyInstance,
  readCover: (id: string, size?: CoverSize) => Promise<CoverImage | null>,
  readArt?: (id: string) => Promise<CoverImage | null>,
) {
  app.get<{ Params: { id: string }; Querystring: { size?: unknown } }>('/cover/:id', async (req, reply) => {
    if (!trackIdPattern.test(req.params.id)) return reply.code(400).send({ error: 'Invalid track id' });
    const size = req.query.size;
    if (size !== undefined && size !== 'tile') return reply.code(400).send({ error: 'Invalid cover size' });
    const image = await readCover(req.params.id, size);
    if (!image) return reply.code(404).header('cache-control', 'no-store').send({ error: 'Cover unavailable' });
    return reply
      .header('cache-control', 'private, max-age=86400')
      .header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-origin')
      .type(image.mime)
      .send(image.bytes);
  });
  if (readArt) {
    app.get<{ Params: { id: string } }>('/art/:id', async (req, reply) => {
      if (!artIdPattern.test(req.params.id)) return reply.code(400).send({ error: 'Invalid art id' });
      const image = await readArt(req.params.id);
      if (!image) return reply.code(404).header('cache-control', 'no-store').send({ error: 'Cover unavailable' });
      return reply
        .header('cache-control', 'private, max-age=86400')
        .header('x-content-type-options', 'nosniff')
        .header('cross-origin-resource-policy', 'same-origin')
        .type(image.mime)
        .send(image.bytes);
    });
  }
}
