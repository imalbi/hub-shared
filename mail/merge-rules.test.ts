import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mergeFallbackWrites } from '../../apps/server/src/core/replica-merge.ts';
import { openDatabase } from '../../apps/server/src/db/index.ts';
import mailModule from './server.ts';

void test('mail tells the fallback return which tables the server wins', { timeout: 20_000 }, (t) => {
  assert.deepEqual(mailModule.mergeRules, { inbox_envelopes: { serverWins: true } });

  const root = mkdtempSync(join(tmpdir(), 'hub-mail-merge-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [baseDir, pcDir, serverDir] = ['base', 'pc', 'server'].map((side) => join(root, side));
  assert.ok(baseDir && pcDir && serverDir);
  const migrations = fileURLToPath(new URL('./drizzle', import.meta.url));
  const run = (dir: string, sql: string) => {
    const db = openDatabase(join(dir, 'modules', 'mail.db'), migrations);
    try {
      db.$client.exec(sql);
    } finally {
      db.$client.close();
    }
  };
  run(baseDir, `INSERT INTO inbox_envelopes VALUES ('work', '[]')`);
  cpSync(baseDir, pcDir, { recursive: true });
  cpSync(baseDir, serverDir, { recursive: true });
  run(pcDir, `UPDATE inbox_envelopes SET envelopes = '[1]'`);
  run(serverDir, `UPDATE inbox_envelopes SET envelopes = '[2]'`);

  const rules = { 'modules/mail.db': mailModule.mergeRules ?? {} };
  assert.equal(mergeFallbackWrites({ baseDir, pcDir, serverDir, rules }).ok, true);
  const db = openDatabase(join(serverDir, 'modules', 'mail.db'), migrations);
  t.after(() => db.$client.close());
  const column = (sql: string) =>
    db.$client
      .prepare(sql)
      .all()
      .map((row) => Object.values(row)[0]);
  assert.deepEqual(column('SELECT envelopes FROM inbox_envelopes'), ['[2]']);
});
