import { createHash, randomUUID } from 'node:crypto';
import { and, eq, gt, lte, sql } from '../../apps/server/src/core/module-db.ts';
import { TRPCError, z } from '../../apps/server/src/core/module.ts';
import { loopbackProcedure, router } from '../../apps/server/src/core/trpc.ts';
import type { Db } from '../../apps/server/src/db/index.ts';
import { postingKey } from './key.ts';
import { isPublicHostname } from './public-host.ts';
import { collectionDiagnostics, jobs, jobApplied, jobDeleted, jobArchive } from './schema.ts';
import type { Card } from './source.ts';

const ttl = 14 * 86_400_000;
const maxRows = 10_000;
const pruneEvery = 3_600_000;
const batch = 250;
const clip = (value: string, limit = 256) =>
  Array.from(value.replace(/<[^>]*>/gu, '').replace(/[\p{Cc}\p{Cf}]/gu, ' '))
    .slice(0, limit)
    .join('');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Only posting identifiers belong in an exported URL; tracking and arbitrary credential parameters do not. */
export function diagnosticUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || !isPublicHostname(url.hostname) || value.length > 2048)
      return null;
    if (
      /(?:token|secret|password|credential|auth|session|signature)(?:[=/]|%2f)/iu.test(
        decodeURIComponent(url.pathname),
      ) ||
      url.pathname.split('/').some((part) => part.length > 128)
    )
      return null;
    url.username = '';
    url.password = '';
    url.hash = '';
    for (const key of Array.from(url.searchParams.keys())) {
      if (
        !/^(?:id|jk|vjk|gh_jid|jid|(?:job|posting|vacancy|position|requisition|req)[_-]?(?:id|key|code)?)$/iu.test(key)
      )
        url.searchParams.delete(key);
    }
    return url.href.length <= 2048 ? url.href : null;
  } catch {
    return null;
  }
}

type Identity = { key: string | null; title: string; company: string; location: string; url: string | null };
export type DiagnosticEvidence = {
  evaluated: boolean;
  incoming?: Identity;
  matched?: Identity & { state: string };
  method?: 'url' | 'comparison' | 'similarity' | 'claim' | 'key';
  similarity?: number;
  threshold?: number;
  incomingExcerpt?: string;
  matchedExcerpt?: string;
  ruleId?: number;
  originalOutcome?: string;
  evaluation?: { reason: string; at: number };
};
export type Observation = {
  source: string;
  phase: 'source' | 'ingest' | 'run';
  reason: string;
  card?: Pick<Card, 'url' | 'title' | 'company' | 'location'>;
  evaluated: boolean;
  matched?: Pick<typeof jobs.$inferSelect, 'key' | 'title' | 'company' | 'location' | 'url'>;
  state?: string;
  method?: DiagnosticEvidence['method'];
  similarity?: number;
  threshold?: number;
  incomingText?: string;
  matchedText?: string;
  ruleId?: number;
};

function identity(card: NonNullable<Observation['card']>, key = postingKey(card.company, card.title)): Identity {
  return {
    key: key && card.title && card.company ? clip(key, 128) : null,
    title: clip(card.title),
    company: clip(card.company),
    location: clip(card.location),
    url: diagnosticUrl(card.url),
  };
}

/** A read of user state is diagnostic only: it never decides whether a posting is kept. */
function matchedState(db: Db, key: string) {
  if (db.select().from(jobDeleted).where(eq(jobDeleted.key, key)).get()) return 'deleted';
  if (db.select().from(jobApplied).where(eq(jobApplied.key, key)).get()) return 'applied';
  if (db.select().from(jobArchive).where(eq(jobArchive.key, key)).get()) return 'archived';
  return 'active';
}

/** Deletes expired and surplus rows; returns how many remain. */
function prune(db: Db, now: number) {
  // Each deletion transaction is bounded even after a long idle period.
  let removed: number;
  do {
    const ids = db
      .select({ id: collectionDiagnostics.id })
      .from(collectionDiagnostics)
      .where(lte(collectionDiagnostics.lastHit, now - ttl))
      .orderBy(collectionDiagnostics.lastHit, collectionDiagnostics.id)
      .limit(batch)
      .all();
    removed = ids.length;
    if (removed)
      db.transaction((tx) => {
        for (const { id } of ids) tx.delete(collectionDiagnostics).where(eq(collectionDiagnostics.id, id)).run();
      });
  } while (removed === batch);
  const count =
    db
      .select({ n: sql<number>`count(*)` })
      .from(collectionDiagnostics)
      .get()?.n ?? 0;
  let excess = count - maxRows;
  while (excess > 0) {
    const ids = db
      .select({ id: collectionDiagnostics.id })
      .from(collectionDiagnostics)
      .orderBy(collectionDiagnostics.lastHit, collectionDiagnostics.id)
      .limit(Math.min(batch, excess))
      .all();
    db.transaction((tx) => {
      for (const { id } of ids) tx.delete(collectionDiagnostics).where(eq(collectionDiagnostics.id, id)).run();
    });
    excess -= ids.length;
  }
  return Math.min(count, maxRows);
}

export function createDiagnostics(db: Db, kind: 'prova' | 'raccolta', now: () => number, onFailure: () => void) {
  const runId = randomUUID();
  let complete = true;
  // Pruning costs a select and a count(*), so it runs on the first write, hourly, and when the cap is crossed.
  let rowCount = 0;
  let prunedAt = -Infinity;
  function observe(input: Observation) {
    try {
      const at = now();
      const incoming = input.card ? identity(input.card) : undefined;
      const identityHash = hash(incoming?.url ?? JSON.stringify(incoming ?? input.reason));
      const fingerprint = hash(JSON.stringify([runId, input.source, input.phase, input.reason, identityHash]));
      let matched = input.matched;
      if (!matched && input.card && ['cache', 'saved_complete'].includes(input.reason))
        matched = db.select().from(jobs).where(eq(jobs.url, input.card.url)).get();
      const previous = db
        .select()
        .from(collectionDiagnostics)
        .where(eq(collectionDiagnostics.fingerprint, fingerprint))
        .get();
      const evaluation = input.evaluated ? { reason: clip(input.reason, 64), at } : previous?.evidence.evaluation;
      const evidence: DiagnosticEvidence = { evaluated: input.evaluated, incoming, evaluation };
      if (matched)
        evidence.matched = { ...identity(matched, matched.key), state: input.state ?? matchedState(db, matched.key) };
      if (input.method) evidence.method = input.method;
      if (input.ruleId !== undefined) evidence.ruleId = input.ruleId;
      if (input.method === 'similarity' && input.similarity !== undefined && input.threshold !== undefined) {
        evidence.similarity = input.similarity;
        evidence.threshold = input.threshold;
        evidence.incomingExcerpt = clip(input.incomingText ?? '', 512);
        evidence.matchedExcerpt = clip(input.matchedText ?? '', 512);
      }
      if (!input.evaluated && incoming) {
        const original = db
          .select({ reason: collectionDiagnostics.reason })
          .from(collectionDiagnostics)
          .where(
            and(
              eq(collectionDiagnostics.identityHash, identityHash),
              eq(collectionDiagnostics.kind, 'raccolta'),
              gt(collectionDiagnostics.lastEvaluation, at - ttl),
              sql`${collectionDiagnostics.lastEvaluation} IS NOT NULL`,
            ),
          )
          .orderBy(sql`${collectionDiagnostics.lastEvaluation} DESC`, sql`${collectionDiagnostics.id} DESC`)
          .limit(1)
          .get();
        evidence.originalOutcome = original?.reason ?? 'unknown_or_evicted';
      }
      db.insert(collectionDiagnostics)
        .values({
          runId,
          kind,
          source: clip(input.source, 80),
          phase: input.phase,
          reason: clip(input.reason, 64),
          identityHash,
          fingerprint,
          firstHit: at,
          lastHit: at,
          lastEvaluation: input.evaluated ? at : null,
          hits: 1,
          evidence,
        })
        .onConflictDoUpdate({
          target: collectionDiagnostics.fingerprint,
          set: {
            lastHit: at,
            hits: sql`${collectionDiagnostics.hits} + 1`,
            lastEvaluation: input.evaluated ? at : (previous?.lastEvaluation ?? null),
            evidence,
          },
        })
        .run();
      if (!previous) rowCount++;
      if (rowCount > maxRows || at - prunedAt >= pruneEvery) {
        rowCount = prune(db, at);
        prunedAt = at;
      }
    } catch {
      if (complete) {
        complete = false;
        onFailure();
      }
    }
  }
  return {
    runId,
    observe,
    get complete() {
      return complete;
    },
  };
}

const pageInput = z.object({
  runId: z.string().uuid().optional(),
  reason: z.string().min(1).max(64).optional(),
  limit: z.number().int().min(1).max(100).default(100),
  cursor: z.object({ after: z.number().int().nonnegative(), through: z.number().int().nonnegative() }).optional(),
});
type PageInput = z.input<typeof pageInput>;

/** Stable id keyset with a high-water mark; reads filter TTL without mutating retention or operational tables. */
export function readDiagnostics(db: Db, input: PageInput, now: number) {
  const query = pageInput.parse(input);
  const through =
    query.cursor?.through ??
    db
      .select({ id: collectionDiagnostics.id })
      .from(collectionDiagnostics)
      .orderBy(sql`${collectionDiagnostics.id} DESC`)
      .limit(1)
      .get()?.id ??
    0;
  const rows = db
    .select()
    .from(collectionDiagnostics)
    .where(
      and(
        gt(collectionDiagnostics.lastHit, now - ttl),
        gt(collectionDiagnostics.id, query.cursor?.after ?? 0),
        lte(collectionDiagnostics.id, through),
        query.runId ? eq(collectionDiagnostics.runId, query.runId) : undefined,
        query.reason ? eq(collectionDiagnostics.reason, query.reason) : undefined,
      ),
    )
    .orderBy(collectionDiagnostics.id)
    .limit(query.limit + 1)
    .all();
  const more = rows.length > query.limit;
  const page = rows.slice(0, query.limit).map(({ fingerprint: _f, identityHash: _i, ...row }) => row);
  return {
    rows: page,
    nextCursor: more ? { after: page.at(-1)!.id, through } : null,
    retention: { days: 14, maxRows, excerptCharacters: 512 },
    coverage:
      'Observed branches only. Missing historical evidence is unknown or evicted. Unvisited results were not evaluated.',
  };
}

export function createDiagnosticsRouter(db: Db, now: () => number) {
  const ownerProcedure = loopbackProcedure.meta({ pageOnly: true }).use(({ ctx, next }) => {
    if (ctx.agentRequest) throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the owner can inspect evidence' });
    return next();
  });
  return router({
    list: ownerProcedure.input(pageInput).query(({ input }) => readDiagnostics(db, input, now())),
    export: ownerProcedure.input(pageInput).mutation(({ input }) => ({
      format: 'lavoro-diagnostics-v1',
      reasons:
        'source: cache/cache_miss/cache_disabled/saved_complete/incomplete_retry are URL checks, page_stop_* records only the visited boundary, search_* describes completion. ingest: duplicate_url/duplicate_comparison/duplicate/same_run_duplicate/same_run_claim/same_run_url identify reuse; purged/blocked_company/blacklist identify exclusions; age/location/location_after_description/title_score/score/requirements identify filters; incomplete_retry/incomplete_repaired/incomplete_unresolved/selected_incomplete identify missing detail; selected/agency_upgrade identify accepted rows. run_* marks the observed run boundary; run_incomplete means some evidence writes failed.',
      inspection:
        'Filter runId/reason, follow nextCursor until null. Compare incoming and matched identities/state, method and only the recorded similarity/excerpts. A cache hit is not a new evaluation. Review the live posting manually; this export neither re-evaluates nor recovers postings and cannot prove that no valid posting was skipped.',
      ...readDiagnostics(db, input, now()),
    })),
  });
}
