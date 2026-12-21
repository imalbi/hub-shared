import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { readSites, recordCheck } from './sites.ts';

void test('readSites queries only the latest check with ORDER BY at DESC LIMIT 1', (t) => {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  t.after(() => db.$client.close());
  const queries: string[] = [];
  const original = db.$client.prepare.bind(db.$client);
  Object.defineProperty(db.$client, 'prepare', {
    configurable: true,
    value: (sql: string) => {
      queries.push(sql);
      return original(sql);
    },
  });
  const now = new Date(2026, 10, 1, 12).getTime();
  recordCheck(db, 'https://example.com', { at: now - 60_000, status: 200, latency: 10, error: null });
  recordCheck(db, 'https://example.com', { at: now, status: 503, latency: 20, error: null });
  queries.length = 0;
  const [site] = readSites(db, [{ name: 'Esempio', url: 'https://example.com' }], now);
  assert.equal(site?.latest?.status, 503);
  const checkSql = queries
    .filter((sql) => sql.toLowerCase().includes('site_checks'))
    .join('\n')
    .toLowerCase();
  assert.match(checkSql, /order by.*desc/);
  assert.match(checkSql, /limit/);
});
