import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { clean, seed } from './calendar-data.ts';
import { minutesLabel } from '../format-minutes.ts';
import { RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';
import { legiblePlan } from './study-fixtures.ts';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';

// Sunday 15 November 2026, 10:00: the month grid starts on Monday 26 October.
const NOW = new Date(2026, 10, 15, 10, 0);

test.beforeEach(async ({ page, pc }) => {
  await page.clock.install({ time: NOW });
  await seed(pc);
});
test.afterEach(async ({ pc }) => clean(pc));

test('Studio calendar folds computed blocks into one row per subject per day, opens Studio and skips days off', async ({
  page,
  pc,
}) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const preferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const global = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare("DELETE FROM progress WHERE plan_id = '*'").run();
  try {
    const inbox = join(RUN_TMP, 'study', 'in-arrivo');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'calendar.json'), JSON.stringify(await legiblePlan()));
    expect((await pc.post('/trpc/study.activate', { data: { name: 'calendar.json' } })).ok()).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 6, mix: { 'example:a': 100 } } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 2 } })
      ).ok(),
    ).toBe(true);
    const placement = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    const scheduled = placement.days[0];
    expect(scheduled.date).toBe(placement.today);
    expect(scheduled.blocks.length).toBeGreaterThanOrEqual(3);
    const totalMinutes = scheduled.blocks.reduce(
      (sum: number, item: { allocatedMinutes: number }) => sum + item.allocatedMinutes,
      0,
    );
    const expectedLabel = `Studio: Botanica, ${minutesLabel(totalMinutes)}`;
    await page.clock.setSystemTime(new Date(`${placement.today}T10:00:00`));
    await page.goto('/desk/calendar');
    const monthName = new Intl.DateTimeFormat('it-IT', { month: 'long', year: 'numeric' }).format(
      new Date(`${placement.today}T12:00:00`),
    );
    const month = page.getByRole('region', { name: monthName });
    const dayCell = month.locator(`[data-day="${placement.today}"]`);
    const row = dayCell.getByRole('button', { name: expectedLabel, exact: true });
    await expect(row).toBeVisible();
    await expect(dayCell.getByRole('button', { name: /^Studio:/ })).toHaveCount(1);
    await expect(dayCell.getByRole('button', { name: /Mattino|Pomeriggio|Chiusura/ })).toHaveCount(0);
    await expect(dayCell.getByText(/^\+\d+$/)).toHaveCount(0);
    await row.click();
    await expect(page).toHaveURL(/\/desk\/studio$/);

    expect((await pc.post('/trpc/study.setDayOff', { data: { date: placement.today, off: true } })).ok()).toBe(true);
    await page.goto('/desk/calendar');
    await expect(month).toBeVisible();
    await expect(dayCell.getByRole('button', { name: /^Studio:/ })).toHaveCount(0);
  } finally {
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (preferences)
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        preferences.weekly_hours,
        preferences.mix,
      );
    db.prepare("DELETE FROM progress WHERE plan_id = '*'").run();
    const restore = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of global) restore.run(row.kind, row.id, row.value);
    db.close();
  }
});

test('owner all-day event marks the day busy in Studio and allows studying anyway (B1)', async ({ page, pc }) => {
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const preferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const global = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare("DELETE FROM progress WHERE plan_id = '*'").run();
  try {
    const inbox = join(RUN_TMP, 'study', 'in-arrivo');
    await mkdir(inbox, { recursive: true });
    await writeFile(join(inbox, 'busy-day.json'), JSON.stringify(await legiblePlan()));
    expect((await pc.post('/trpc/study.activate', { data: { name: 'busy-day.json' } })).ok()).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 14, mix: { 'example:a': 100 } } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 2 } })
      ).ok(),
    ).toBe(true);
    const initial = (await (await pc.get('/trpc/study.placement')).json()).result.data;
    const tomorrow = new Date(Date.parse(`${initial.today}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
    const dayAfter = new Date(Date.parse(`${initial.today}T12:00:00Z`) + 2 * 86_400_000).toISOString().slice(0, 10);
    expect((await pc.post('/trpc/calendar.add', { data: { title: 'Gita in montagna', day: tomorrow } })).ok()).toBe(
      true,
    );
    expect(
      (await pc.post('/trpc/calendar.add', { data: { title: 'Festa', day: dayAfter, person: 'Persona A' } })).ok(),
    ).toBe(true);

    await page.clock.setSystemTime(new Date(`${initial.today}T10:00:00`));
    await page.goto('/desk/studio');
    await expect(page.getByText('Giorno occupato: Gita in montagna')).toBeVisible();
    await expect(page.getByText('Giorno occupato: Festa')).toHaveCount(0);

    const tomorrowLabel = new Date(`${tomorrow}T12:00:00`).toLocaleDateString('it-IT', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    });
    const restoreButton = page.getByRole('button', { name: `Ripristina studio per ${tomorrowLabel}` });
    await expect(restoreButton).toContainText('Studio questo giorno');
    await restoreButton.click();
    await expect(page.getByText('Giorno occupato: Gita in montagna')).toHaveCount(0);
  } finally {
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (preferences)
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        preferences.weekly_hours,
        preferences.mix,
      );
    db.prepare("DELETE FROM progress WHERE plan_id = '*'").run();
    const restore = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of global) restore.run(row.kind, row.id, row.value);
    db.close();
  }
});
