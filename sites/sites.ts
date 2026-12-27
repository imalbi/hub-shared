import { localDay, type ModuleInboxWriter } from '../../apps/server/src/core/module.ts';
import { and, desc, eq, gte, lt } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { m } from './copy.ts';
import { siteAlerts, siteChecks, siteDays } from './schema.ts';

const interval = 5 * 60_000;
function daysEnding(at: number) {
  const today = new Date(at);
  return Array.from({ length: 90 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 89 + index, 12);
    return localDay(date);
  });
}

type Check = { at: number; status: number | null; latency: number; error: string | null };
type Site = { name: string; url: string };
export async function probe(fetcher: typeof fetch, url: string): Promise<Check> {
  const at = Date.now();
  try {
    const signal = AbortSignal.timeout(10_000);
    let response = await fetcher(url, { method: 'HEAD', signal });
    if (response.status === 405 || response.status === 501) response = await fetcher(url, { method: 'GET', signal });
    // Only the status matters; an unread body keeps the connection busy until garbage collection.
    await response.body?.cancel();
    return { at, status: response.status, latency: Date.now() - at, error: null };
  } catch (error) {
    return {
      at,
      status: null,
      latency: Date.now() - at,
      error: error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network',
    };
  }
}

const isDown = (check: Check) => check.status === null || check.status >= 400;

/**
 * One notice after two failed rounds in a row, one when the site answers again. A round where every site
 * fails is the home line, so it says nothing and breaks the streak (with a single site it cannot be told apart).
 */
export function createSiteAlerts(db: Db, inbox: Pick<ModuleInboxWriter, 'write'>) {
  const failures = new Map<string, number>();
  return (rounds: { site: Site; check: Check }[]) => {
    if (rounds.length > 1 && rounds.every(({ check }) => isDown(check))) return failures.clear();
    for (const { site, check } of rounds) {
      const open = db.select().from(siteAlerts).where(eq(siteAlerts.site, site.url)).get();
      const count = isDown(check) ? (failures.get(site.url) ?? 0) + 1 : 0;
      failures.set(site.url, count);
      const item = { link: '/desk/lavoro?tab=siti' };
      if (count >= 2 && !open) {
        inbox.write({
          ...item,
          title: m.sites_alert_down({ name: site.name }),
          summary: m.sites_alert_down_summary(),
          dedupeKey: `down:${check.at}:${site.url}`,
        });
        db.insert(siteAlerts).values({ site: site.url, since: check.at }).run();
      } else if (!isDown(check) && open) {
        inbox.write({
          ...item,
          title: m.sites_alert_back({ name: site.name }),
          summary: m.sites_alert_back_summary(),
          dedupeKey: `back:${open.since}:${site.url}`,
        });
        db.delete(siteAlerts).where(eq(siteAlerts.site, site.url)).run();
      }
    }
  };
}

export function recordCheck(db: Db, site: string, check: Check) {
  const day = localDay(new Date(check.at));
  const failed = isDown(check);
  db.transaction((tx) => {
    tx.insert(siteChecks)
      .values({ site, ...check })
      .run();
    const previous = tx
      .select()
      .from(siteDays)
      .where(and(eq(siteDays.site, site), eq(siteDays.day, day)))
      .get();
    const failures = (previous?.failed ?? 0) + Number(failed);
    const downMinutes = (previous?.downMinutes ?? 0) + (failed ? interval / 60_000 : 0);
    const worstStatus = downMinutes >= 30 ? 'major' : failures ? 'degraded' : 'operational';
    tx.insert(siteDays)
      .values({ site, day, checks: (previous?.checks ?? 0) + 1, failed: failures, downMinutes, worstStatus })
      .onConflictDoUpdate({
        target: [siteDays.site, siteDays.day],
        set: { checks: (previous?.checks ?? 0) + 1, failed: failures, downMinutes, worstStatus },
      })
      .run();
    tx.delete(siteChecks)
      .where(lt(siteChecks.at, check.at - 24 * 60 * 60_000))
      .run();
    tx.delete(siteDays)
      .where(lt(siteDays.day, daysEnding(check.at)[0] ?? day))
      .run();
  });
}

export function readSites(db: Db, sites: Site[], at = Date.now()) {
  const days = daysEnding(at);
  return sites.map((site) => {
    const latest = db
      .select()
      .from(siteChecks)
      .where(eq(siteChecks.site, site.url))
      .orderBy(desc(siteChecks.at))
      .limit(1)
      .get();
    // The window start is applied in SQL so the read scales with the 90-day retention, not with every row.
    const visible = db
      .select()
      .from(siteDays)
      .where(and(eq(siteDays.site, site.url), gte(siteDays.day, days[0] ?? '')))
      .all();
    const byDay = new Map(visible.map((row) => [row.day, row]));
    const total = visible.reduce((sum, day) => sum + day.checks, 0);
    const failed = visible.reduce((sum, day) => sum + day.failed, 0);
    return {
      ...site,
      latest: latest ?? null,
      uptime: total ? ((total - failed) / total) * 100 : null,
      days: days.map((day) => {
        const row = byDay.get(day);
        const status: 'none' | 'major' | 'degraded' | 'operational' = !row
          ? 'none'
          : row.downMinutes >= 30
            ? 'major'
            : row.failed
              ? 'degraded'
              : 'operational';
        return { date: day, status, minutes: row?.downMinutes ?? 0 };
      }),
    };
  });
}
