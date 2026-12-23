import type { DiscoveredDeps } from '../../apps/server/src/core/module.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { createDiagnostics } from './diagnostics.ts';
import { archiveGone } from './gone.ts';
import { site, siteLabel, type Profile } from './config.ts';
import { notification } from './copy.ts';
import { expandSearches, searchKey } from './expand.ts';
import { type Accepted, createKnown, ingestSearch, rank, type DryRunRow } from './ingest.ts';
import { comparisonCompany } from './key.ts';
import { linkedinHours } from './linkedin-window.ts';
import { runPools } from './pool.ts';
import { and, desc, eq, isNull, lte, ne, sql } from '../../apps/server/src/core/module-db.ts';
import {
  collections,
  jobApplied,
  jobArchive,
  jobDeleted,
  jobInterview,
  jobs,
  knownUrls,
  opinions,
  purgedJobs,
} from './schema.ts';
import { createScorer } from './score.ts';
import type { Clock, SearchResult, Source, SourceContext } from './source.ts';
import type { WorkMode } from './work-mode.ts';

export type CollectionKind = 'prova' | 'raccolta';
export type CollectionStatus = 'done' | 'cancelled' | 'failed' | 'partial';
export type CollectionOptions = { onlyKeys?: ReadonlySet<string> };

/** What the state shows while a collection runs. */
export type Progress = {
  kind: CollectionKind;
  startedAt: number;
  /** The site of the search that started last. */
  site: string | null;
  searchesDone: number;
  searchesTotal: number;
  activeSearches: number;
  /** Includes searches reserved by workers waiting for their site pause. */
  queuedSearches: number;
  waitingSites: number;
  newCount: number;
  excludedCount: number;
  failedSearches: number;
  waitingSeconds?: number;
  failures?: string[];
  /** One aggregate line per finished search that reported stats, safe for the device-readable Job output. */
  notes?: string[];
};

export type CollectionDeps = {
  db: Db;
  profile: Profile;
  sources: ReadonlyMap<string, Source>;
  clock: Clock;
  fetch: typeof fetch;
  log: DiscoveredDeps['log'];
  /** False when no PC is there to show it. */
  desktopNotify: DiscoveredDeps['desktopNotify'];
};

export function collectionFailure(name: string, error?: Error): string {
  const source = site.safeParse(name);
  const message = error?.message ?? '';
  const code = /HTTP 429|rate.limit/i.test(message)
    ? 'rate-limit'
    : /HTTP 404/i.test(message)
      ? '404'
      : /invalid|layout changed/i.test(message)
        ? 'invalid listing'
        : 'request failed';
  return `${source.success ? source.data : 'source'}: ${code}`;
}

const dryRunLimit = 100;

export function applyDescriptionUpdate(
  db: Db,
  scorer: ReturnType<typeof createScorer>,
  row: {
    key: string;
    title: string;
    company: string;
    location: string;
    site: string;
    workMode: WorkMode | null;
  },
  description: string,
  descriptionHtml: string | null,
) {
  const scored = scorer.score({
    title: row.title,
    company: row.company,
    location: row.location,
    site: row.site,
    description,
    declaredMode: row.workMode ?? undefined,
  });
  const categories = scorer.categories({
    title: row.title,
    company: row.company,
    site: row.site,
    description,
  });
  db.update(jobs)
    .set({
      description,
      descriptionHtml,
      detailsMissing: false,
      score: scored.score,
      total: scored.total,
      reasons: scored.reasons,
      categories,
      workMode: scored.workMode,
      isRemote: scored.workMode === 'remote',
    })
    .where(eq(jobs.key, row.key))
    .run();
}

function purgeRemovedPosting(db: Db, { key, url }: { key: string; url: string }, now: number): boolean {
  const protectedRow =
    Boolean(db.select({ key: jobApplied.key }).from(jobApplied).where(eq(jobApplied.key, key)).get()) ||
    Boolean(
      db
        .select({ id: jobInterview.id })
        .from(jobInterview)
        .where(and(eq(jobInterview.key, key), isNull(jobInterview.removedAt)))
        .get(),
    ) ||
    Boolean(db.select({ key: opinions.key }).from(opinions).where(eq(opinions.key, key)).get());
  if (protectedRow) return false;
  db.transaction(() => {
    db.delete(jobDeleted).where(eq(jobDeleted.key, key)).run();
    db.delete(jobArchive).where(eq(jobArchive.key, key)).run();
    db.delete(jobs).where(eq(jobs.key, key)).run();
    db.insert(purgedJobs)
      .values({ key, url, purgedAt: new Date(now), codes: null })
      .onConflictDoUpdate({
        target: purgedJobs.key,
        set: { url: sql`excluded.url`, purgedAt: sql`excluded.purged_at`, codes: sql`excluded.codes` },
      })
      .run();
  });
  return true;
}

/**
 * One collection from start to finish: expand, run each site's pool, ingest every finished search at once, record
 * the run, then (a real collection only) send the one summary. Never throws for a failing search or source.
 */
export async function runCollection(
  deps: CollectionDeps,
  kind: CollectionKind,
  signal: AbortSignal,
  onProgress: (progress: Progress) => void,
  options?: CollectionOptions,
) {
  const { db, profile, clock, log } = deps;
  const startedAt = clock.now();
  const diagnostics = createDiagnostics(db, kind, clock.now, () => log.warn('Lavoro diagnostic evidence incomplete'));
  diagnostics.observe({ source: '', phase: 'run', reason: 'run_started', evaluated: false });
  // The seen cache only grows otherwise; 0 days switches it off, so nothing is worth keeping.
  if (kind === 'raccolta')
    db.delete(knownUrls)
      .where(lte(knownUrls.seenAt, new Date(startedAt - profile.search.knownDays * 86_400_000)))
      .run();
  const scorer = createScorer(profile);
  const previousFailed =
    db
      .select({ failedKeys: collections.failedKeys })
      .from(collections)
      .where(eq(collections.kind, 'raccolta'))
      .orderBy(desc(collections.id))
      .limit(1)
      .get()?.failedKeys ?? [];
  const onlyKeys = options?.onlyKeys;
  const searches = expandSearches(profile, deps.sources, onlyKeys ? undefined : new Set(previousFailed)).filter(
    (search) => !onlyKeys || onlyKeys.has(searchKey(search)),
  );
  const pastRuns = db
    .select({ startedAt: collections.startedAt, searches: collections.searches, failedKeys: collections.failedKeys })
    .from(collections)
    .where(and(eq(collections.kind, 'raccolta'), ne(collections.status, 'cancelled')))
    .orderBy(desc(collections.id))
    .all();
  for (const search of searches)
    if (search.site === 'linkedin')
      search.input.hoursOld = linkedinHours(searchKey(search), pastRuns, startedAt, profile.search.hoursOld);
  // Profile position, not run order: a retry run moves failed searches to the front.
  const profilePositions = new Map(
    expandSearches(profile, deps.sources).map((search, index) => [searchKey(search), index + 1]),
  );
  const finishedWell = new Set<string>();
  const blockedSites = new Set<string>();
  const progress: Progress = {
    kind,
    startedAt,
    site: null,
    searchesDone: 0,
    searchesTotal: searches.length,
    activeSearches: 0,
    queuedSearches: searches.length,
    waitingSites: 0,
    newCount: 0,
    excludedCount: 0,
    failedSearches: 0,
  };
  const failures = new Set<string>();
  const failedSites = new Set<string>();
  const notes: string[] = [];
  const emit = () => onProgress({ ...progress, failures: [...failures], notes: [...notes] });
  const waits = new Map<string, number>();
  const reportWait = (key: string, seconds: number | null) => {
    if (seconds === null) waits.delete(key);
    else waits.set(key, seconds);
    progress.waitingSites = new Set([...waits.keys()].map((key) => key.slice(key.indexOf(':') + 1))).size;
    progress.waitingSeconds = waits.size ? Math.max(...waits.values()) : undefined;
    emit();
  };
  const sourceContext: SourceContext = {
    signal,
    fetch: deps.fetch,
    now: clock.now,
    sleep: (ms) => clock.sleep(ms, signal),
    log,
    isKnown: createKnown(db, profile.search.knownDays, clock.now),
    limits: profile.search,
    sources: profile.sources,
    stable: profile.stable,
    reportWait: (site, seconds) => reportWait(`source:${site}`, seconds),
  };
  const shared = {
    db,
    scorer,
    profile,
    sourceContext,
    now: clock.now,
    signal,
    dryRun: kind === 'prova',
    blocked: new Set(profile.filter.blockedCompanies.map(comparisonCompany)),
    seen: new Set<string>(),
    claimed: new Set<string>(),
    accepted: new Map<string, Accepted>(),
  };
  const selected: Awaited<ReturnType<typeof ingestSearch>>['selected'] = [];
  const requirements: Record<string, number> = {};
  emit();

  const skipped = await runPools(
    searches,
    profile.search,
    clock,
    signal,
    async (search) => {
      progress.site = search.site;
      progress.activeSearches++;
      progress.queuedSearches--;
      emit();
      try {
        const sourceId = `${searches.indexOf(search)}:${search.site}`;
        const context: SourceContext = {
          ...sourceContext,
          isKnown: createKnown(db, profile.search.knownDays, clock.now, (url, reason) =>
            diagnostics.observe({
              source: sourceId,
              phase: 'source',
              reason,
              card: { url, title: '', company: '', location: '' },
              evaluated: false,
            }),
          ),
          diagnosticStop: (reason) =>
            diagnostics.observe({ source: sourceId, phase: 'source', reason: `page_stop_${reason}`, evaluated: false }),
        };
        let result: SearchResult;
        try {
          result = search.source
            ? await search.source.search(search.input, context)
            : { cards: [], error: new Error('No source for this site') };
        } catch (error) {
          result = { cards: [], error: error instanceof Error ? error : new Error('Search failed') };
        }
        // A cancelled search is dropped, not half-saved: what earlier searches saved stays.
        if (signal.aborted) {
          diagnostics.observe({ source: sourceId, phase: 'source', reason: 'search_cancelled', evaluated: false });
          return undefined;
        }
        let failed = result.error !== undefined;
        let ingestionNote: string | undefined;
        try {
          const saved = await ingestSearch(
            {
              ...shared,
              source: search.source,
              sourceContext: context,
              observe: (input) => diagnostics.observe({ ...input, source: sourceId, phase: 'ingest' }),
            },
            result.cards,
          );
          log.info(
            { site: search.site, ...saved.counts, listed: saved.selected.length, excluded: saved.excluded },
            'Lavoro search ingested',
          );
          selected.push(...saved.selected);
          // Only a real collection, a whole listing and a non-empty one: a site answering with nothing is a glitch.
          if (kind === 'raccolta' && result.complete && !result.error && result.cards.length > 0) {
            const { archived, restored } = archiveGone(
              db,
              search.site,
              result.cards,
              new Date(clock.now()),
              profile.dedupe.companyAliases,
            );
            if (archived) log.info({ site: search.site, archived }, 'Lavoro postings no longer listed, archived');
            if (restored) log.info({ site: search.site, restored }, 'Lavoro postings listed again, restored');
          }
          progress.newCount += saved.selected.length;
          progress.excludedCount += saved.excluded;
          for (const [reason, n] of Object.entries(saved.requirements))
            requirements[reason] = (requirements[reason] ?? 0) + n;
          const position = profilePositions.get(searchKey(search));
          if (position)
            ingestionNote = `${search.site}: profilo ${position}: ${saved.counts.read} lette, ${saved.counts.known} note, ${saved.counts.fresh} nuove, ${saved.counts.outsideLocation} fuori zona, ${saved.counts.lowTitle} per titolo, ${saved.counts.tooOld} per età, ${saved.counts.excludedRequirement} per requisiti, ${saved.selected.length} salvate`;
        } catch {
          failed = true;
        }
        diagnostics.observe({
          source: sourceId,
          phase: 'source',
          reason: failed ? 'search_failed' : 'search_finished',
          evaluated: false,
        });
        // Names the site only: an error from a source can carry a URL or a response, which stay out of the log.
        if (failed) {
          const failure = collectionFailure(search.site, result.error);
          if (!failures.has(failure)) log.warn(failure);
          failures.add(failure);
          failedSites.add(siteLabel(search.site));
        }
        if (failed) progress.failedSearches++;
        else finishedWell.add(searchKey(search));
        progress.searchesDone++;
        // Counts only, never queries or card data: Job output is readable by paired devices.
        if (result.stats) {
          notes.push(
            `${search.site}: ricerca ${progress.searchesDone} di ${progress.searchesTotal}: ${result.stats.pages} pagine, ${result.stats.cards} annunci letti, ${result.stats.requests} richieste, ${result.stats.limited} rifiuti 429, stop ${result.stats.stop}${search.site === 'linkedin' ? `, ultime ${search.input.hoursOld} ore` : ''}`,
          );
        }
        if (!failed && ingestionNote) notes.push(ingestionNote);
        if (result.blocked) {
          blockedSites.add(search.site);
          return 'stop';
        }
      } finally {
        progress.activeSearches--;
        // Cancelled searches remain unfinished, but no longer occupy workers.
        progress.queuedSearches = progress.searchesTotal - progress.searchesDone - progress.activeSearches;
        emit();
      }
      return undefined;
    },
    (site, seconds) => reportWait(`pool:${site}`, seconds),
  );

  if (skipped) {
    progress.searchesDone += skipped;
    progress.failedSearches += skipped;
    progress.queuedSearches = 0;
    emit();
  }
  const sitesUsed = new Set(searches.map((search) => search.site));
  if (kind === 'raccolta' && !signal.aborted && profile.search.linkedin.repairPerRun > 0) {
    for (const siteName of sitesUsed) {
      if (signal.aborted || blockedSites.has(siteName)) continue;
      const describe = deps.sources.get(siteName)?.describe;
      if (!describe) continue;
      // Skip rows already tried in this run's search ingestion so repair budgets go to older gaps.
      const candidates = db
        .select()
        .from(jobs)
        .where(and(eq(jobs.site, siteName), eq(jobs.detailsMissing, true), isNull(jobs.blacklistRule)))
        .orderBy(desc(jobs.firstSeen))
        .all()
        .filter((row) => !shared.seen.has(row.url))
        .slice(0, profile.search.linkedin.repairPerRun);
      let tried = 0;
      let repaired = 0;
      let removed = 0;
      let failed = 0;
      for (const row of candidates) {
        if (signal.aborted) break;
        tried++;
        try {
          const result = await describe(
            { url: row.url, title: row.title, company: row.company, location: row.location, site: row.site },
            sourceContext,
          );
          const description = (typeof result === 'string' ? result : result.text).trim();
          const descriptionHtml = typeof result === 'string' ? null : result.html.trim() || null;
          if (!description) {
            failed++;
            continue;
          }
          applyDescriptionUpdate(db, scorer, row, description, descriptionHtml);
          repaired++;
        } catch (error) {
          if (signal.aborted) break;
          if (error instanceof Error && error.message === 'linkedin: HTTP 404') {
            if (purgeRemovedPosting(db, row, clock.now())) removed++;
            else failed++;
          } else {
            failed++;
          }
        }
      }
      log.info({ site: siteName, tried, repaired, removed, failed }, 'Lavoro description repair done');
    }
  }
  for (const site of sitesUsed) {
    const note = deps.sources.get(site)?.finish?.(sourceContext);
    if (note) notes.push(note);
  }
  if (notes.length) emit();

  let status: CollectionStatus = 'done';
  if (signal.aborted) status = 'cancelled';
  else if (progress.failedSearches > 0)
    status = progress.failedSearches === progress.searchesTotal ? 'failed' : 'partial';
  // A cancelled run says nothing about the searches it never finished: the last real run's list stays.
  const failedKeys = signal.aborted ? previousFailed : searches.map(searchKey).filter((key) => !finishedWell.has(key));
  db.insert(collections)
    .values({
      kind,
      startedAt: new Date(startedAt),
      finishedAt: new Date(clock.now()),
      status,
      newCount: progress.newCount,
      excludedCount: progress.excludedCount,
      searches: progress.searchesTotal,
      failedSearches: progress.failedSearches,
      failedKeys,
    })
    .run();

  const ranked = rank(selected);
  // After the last save, also when cancelled or partial; a dry run and a run with nothing new stay quiet.
  if (kind === 'raccolta' && ranked.length) {
    const { title, body } = notification(ranked, [...failedSites]);
    if (!deps.desktopNotify({ title, body, sound: false })) log.warn('Lavoro notification not delivered');
  }
  const dryRun: DryRunRow[] = ranked.slice(0, dryRunLimit).map(({ at: _at, ...row }) => row);
  diagnostics.observe({
    source: '',
    phase: 'run',
    reason: diagnostics.complete ? `run_${status}` : 'run_incomplete',
    evaluated: false,
  });
  return {
    status,
    failedKeys,
    dryRun,
    requirements,
    diagnosticRunId: diagnostics.runId,
    diagnosticsComplete: diagnostics.complete,
  };
}
