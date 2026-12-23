import { and, eq, getTableColumns, gt, inArray, isNull, or, sql } from '../../apps/server/src/core/module-db.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { firstMatchingRule, type BlacklistRule } from './blacklist.ts';
import type { Observation } from './diagnostics.ts';
import type { Profile } from './config.ts';
import { agencySites, comparisonCompany, comparisonKey, postingKey } from './key.ts';
import { isNearMiss, nearMissTextLimit, trimNearMisses } from './near-miss.ts';
import { blacklistRules, jobApplied, jobDeleted, jobs, knownUrls, nearMisses, purgedJobs } from './schema.ts';
import type { createScorer } from './score.ts';
import type { Card, Source, SourceContext } from './source.ts';
import { canCompareDescriptions, descriptionSimilarity } from './similarity.ts';
import { contradictsRemote, type WorkMode } from './work-mode.ts';

// What happens to the cards of one finished search, in the order of the reference ("Flusso di una raccolta", step
// 4). Everything that waits (descriptions) happens first; the last part is synchronous, because the driver's
// transactions are, and it re-reads history and rules right before writing, so searches that finish together on
// different sites cannot both save the same posting.

const day = 86_400_000;
/** How long a purged posting also hides new ones with its company and title: agencies reuse both. */
export const purgeBlockDays = 30;

/** What the state shows of a posting a dry run would save, and what the notification lists. */
export type DryRunRow = {
  title: string;
  company: string;
  location: string;
  site: string;
  url: string;
  score: number;
  total: number;
  reasons: string[];
  categories: string[];
  workMode: WorkMode | null;
  postedAt: string | null;
  missing: boolean;
};
export type Selected = DryRunRow & { at: number };

export type Accepted = { row: typeof jobs.$inferSelect; selected: Selected };

export type IngestContext = {
  db: Db;
  scorer: ReturnType<typeof createScorer>;
  profile: Profile;
  source: Source | undefined;
  sourceContext: SourceContext;
  now: () => number;
  signal: AbortSignal;
  /** Optional bounded observation sink; it cannot decide collection outcomes. */
  observe?: (input: Omit<Observation, 'source' | 'phase'>) => void;
  /** A dry run leaves operational state untouched. */
  dryRun: boolean;
  /** Blocked companies in comparison form. */
  blocked: ReadonlySet<string>;
  /** Shared by every search of the collection: URLs met and comparison keys already taken. */
  seen: Set<string>;
  claimed: Set<string>;
  accepted: Map<string, Accepted>;
};

type Item = {
  card: Card;
  key: string;
  cmp: string;
  description: string | undefined;
  descriptionHtml: string | undefined;
  /** The description was asked for and did not come: saved as it is, judged again next time. */
  missing: boolean;
  /** Matched a rule before any description was fetched. */
  early: boolean;
};

/** Best first: by total, then by the date of the posting. */
export const rank = (rows: Selected[]) => rows.toSorted((a, b) => b.total - a.total || b.at - a.at);

/** Numbers about one search, for the log and the calibration of a profile: never a title or a link. */
export type SearchCounts = {
  read: number;
  fresh: number;
  known: number;
  /** Published more than `filter.maxAgeDays` ago. */
  tooOld: number;
  outsideLocation: number;
  lowTitle: number;
  /** Stabile postings dropped for what they require (degree, health qualification, licence, configured phrase). */
  excludedRequirement: number;
};

const nothing = { selected: [] as Selected[], excluded: 0, known: 0, requirements: {} as Record<string, number> };

function readRules(db: Db): BlacklistRule[] {
  return db.select().from(blacklistRules).where(eq(blacklistRules.enabled, true)).all();
}

function readHistory(ctx: IngestContext, items: readonly Item[]) {
  const { db, profile } = ctx;
  const comparisons = new Set(items.map((item) => item.cmp));
  // Old stored comparison keys can predate aliases or title normalization; fetch their text only on a match.
  const exactKeys = db
    .select({ key: jobs.key, company: jobs.company, title: jobs.title, location: jobs.location })
    .from(jobs)
    .all()
    .filter((row) =>
      comparisons.has(comparisonKey(row.company, row.title, row.location, profile.dedupe.companyAliases)),
    )
    .map((row) => row.key);
  const rows = db
    .select({ ...getTableColumns(jobs), applied: jobApplied.key, deleted: jobDeleted.key })
    .from(jobs)
    .leftJoin(jobApplied, eq(jobApplied.key, jobs.key))
    .leftJoin(jobDeleted, eq(jobDeleted.key, jobs.key))
    .where(
      or(
        inArray(
          jobs.url,
          items.map((i) => i.card.url),
        ),
        inArray(
          jobs.key,
          items.map((i) => i.key),
        ),
        inArray(jobs.key, [...exactKeys, ...ctx.accepted.keys()]),
        inArray(
          jobs.comparisonKey,
          items.map((i) => i.cmp),
        ),
        and(
          gt(jobs.firstSeen, new Date(ctx.now() - profile.filter.maxAgeDays * day)),
          isNull(jobs.blacklistRule),
          isNull(jobDeleted.key),
        ),
      ),
    )
    .all();
  const purged = db
    .select({ key: purgedJobs.key, url: purgedJobs.url, purgedAt: purgedJobs.purgedAt })
    .from(purgedJobs)
    .where(
      or(
        inArray(
          purgedJobs.key,
          items.map((i) => i.key),
        ),
        inArray(
          purgedJobs.url,
          items.map((i) => i.card.url),
        ),
      ),
    )
    .all();
  const purgedUrls = new Set(purged.map((row) => row.url));
  const purgedKeys = new Set(
    purged.filter((row) => row.purgedAt.getTime() > ctx.now() - purgeBlockDays * day).map((row) => row.key),
  );
  return {
    byKey: new Map(rows.map((row) => [row.key, row])),
    byUrl: new Map(rows.map((row) => [row.url, row])),
    byComparison: new Map(
      rows.map((row) => [comparisonKey(row.company, row.title, row.location, profile.dedupe.companyAliases), row]),
    ),
    rows,
    isPurged: (item: Item) => purgedUrls.has(item.card.url) || purgedKeys.has(item.key),
  };
}

export function createKnown(
  db: Db,
  knownDays: number,
  now: () => number,
  observe?: (url: string, reason: string) => void,
) {
  /** True for a URL saved in `jobs` or judged within `knownDays`; 0 days switches the cache off. */
  return (url: string) => {
    const saved = db.select({ detailsMissing: jobs.detailsMissing }).from(jobs).where(eq(jobs.url, url)).get();
    if (saved) {
      observe?.(url, saved.detailsMissing ? 'incomplete_retry' : 'saved_complete');
      return !saved.detailsMissing;
    }
    if (knownDays === 0) {
      observe?.(url, 'cache_disabled');
      return false;
    }
    const since = new Date(now() - knownDays * day);
    const known = Boolean(
      db
        .select({ url: knownUrls.url })
        .from(knownUrls)
        .where(and(eq(knownUrls.url, url), gt(knownUrls.seenAt, since)))
        .get(),
    );
    observe?.(url, known ? 'cache' : 'cache_miss');
    return known;
  };
}

export async function ingestSearch(ctx: IngestContext, cards: readonly Card[]) {
  const { db, profile, scorer, signal } = ctx;
  const { filter, search } = profile;
  const counts: SearchCounts = {
    read: cards.length,
    fresh: 0,
    known: 0,
    tooOld: 0,
    outsideLocation: 0,
    lowTitle: 0,
    excludedRequirement: 0,
  };
  const empty = { ...nothing, counts };

  // 1. Urls met in this collection, then urls judged within `knownDays` (0 switches the cache off).
  const since = new Date(ctx.now() - search.knownDays * day);
  const urls = cards.map((card) => card.url);
  const cached =
    search.knownDays > 0 && urls.length
      ? new Set(
          db
            .select({ url: knownUrls.url })
            .from(knownUrls)
            .where(and(inArray(knownUrls.url, urls), gt(knownUrls.seenAt, since)))
            .all()
            .map((row) => row.url),
        )
      : new Set<string>();
  const items: Item[] = [];
  const isKnown = createKnown(db, search.knownDays, ctx.now);
  for (const card of cards) {
    if (ctx.seen.has(card.url)) {
      counts.known++;
      ctx.observe?.({ reason: 'same_run_url', card, evaluated: false });
      continue;
    }
    ctx.seen.add(card.url);
    if (cached.has(card.url) && isKnown(card.url)) {
      ctx.observe?.({ reason: 'cache', card, evaluated: false });
      counts.known++;
      continue;
    }
    items.push({
      card,
      key: postingKey(card.company, card.title),
      cmp: comparisonKey(card.company, card.title, card.location, profile.dedupe.companyAliases),
      description: card.description?.trim() || undefined,
      descriptionHtml: card.descriptionHtml,
      missing: card.detailsMissing === true,
      early: false,
    });
  }
  if (!items.length) return empty;
  counts.fresh = items.length;

  // 2. No-network filters. A posting that only a rule keeps out skips the description fetch but is still saved.
  const rules = readRules(db);
  const history = readHistory(ctx, items);
  const candidates: Item[] = [];
  const early: Item[] = [];
  const dropped: string[] = [];
  for (const item of items) {
    const { card } = item;
    const saved = [history.byUrl.get(card.url), history.byComparison.get(item.cmp)];
    const pending = [...ctx.accepted.values()].find(({ row }) => row.comparisonKey === item.cmp);
    const upgrading = pending && agencySites.has(pending.row.site) && !agencySites.has(card.site);
    const known =
      (!upgrading &&
        saved.some(
          (row) =>
            row && row.blacklistRule === null && (!row.detailsMissing || (!item.description && !ctx.source?.describe)),
        )) ||
      (ctx.claimed.has(item.cmp) && !upgrading) ||
      history.isPurged(item) ||
      ctx.blocked.has(comparisonCompany(card.company));
    if (!known && saved.some((row) => row?.detailsMissing && row.blacklistRule === null)) {
      ctx.observe?.({
        reason: 'incomplete_retry',
        card,
        evaluated: true,
        matched: saved.find((row) => row?.detailsMissing && row.blacklistRule === null),
      });
      candidates.push(item);
      continue;
    }
    const couldBeRemote =
      !item.description &&
      ctx.source?.describe !== undefined &&
      scorer.passesLocation({ ...card, declaredMode: 'remote' });
    const outside = !scorer.passesLocation(card) && !couldBeRemote;
    // Keep inline Stabile text eligible for near misses; fetching cannot repair a missing title weight.
    const lowTitle = !scorer.passesTitle(card) && (!item.description || !scorer.isStable(card));
    const tooOld = card.postedAt !== undefined && card.postedAt.getTime() < ctx.now() - filter.maxAgeDays * day;
    if (known || tooOld || outside || lowTitle) {
      const matched = !upgrading
        ? saved.find(
            (row) =>
              row &&
              row.blacklistRule === null &&
              (!row.detailsMissing || (!item.description && !ctx.source?.describe)),
          )
        : undefined;
      const reason = known
        ? matched
          ? matched.url === card.url
            ? 'duplicate_url'
            : 'duplicate_comparison'
          : ctx.claimed.has(item.cmp) && !upgrading
            ? 'same_run_claim'
            : history.isPurged(item)
              ? 'purged'
              : 'blocked_company'
        : tooOld
          ? 'age'
          : outside
            ? 'location'
            : 'title_score';
      ctx.observe?.({
        reason,
        card,
        evaluated: true,
        matched:
          matched ??
          (reason === 'same_run_claim'
            ? (pending?.row ?? saved.find((row) => row !== undefined))
            : reason === 'purged'
              ? { ...card, key: item.key }
              : undefined),
        state: reason === 'purged' ? 'purged' : undefined,
        method: matched
          ? matched.url === card.url
            ? 'url'
            : 'comparison'
          : reason === 'same_run_claim'
            ? 'claim'
            : reason === 'purged'
              ? 'key'
              : undefined,
      });
      dropped.push(card.url);
      // Counted once, by the first reason that is about the posting itself.
      if (known) counts.known++;
      else counts[tooOld ? 'tooOld' : outside ? 'outsideLocation' : 'lowTitle']++;
      continue;
    }
    const view = { ...card, key: item.key, work_mode: card.declaredMode ?? null, description: item.description };
    // It is saved without its text: marked incomplete when the source could have given it.
    const earlyRule = firstMatchingRule(rules, view);
    if (earlyRule) {
      ctx.observe?.({ reason: 'blacklist_early', card, evaluated: true, ruleId: earlyRule.id });
      early.push({
        ...item,
        early: true,
        missing: item.missing || (!item.description && ctx.source?.describe !== undefined),
      });
    } else candidates.push(item);
  }

  // 3. Missing descriptions, best title first: when a source's budget runs out the best postings already have theirs.
  const describe = ctx.source?.describe;
  if (describe) {
    const wanted = candidates
      .filter((item) => !item.description)
      .toSorted((a, b) => scorer.scoreTitle(b.card.title).score - scorer.scoreTitle(a.card.title).score);
    for (const item of wanted) {
      if (signal.aborted) return empty;
      try {
        const result = await describe(item.card, ctx.sourceContext);
        item.description = (typeof result === 'string' ? result : result.text).trim() || undefined;
        if (typeof result !== 'string') item.descriptionHtml = result.html;
      } catch {
        // The reason stays with the source; the posting only needs to know it is incomplete.
      }
      item.missing = !item.description;
      // LinkedIn's remote filter also returns hybrid jobs in other cities: there the text wins over the label.
      if (
        item.card.site === 'linkedin' &&
        item.card.declaredMode === 'remote' &&
        contradictsRemote(item.card.title, item.description ?? '')
      )
        item.card = { ...item.card, declaredMode: 'hybrid' };
    }
  }
  if (signal.aborted) return empty;

  const eligible: Item[] = [];
  for (const item of [...early, ...candidates]) {
    const recovering =
      history.byUrl.get(item.card.url)?.detailsMissing || history.byComparison.get(item.cmp)?.detailsMissing;
    if (!recovering && !scorer.passesLocation({ ...item.card, description: item.description })) {
      counts.outsideLocation++;
      ctx.observe?.({ reason: 'location_after_description', card: item.card, evaluated: true });
      if (!item.missing) dropped.push(item.card.url);
    } else eligible.push(item);
  }
  const committed = commit(ctx, eligible, dropped);
  counts.known += committed.known;
  counts.excludedRequirement = Object.values(committed.requirements).reduce((sum, n) => sum + n, 0);
  return { ...committed, counts };
}

/** 4 and 5: history and rules read again, everything applied, one synchronous transaction. */
function commit(ctx: IngestContext, items: readonly Item[], dropped: readonly string[]) {
  const { db, profile, scorer } = ctx;
  const nowMs = ctx.now();
  const rules = readRules(db);
  const history = readHistory(ctx, items);
  const selected: Selected[] = [];
  const inserts: Array<typeof jobs.$inferInsert> = [];
  const replaces: Array<{ key: string; row: typeof jobs.$inferInsert }> = [];
  const repairs: Array<{ key: string; row: Partial<typeof jobs.$inferInsert> }> = [];
  const judged = [...dropped];
  const misses: Array<typeof nearMisses.$inferInsert> = [];
  let excluded = 0;
  let known = 0;
  /** Stabile postings dropped for what they require, by reason (`laurea`, `sanitario`, `patente`, `altro`). */
  const requirements: Record<string, number> = {};

  for (const item of items) {
    const { card } = item;
    if (history.isPurged(item) || ctx.blocked.has(comparisonCompany(card.company))) {
      ctx.observe?.({
        reason: history.isPurged(item) ? 'purged_at_commit' : 'blocked_at_commit',
        card,
        evaluated: true,
      });
      continue;
    }
    const sameRun = [...ctx.accepted.values()].filter(({ row }) => {
      const current = history.byKey.get(row.key);
      return current
        ? current.blacklistRule === null && current.deleted === null
        : ctx.dryRun || inserts.some((insert) => insert.key === row.key);
    });
    const similarities = new Map<string, number>();
    const similar = (row: typeof jobs.$inferSelect) => {
      if (
        row.detailsMissing ||
        item.missing ||
        row.description === null ||
        item.description === undefined ||
        !canCompareDescriptions(row, card, profile.dedupe.companyAliases)
      )
        return false;
      const value = descriptionSimilarity(row.description, item.description, profile.dedupe.minDescriptionChars);
      similarities.set(row.key, value);
      return value >= profile.dedupe.descriptionSimilarity;
    };
    const pending = sameRun.find(({ row }) => row.comparisonKey === item.cmp || similar(row));
    const saved = [history.byUrl.get(card.url), history.byComparison.get(item.cmp)].filter((row) => row !== undefined);
    const textMatch = history.rows.find(
      (row) =>
        row.blacklistRule === null &&
        row.deleted === null &&
        row.firstSeen.getTime() > nowMs - profile.filter.maxAgeDays * day &&
        similar(row),
    );
    const existing = saved.find((row) => row.blacklistRule === null) ?? textMatch ?? saved[0];
    const previous = pending?.row ?? existing;
    const upgrading =
      pending !== undefined &&
      agencySites.has(pending.row.site) &&
      !agencySites.has(card.site) &&
      pending.row.blacklistRule === null &&
      !history.rows.some((row) => row.key === pending.row.key && row.applied !== null);
    const result = scorer.score({ ...card, description: item.description });
    if (previous?.blacklistRule === null && !upgrading) {
      const method = pending
        ? pending.row.comparisonKey === item.cmp
          ? 'comparison'
          : 'similarity'
        : saved.includes(existing)
          ? previous.url === card.url
            ? 'url'
            : 'comparison'
          : 'similarity';
      const repairing = previous.detailsMissing && !item.missing && item.description && !pending;
      ctx.observe?.({
        reason: repairing
          ? 'incomplete_repaired'
          : previous.detailsMissing
            ? 'incomplete_unresolved'
            : pending
              ? 'same_run_duplicate'
              : 'duplicate',
        card,
        evaluated: true,
        matched: previous,
        method,
        similarity: method === 'similarity' ? similarities.get(previous.key) : undefined,
        threshold: method === 'similarity' ? profile.dedupe.descriptionSimilarity : undefined,
        incomingText: item.description,
        matchedText: previous.description ?? undefined,
      });
      if (previous.detailsMissing && !item.missing && item.description && !pending) {
        repairs.push({
          key: previous.key,
          row: {
            description: item.description,
            descriptionHtml: item.descriptionHtml ?? null,
            detailsMissing: false,
            score: result.score,
            total: result.total,
            reasons: result.reasons,
            categories: scorer.categories({ ...card, description: item.description }),
            workMode: result.workMode,
            isRemote: result.workMode === 'remote',
          },
        });
        ctx.claimed.add(item.cmp);
        judged.push(card.url);
      } else if (!previous.detailsMissing) judged.push(card.url);
      known++;
      continue;
    }
    if (ctx.claimed.has(item.cmp) && !upgrading) {
      ctx.observe?.({
        reason: 'same_run_claim',
        card,
        evaluated: true,
        method: 'claim',
        matched: inserts.find((row) => row.comparisonKey === item.cmp) ?? history.byComparison.get(item.cmp),
        state: 'same_run',
      });
      known++;
      continue;
    }
    const isSelected = scorer.isSelected(result);
    const rule = firstMatchingRule(rules, {
      ...card,
      key: item.key,
      description: item.description,
      work_mode: result.workMode,
    });
    // A rule excludes what would otherwise be a posting of the list; one that matched before the fetch is kept as is.
    const excludedRow = rule !== undefined && (isSelected || item.early);
    if (!excludedRow && !isSelected) {
      ctx.observe?.({
        reason: result.reasons.some((reason) => reason.startsWith('escluso:')) ? 'requirements' : 'score',
        card,
        evaluated: true,
      });
      for (const reason of result.reasons)
        if (reason.startsWith('escluso:'))
          requirements[reason.slice('escluso:'.length)] = (requirements[reason.slice('escluso:'.length)] ?? 0) + 1;
      // Judged on a title alone, or missing its text: looked at again next time, not remembered.
      if (!item.missing && !item.early) judged.push(card.url);
      // Only a posting the score gates alone refused, with its text: what the owner may want to add (step 77).
      if (!item.missing && !item.early && !existing && rule === undefined && isNearMiss(result, profile.filter))
        misses.push({
          key: item.key,
          url: card.url,
          title: card.title,
          company: card.company,
          location: card.location,
          site: card.site,
          score: result.score,
          titleScore: result.titleScore,
          total: result.total,
          reasons: result.reasons,
          minScore: profile.filter.minScore,
          minTitleScore: profile.filter.minTitleScore,
          description: item.description?.slice(0, nearMissTextLimit) ?? null,
          firstSeen: new Date(nowMs),
          lastSeen: new Date(nowMs),
        });
      continue;
    }
    ctx.observe?.({
      reason: excludedRow
        ? 'blacklist'
        : upgrading
          ? 'agency_upgrade'
          : item.missing
            ? 'selected_incomplete'
            : 'selected',
      card,
      evaluated: true,
      ruleId: excludedRow ? rule?.id : undefined,
      matched: previous,
    });
    ctx.claimed.add(item.cmp);
    if (excludedRow && previous) continue; // an excluded row already saved stays exactly as it is
    if (!excludedRow && !item.missing) judged.push(card.url);
    const row: typeof jobs.$inferSelect = {
      // The key of a row that is replaced never changes.
      key: previous?.key ?? item.key,
      comparisonKey: item.cmp,
      title: card.title,
      company: card.company,
      location: card.location,
      site: card.site,
      url: card.url,
      applyUrl: card.applyUrl ?? null,
      score: result.score,
      total: result.total,
      reasons: result.reasons,
      categories: scorer.categories({ ...card, description: item.description }),
      description: item.description ?? null,
      descriptionHtml: item.description ? (item.descriptionHtml ?? null) : null,
      workMode: result.workMode,
      isRemote: result.workMode === 'remote',
      detailsMissing: item.missing,
      postedAt: card.postedAt ?? null,
      firstSeen: previous?.firstSeen ?? new Date(nowMs),
      importedAt: null,
      blacklistRule: excludedRow ? rule.id : null,
    };
    const pendingInsert = inserts.findIndex((insert) => insert.key === row.key);
    if (pendingInsert !== -1) inserts[pendingInsert] = row;
    else if (previous) replaces.push({ key: previous.key, row });
    else inserts.push(row);
    if (excludedRow) {
      excluded++;
      continue;
    }
    const choice: Selected = {
      title: card.title,
      company: card.company,
      location: card.location,
      site: card.site,
      url: card.url,
      score: result.score,
      total: result.total,
      reasons: result.reasons,
      categories: row.categories,
      workMode: result.workMode,
      postedAt: card.postedAt ? card.postedAt.toISOString() : null,
      missing: item.missing,
      at: card.postedAt?.getTime() ?? nowMs,
    };
    if (pending) {
      // Collection notifications and dry-run results already hold this reference.
      known++;
      Object.assign(pending.selected, choice);
      pending.row = row;
    } else {
      selected.push(choice);
      ctx.accepted.set(row.key, { row, selected: choice });
    }
  }

  if (!ctx.dryRun) {
    // shortcut: one statement per search is fine up to the variable limit of SQLite (tens of thousands of urls).
    const cache = profile.search.knownDays > 0 ? judged.map((url) => ({ url, seenAt: new Date(nowMs) })) : [];
    db.transaction((tx) => {
      // Updated in place: a delete would cascade to the saved Parere and bando text.
      for (const { key, row } of repairs) tx.update(jobs).set(row).where(eq(jobs.key, key)).run();
      for (const { key, row } of replaces) tx.update(jobs).set(row).where(eq(jobs.key, key)).run();
      for (const row of inserts) tx.insert(jobs).values(row).run();
      // A posting that entered the list is no near miss any more.
      const entered = [...inserts, ...replaces.map((r) => r.row)].map((row) => row.key);
      if (entered.length) tx.delete(nearMisses).where(inArray(nearMisses.key, entered)).run();
      for (const miss of misses) {
        const { firstSeen: _kept, ...refreshed } = miss;
        tx.insert(nearMisses).values(miss).onConflictDoUpdate({ target: nearMisses.key, set: refreshed }).run();
      }
      trimNearMisses(tx, nowMs);
      if (cache.length)
        tx.insert(knownUrls)
          .values(cache)
          .onConflictDoUpdate({ target: knownUrls.url, set: { seenAt: sql`excluded.seen_at` } })
          .run();
    });
  }
  return { selected, excluded, requirements, known };
}
