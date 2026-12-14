import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLinkedCalendar } from '../../apps/server/src/modules/calendar/calendar.ts';
import { openDatabase, openDb } from '../../apps/server/src/db/index.ts';
import { applyEventChange, backfillInterviewEvents, interviewEvent } from './interview-events.ts';
import { jobApplied, jobInterview, jobs } from './schema.ts';

function setup() {
  const db = openDatabase(':memory:', fileURLToPath(new URL('./drizzle', import.meta.url)));
  const coreDb = openDb(':memory:');
  const { calendar, capability: linked } = createLinkedCalendar(coreDb);
  const key = 'vetrix:1';
  db.insert(jobs)
    .values({
      key,
      comparisonKey: key,
      title: 'Dev',
      company: 'Vetrix',
      location: 'Roma',
      site: 'indeed',
      url: 'https://x.test/1',
      score: 1,
      total: 1,
      reasons: [],
      categories: [],
      isRemote: false,
      detailsMissing: false,
      firstSeen: new Date(0),
    })
    .run();
  db.insert(jobApplied)
    .values({ key, appliedAt: new Date(0), status: 'interviewing' })
    .run();
  return { db, coreDb, calendar, linked, key };
}

void test('interviewEvent: local day and time, end from "N min", midnight is a day-only event', () => {
  const at = new Date(2026, 11, 14, 11, 15).getTime();
  assert.deepEqual(interviewEvent('Vetrix', 'Meet 30 min', at), {
    title: 'Colloquio Vetrix (Meet 30 min)',
    day: '2026-12-14',
    start: '11:15',
    end: '11:45',
  });
  assert.equal(interviewEvent('Vetrix', 'Meet', at).end, null);
  assert.equal(interviewEvent('Vetrix', 'Meet', new Date(2026, 11, 14).getTime()).start, null);
});

void test('C2: the backfill adopts the hand-added event, creates the rest, and a second run changes nothing', (t) => {
  const { db, coreDb, calendar, linked, key } = setup();
  t.after(() => {
    db.$client.close();
    coreDb.$client.close();
  });
  const now = new Date(2026, 11, 14, 8).getTime();
  const hand = calendar.add({ title: 'Colloquio Vetrix (Google Meet)', day: '2026-12-14', start: '11:15' }, 'desk');
  db.insert(jobInterview)
    .values({ key, scheduledAt: new Date(2026, 11, 14, 11, 15), label: 'Meet' })
    .run();
  db.insert(jobInterview)
    .values({ key, scheduledAt: new Date(2026, 11, 20, 15, 0), label: 'Tecnico' })
    .run();
  db.insert(jobInterview)
    .values({ key, scheduledAt: new Date(2026, 10, 1, 15, 0), label: 'Passato' })
    .run();
  backfillInterviewEvents(db, linked, now);
  backfillInterviewEvents(db, linked, now);
  const all = calendar.range('2026-11-01', '2026-12-31', 'owner');
  assert.deepEqual(
    all.map((event) => event.day),
    ['2026-12-14', '2026-12-20'],
  );
  assert.equal(all[0]?.id, hand.id);
});

void test('C6: a moved event moves the interview, a removed one soft-deletes it, a restored one brings it back; nothing loops', (t) => {
  const { db, coreDb, calendar, linked, key } = setup();
  t.after(() => {
    db.$client.close();
    coreDb.$client.close();
  });
  const now = new Date(2026, 11, 14, 8).getTime();
  const id = db
    .insert(jobInterview)
    .values({ key, scheduledAt: new Date(2026, 11, 20, 15, 0), label: 'Tecnico' })
    .returning({ id: jobInterview.id })
    .get().id;
  backfillInterviewEvents(db, linked, now);
  let calls = 0;
  linked.onLinkedChange('lavoro:interview:', (change) => {
    calls++;
    applyEventChange(db, change, now);
  });
  const [event] = calendar.range('2026-12-20', '2026-12-20', 'owner');
  calendar.update(event?.id ?? '', { title: 'Colloquio, spostato', day: '2026-12-21', start: '10:30' });
  const stored = () => db.select().from(jobInterview).get();
  assert.deepEqual(stored()?.scheduledAt, new Date(2026, 11, 21, 10, 30));
  assert.equal(stored()?.label, 'Tecnico');
  calendar.setRemoved(event?.id ?? '', true);
  assert.equal(stored()?.removedAt?.getTime(), now);
  calendar.setRemoved(event?.id ?? '', false);
  assert.equal(stored()?.removedAt, null);
  assert.equal(calls, 3);
  assert.equal(stored()?.id, id);
});
