import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pickToPrepare, type PickPosting } from './pick.ts';

function posting(overrides: Partial<PickPosting> & { key: string }): PickPosting {
  return {
    total: 0,
    firstSeen: 1_000,
    archivedAt: null,
    deletedAt: null,
    blacklistRule: null,
    application: null,
    opinion: null,
    ...overrides,
  };
}

void test('A1: orders by possibility then Interesse (total) then firstSeen, capped at three', () => {
  const items = [
    posting({ key: 'fuori-high', total: 90, opinion: { possibility: 'fuori' } }),
    posting({ key: 'bassa-1', total: 50, opinion: { possibility: 'bassa' } }),
    posting({ key: 'no-op-old', total: 40, firstSeen: 100 }),
    posting({ key: 'no-op-new', total: 40, firstSeen: 500 }),
    posting({ key: 'media-1', total: 20, opinion: { possibility: 'media' } }),
    posting({ key: 'alta-low', total: 10, opinion: { possibility: 'alta' } }),
    posting({ key: 'alta-high', total: 30, opinion: { possibility: 'alta' } }),
    posting({ key: 'media-high', total: 80, opinion: { possibility: 'media' } }),
  ];

  const picked = pickToPrepare(items);
  assert.deepEqual(
    picked.map((p) => p.key),
    ['alta-high', 'alta-low', 'media-high'],
  );
});

void test('A1: excludes applied, archived, deleted, blacklisted and already prepared postings', () => {
  const items = [
    posting({ key: 'has-app', total: 99, opinion: { possibility: 'alta' }, application: { status: 'pending' } }),
    posting({ key: 'closed-app', total: 98, opinion: { possibility: 'alta' } }),
    posting({ key: 'archived', total: 97, opinion: { possibility: 'alta' }, archivedAt: 100 }),
    posting({ key: 'deleted', total: 96, opinion: { possibility: 'alta' }, deletedAt: 100 }),
    posting({ key: 'blacklisted', total: 95, opinion: { possibility: 'alta' }, blacklistRule: 3 }),
    posting({ key: 'prepared', total: 94, opinion: { possibility: 'alta' } }),
    posting({ key: 'ok-media', total: 15, opinion: { possibility: 'media' } }),
    posting({ key: 'ok-none', total: 25 }),
  ];

  const picked = pickToPrepare(items, {
    appliedKeys: new Set(['closed-app']),
    preparedKeys: new Set(['prepared']),
    limit: 5,
  });
  assert.deepEqual(
    picked.map((p) => p.key),
    ['ok-media', 'ok-none'],
  );
});

void test('A1: never returns the same posting twice and respects limit <= 0', () => {
  const items = [
    posting({ key: 'dup', total: 20, opinion: { possibility: 'alta' } }),
    posting({ key: 'dup', total: 10, opinion: { possibility: 'alta' } }),
    posting({ key: 'other', total: 5, opinion: { possibility: 'alta' } }),
  ];
  assert.deepEqual(
    pickToPrepare(items).map((p) => p.key),
    ['dup', 'other'],
  );
  assert.deepEqual(pickToPrepare(items, { limit: 0 }), []);
});
