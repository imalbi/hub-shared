import type { MailMessage, MailResult } from './himalaya.ts';

export type FeedRow = MailMessage & { account: string; recordId?: string; mailbox?: string };
export type FeedCursor = Record<string, number>;
export type FetchPage = (account: string, page: number) => Promise<MailResult<MailMessage[]>>;
export const FEED_WINDOW = 200;
const timeOf = (row: MailMessage) => Date.parse(row.date ?? '') || 0;

/** Sort the complete bounded prefix: envelope listing order need not follow sender dates. */
export async function nextFeed(
  accounts: readonly string[],
  cursor: FeedCursor,
  size: number,
  fetchPage: FetchPage,
): Promise<MailResult<{ rows: FeedRow[]; cursor: FeedCursor | null }>> {
  const remaining: FeedRow[] = [];
  for (const account of accounts) {
    const loaded: MailMessage[] = [];
    for (let page = 1; loaded.length < FEED_WINDOW; page++) {
      const result = await fetchPage(account, page);
      if (!result.ok) return result;
      loaded.push(...result.value.slice(0, FEED_WINDOW - loaded.length));
      if (result.value.length < size) break;
    }
    const sorted = loaded.toSorted((a, b) => timeOf(b) - timeOf(a) || a.id.localeCompare(b.id));
    remaining.push(...sorted.slice(cursor[account] ?? 0).map((row) => ({ ...row, account })));
  }
  remaining.sort((a, b) => timeOf(b) - timeOf(a) || a.account.localeCompare(b.account) || a.id.localeCompare(b.id));
  const rows = remaining.slice(0, size);
  const delivered: FeedCursor = {};
  for (const account of accounts)
    delivered[account] = (cursor[account] ?? 0) + rows.filter((row) => row.account === account).length;
  // shortcut: cursors describe a bounded snapshot; refresh after mailbox changes rather than promising a durable server cursor.
  return { ok: true, value: { rows, cursor: remaining.length > rows.length ? delivered : null } };
}
