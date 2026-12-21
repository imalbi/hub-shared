import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

void test('study today.tsx never calls invalidateQueries without a queryKey', () => {
  const source = readFileSync(new URL('./today.tsx', import.meta.url), 'utf8');
  const bareCalls = source.match(/invalidateQueries\(\s*\)/g) ?? [];
  assert.equal(bareCalls.length, 0, `expected 0 key-less invalidateQueries() calls, found ${bareCalls.length}`);
});
