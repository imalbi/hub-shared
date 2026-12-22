import { eq } from '../../apps/server/src/core/module-db.ts';
import type { ModuleDeps } from '../../apps/server/src/core/module.ts';
import { FEED_WINDOW, type FetchPage } from './feed.ts';
import { PAGE_SIZE, type MailFailure, type MailMessage } from './himalaya.ts';
import { inboxEnvelopes } from './schema.ts';

export function createEnvelopeCache(db: ModuleDeps['db'], fetchPage: FetchPage) {
  const pending = new Map<string, Promise<void>>();
  const attempted = new Map<string, number>();
  const failures = new Map<string, MailFailure>();
  let closed = false;
  const stored = (account: string) =>
    db.select().from(inboxEnvelopes).where(eq(inboxEnvelopes.account, account)).get()?.envelopes ?? null;

  async function load(account: string) {
    try {
      const rows: MailMessage[] = [];
      for (let page = 1; rows.length < FEED_WINDOW; page++) {
        const result = await fetchPage(account, page);
        if (!result.ok) {
          failures.set(account, result.failure);
          return;
        }
        rows.push(...result.value.slice(0, FEED_WINDOW - rows.length));
        if (result.value.length < PAGE_SIZE) break;
      }
      db.insert(inboxEnvelopes)
        .values({ account, envelopes: rows })
        .onConflictDoUpdate({ target: inboxEnvelopes.account, set: { envelopes: rows } })
        .run();
      failures.delete(account);
    } catch {
      failures.set(account, 'failed');
    }
  }

  function refresh(account: string): Promise<void> {
    const running = pending.get(account);
    if (running) return running;
    if (closed) return Promise.resolve();
    attempted.set(account, Date.now());
    const task = load(account).finally(() => pending.delete(account));
    pending.set(account, task);
    return task;
  }

  return {
    refresh,
    /** After a change: a listing already running may predate it, so it is waited for and read again. */
    async refreshCached(account: string) {
      if (stored(account) === null) return;
      await pending.get(account);
      await refresh(account);
    },
    async read(account: string) {
      const rows = stored(account);
      if (!closed && Date.now() - (attempted.get(account) ?? 0) >= 60_000) {
        const task = refresh(account);
        if (rows === null) await task;
      }
      return {
        rows: rows ?? stored(account),
        refreshing: pending.has(account),
        failure: failures.get(account) ?? null,
      };
    },
    async close() {
      closed = true;
      await Promise.all(pending.values());
    },
  };
}

export type EnvelopeCache = ReturnType<typeof createEnvelopeCache>;
