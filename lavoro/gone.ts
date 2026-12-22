import { and, eq, isNull } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { comparisonKey } from './key.ts';
import { jobApplied, jobArchive, jobDeleted, jobs } from './schema.ts';
import type { Card } from './source.ts';

type Identity = { title: string; company: string; location: string };

/**
 * A source that read its whole listing proves that a posting it no longer lists is closed: archive the ones still
 * waiting in Da valutare. Applied, deleted, archived and blacklisted postings are the owner's (or a rule's) already.
 * One still listed under a new URL takes that URL instead, and one listed again leaves the archive if it got there on
 * its own.
 */
export function archiveGone(
  db: Db,
  site: string,
  cards: readonly Card[],
  at: Date,
  aliases: Readonly<Record<string, string>>,
) {
  const identity = (row: Identity) => comparisonKey(row.company, row.title, row.location, aliases);
  const urls = new Set(cards.map((card) => card.url));
  const listed = new Map(cards.map((card) => [identity(card), card.url]));
  const archive = new Map(
    db
      .select()
      .from(jobArchive)
      .all()
      .map((row) => [row.key, row.auto]),
  );
  const taken = new Set(
    [
      ...db.select({ key: jobDeleted.key }).from(jobDeleted).all(),
      ...db.select({ key: jobApplied.key }).from(jobApplied).all(),
    ].map((row) => row.key),
  );
  const saved = new Set(
    db
      .select({ url: jobs.url })
      .from(jobs)
      .all()
      .map((row) => row.url),
  );
  const rows = db
    .select({ key: jobs.key, url: jobs.url, title: jobs.title, company: jobs.company, location: jobs.location })
    .from(jobs)
    .where(and(eq(jobs.site, site), isNull(jobs.blacklistRule)))
    .all();
  let archived = 0;
  let restored = 0;
  db.transaction((tx) => {
    for (const row of rows) {
      const auto = archive.get(row.key);
      if (taken.has(row.key) || auto === false) continue;
      let open = urls.has(row.url);
      const moved = open ? undefined : listed.get(identity(row));
      if (moved !== undefined && !saved.has(moved)) {
        tx.update(jobs).set({ url: moved }).where(eq(jobs.key, row.key)).run();
        saved.add(moved);
        open = true;
      }
      if (open && auto) {
        tx.delete(jobArchive).where(eq(jobArchive.key, row.key)).run();
        restored++;
      } else if (!open && auto === undefined) {
        tx.insert(jobArchive).values({ key: row.key, at, auto: true }).run();
        archived++;
      }
    }
  });
  return { archived, restored };
}
