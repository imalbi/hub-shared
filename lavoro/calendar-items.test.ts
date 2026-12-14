import assert from 'node:assert/strict';
import { test } from 'node:test';
import { calendarItemsOf } from './calendar-items.ts';

void test('a deadline keeps only its day, as a work item', () => {
  const items = calendarItemsOf({
    deadlines: [{ id: 7, day: '2026-11-17', ask: 'Inviare i documenti', sender: 'carla@example.org' }],
  });
  assert.deepEqual(
    items.map(({ day, time, kind, title }) => [day, time, kind, title]),
    [['2026-11-17', undefined, 'work', 'Inviare i documenti']],
  );
  assert.equal(items[0]?.origin, 'da carla@example.org');
});
