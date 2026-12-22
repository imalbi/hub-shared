import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createDbMemo } from './db-memo.ts';

function openPair(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'hub-db-memo-'));
  const path = join(dir, 'memo.db');
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (n INTEGER)');
  const other = new DatabaseSync(path);
  t.after(() => {
    other.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, other };
}

void test('db memo reuses a value until this connection or another one writes', (t) => {
  const { db, other } = openPair(t);
  const memo = createDbMemo<number>(db);
  let calls = 0;
  const read = () => memo('a', () => ++calls);

  assert.equal(read(), 1);
  assert.equal(read(), 1);
  db.exec('INSERT INTO t VALUES (1)');
  assert.equal(read(), 2, 'a write on this connection recomputes');
  assert.equal(read(), 2);
  other.exec('INSERT INTO t VALUES (2)');
  assert.equal(read(), 3, 'a write on another connection recomputes');
  assert.equal(read(), 3);
});

void test('db memo keeps one value per key and drops them all on a write', (t) => {
  const { db } = openPair(t);
  const memo = createDbMemo<string>(db);
  let calls = 0;
  const read = (key: string) => memo(key, () => `${key}${++calls}`);

  assert.equal(read('a'), 'a1');
  assert.equal(read('b'), 'b2');
  assert.equal(read('a'), 'a1', 'another key does not evict this one');
  db.exec('INSERT INTO t VALUES (1)');
  assert.equal(read('b'), 'b3');
  assert.equal(read('a'), 'a4');
});

void test('db memo does not keep a value whose compute threw', (t) => {
  const { db } = openPair(t);
  const memo = createDbMemo<number>(db);
  assert.throws(() =>
    memo('a', () => {
      throw new Error('boom');
    }),
  );
  assert.equal(
    memo('a', () => 7),
    7,
  );
});
