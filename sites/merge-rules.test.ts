import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeFallbackWrites } from '../../apps/server/src/core/replica-merge.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import { sitesModule } from './server.ts';

void test('sites tells the fallback return which tables the server wins', { timeout: 20_000 }, (t) => {
  assert.deepEqual(sitesModule.mergeRules, {
    site_checks: { serverWins: true },
    site_days: { serverWins: true },
    site_alerts: { serverWins: true },
  });

  const root = mkdtempSync(join(tmpdir(), 'hub-sites-merge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [baseDir, pcDir, serverDir] = ['base', 'pc', 'server'].map((side) => join(root, side));
  assert.ok(baseDir && pcDir && serverDir);
  const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));
  const run = (dir: string, sql: string) => {
    const db = openDatabase(join(dir, 'modules', 'sites.db'), migrations);
    try {
      db.$client.exec(sql);
    } finally {
      db.$client.close();
    }
  };
  run(baseDir, `INSERT INTO site_days VALUES ('https://example.com', '2026-12-08', 1, 0, 0, 'ok')`);
  cpSync(baseDir, pcDir, { recursive: true });
  cpSync(baseDir, serverDir, { recursive: true });
  run(
    pcDir,
    `INSERT INTO site_checks (id, site, at, latency) VALUES (1, 'https://example.com', 1, 10);
    UPDATE site_days SET checks = 2;
    INSERT INTO site_alerts VALUES ('https://example.com', 1)`,
  );
  run(
    serverDir,
    `INSERT INTO site_checks (id, site, at, latency) VALUES (1, 'https://example.com', 2, 20);
    UPDATE site_days SET checks = 3;
    INSERT INTO site_alerts VALUES ('https://example.com', 2)`,
  );

  const rules = { 'modules/sites.db': sitesModule.mergeRules ?? {} };
  assert.equal(mergeFallbackWrites({ baseDir, pcDir, serverDir, rules }).ok, true);
  const db = openDatabase(join(serverDir, 'modules', 'sites.db'), migrations);
  t.after(() => db.$client.close());
  const column = (sql: string) =>
    db.$client
      .prepare(sql)
      .all()
      .map((row) => Object.values(row)[0]);
  assert.deepEqual(column('SELECT at FROM site_checks'), [2]);
  assert.deepEqual(column('SELECT checks FROM site_days'), [3]);
  assert.deepEqual(column('SELECT since FROM site_alerts'), [2]);
});
