import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { weeklyApplications } from './stats.ts';

const originalTimezone = process.env.TZ;
beforeEach(() => {
  process.env.TZ = 'Europe/Rome';
});
afterEach(() => {
  if (originalTimezone === undefined) delete process.env.TZ;
  else process.env.TZ = originalTimezone;
});
const at = (date: string) => new Date(date).getTime();
const applied = (key: string, date: string, notes: string | null = null) => ({
  key,
  application: { appliedAt: at(date), notes },
});

await test('local Monday boundaries split Sunday and Monday across the year without overlap', () => {
  const result = weeklyApplications(
    [applied('sunday', '2026-01-04T23:59:59.999+01:00'), applied('monday', '2026-01-05T00:00:00+01:00')],
    at('2026-01-05T12:00:00+01:00'),
  );
  assert.deepEqual(result, {
    weeks: [
      { start: at('2025-12-29T00:00:00+01:00'), end: at('2026-01-05T00:00:00+01:00'), sent: 1 },
      { start: at('2026-01-05T00:00:00+01:00'), end: at('2026-01-12T00:00:00+01:00'), sent: 1 },
    ],
    unknownDates: 0,
  });
});

await test('intervening and current weeks include zero, including an empty dataset', () => {
  const now = at('2026-01-19T12:00:00+01:00');
  assert.deepEqual(
    weeklyApplications([applied('old', '2026-01-04T12:00:00+01:00')], now).weeks.map((w) => w.sent),
    [1, 0, 0, 0],
  );
  assert.deepEqual(weeklyApplications([], now), {
    weeks: [
      {
        start: at('2026-01-19T00:00:00+01:00'),
        end: at('2026-01-26T00:00:00+01:00'),
        sent: 0,
      },
    ],
    unknownDates: 0,
  });
});

await test('known imported dates count once; estimated and missing dates stay explicitly unknown', () => {
  const now = at('2026-01-06T12:00:00+01:00');
  const rows = [
    { ...applied('known-import', '2026-01-05T12:00:00+01:00'), importedAt: now },
    applied('estimated', '2026-01-05T12:00:00+01:00', 'data stimata'),
    applied('estimated-note', '2026-01-05T12:00:00+01:00', 'Importazione (data stimata)'),
    { key: 'missing', application: { appliedAt: null }, importedAt: now },
    { key: 'invalid', application: { appliedAt: NaN } },
    { key: 'out-of-range', application: { appliedAt: 9e15 } },
    { key: 'unapplied', application: null },
  ];
  assert.equal(weeklyApplications(rows, now).unknownDates, 5);
  assert.deepEqual(
    weeklyApplications(rows, now).weeks.map((w) => w.sent),
    [1],
  );
  assert.deepEqual(
    weeklyApplications(rows.slice(1), now).weeks.map((w) => w.sent),
    [0],
  );
});

await test('one application key counts once regardless of status, interviews or linked mail, without writes', () => {
  const application = {
    key: 'same',
    application: {
      appliedAt: at('2026-01-05T12:00:00+01:00'),
      status: 'expired',
      interviews: [{ scheduledAt: at('2026-01-12') }, { scheduledAt: at('2026-01-13') }],
      lastMail: { kind: 'received', at: at('2026-01-14') },
    },
  };
  const rows = [
    application,
    structuredClone(application),
    applied('unknown', '2026-01-05', 'data stimata'),
    applied('unknown', '2026-01-05', 'data stimata'),
  ];
  const before = structuredClone(rows);
  const result = weeklyApplications(rows, at('2026-01-06T12:00:00+01:00'));
  assert.equal(
    result.weeks.reduce((sum, week) => sum + week.sent, 0),
    1,
  );
  assert.equal(result.unknownDates, 1);
  assert.deepEqual(rows, before);
});

for (const [date, start, end, hours] of [
  ['2026-03-29T12:00:00+02:00', '2026-03-23T00:00:00+01:00', '2026-03-30T00:00:00+02:00', 167],
  ['2026-10-25T12:00:00+01:00', '2026-10-19T00:00:00+02:00', '2026-10-26T00:00:00+01:00', 169],
] as const) {
  await test(`local calendar week spans ${hours} hours at DST transition`, () => {
    const result = weeklyApplications([applied('dst', date)], at(date));
    assert.deepEqual(result.weeks, [{ start: at(start), end: at(end), sent: 1 }]);
    assert.equal((at(end) - at(start)) / 3_600_000, hours);
  });
}

await test('only the most recent 12 weeks are listed, the current one last', () => {
  const now = at('2026-06-01T12:00:00+02:00');
  const result = weeklyApplications([applied('old', '2025-01-06T12:00:00+01:00')], now);
  assert.equal(result.weeks.length, 12);
  assert.equal(result.weeks.at(-1)?.start, at('2026-06-01T00:00:00+02:00'));
  assert.ok(result.weeks.every((week) => week.sent === 0));
});
