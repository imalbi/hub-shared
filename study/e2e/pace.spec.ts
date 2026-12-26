import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

const PLAN = 'pace-e2e';

function shiftIso(iso: string, days: number) {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

test('Ritmo: ticked steps on three days give the pace and a realistic end later than the plan, few days give no number', async ({
  page,
  pc,
}) => {
  test.setTimeout(90000);
  const inbox = fakeStoragePath('study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const base = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  const plan = {
    ...base,
    id: PLAN,
    title: 'Ritmo',
    phases: [],
    subjects: [{ id: 'r', name: 'Ritmo' }],
    threads: [{ id: 'r-t', subject: 'r', title: 'Ritmo' }],
    days: Array.from({ length: 10 }, (_, idx) => ({
      ...base.days[0],
      id: `D${idx + 1}`,
      subject: 'r',
      phase: undefined,
      minutes: undefined,
      threads: ['r-t'],
      title: `Ritmo blocco ${idx + 1}`,
      blocks: [
        {
          id: `b${idx + 1}`,
          title: `Ritmo blocco ${idx + 1}`,
          steps: [{ id: `s${idx + 1}`, text: `Passo ${idx + 1}`, minutes: 30 }],
        },
      ],
    })),
  };
  const file = join(inbox, `${PLAN}.json`);
  await writeFile(file, JSON.stringify(plan));

  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const prevActive = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const prevPreferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const prevGlobal = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  db.prepare("DELETE FROM progress WHERE plan_id IN (?, '*')").run(PLAN);

  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: `${PLAN}.json` } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [0, 1, 2, 3, 4, 5, 6], maxSubjects: 1 } })
      ).ok(),
    ).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { [`${PLAN}:r`]: 100 } } })).ok()).toBe(true);

    const today: string = (await (await pc.get('/trpc/study.placement')).json()).result.data.today;
    const seed = db.prepare("INSERT OR REPLACE INTO progress (plan_id, kind, id, value) VALUES (?, 'stepAt', ?, ?)");
    const done = db.prepare("INSERT OR REPLACE INTO progress (plan_id, kind, id, value) VALUES (?, 'step', ?, 'done')");
    // Two 30-minute steps on each of the three previous days: 180 minutes over three distinct days.
    ['s1', 's2', 's3', 's4', 's5', 's6'].forEach((id, idx) => {
      const day = shiftIso(today, -(1 + Math.floor(idx / 2)));
      seed.run(PLAN, id, `${day}T12:00:00`);
      done.run(PLAN, id);
    });

    const pace = (await (await pc.get('/trpc/study.placement')).json()).result.data.pace;
    expect(pace.status).toBe('ok');
    expect(pace.days).toBe(3);
    expect(pace.doneMinutes).toBe(180);
    expect(pace.plannedMinutes).toBe(1200);
    expect(pace.perWeek).toBe(90);
    const [row] = pace.plans;
    expect(row.planId).toBe(PLAN);
    expect(row.realisticEnd > row.estimatedEnd).toBe(true);

    await page.goto('/desk/studio?tab=piano');
    const card = page.getByRole('region', { name: 'Ritmo', exact: true });
    await expect(card).toBeVisible();
    await expect(card.locator('[data-readout]')).toContainText('3 h');
    await expect(card.getByText('su 20 h previste')).toBeVisible();
    await expect(card.getByText('A questo ritmo')).toBeVisible();
    await expect(card.getByText(/^Il piano:/)).toBeVisible();

    // Ticking a step is not a plan change: weekly hours stay as set.
    expect((await (await pc.get('/trpc/study.placement')).json()).result.data.settings.hours).toBe(10);

    // Ticks on fewer than three days: one line, no figure.
    db.prepare("DELETE FROM progress WHERE plan_id = ? AND kind = 'stepAt' AND id IN ('s3', 's4', 's5', 's6')").run(
      PLAN,
    );
    await page.reload();
    const few = page.getByRole('region', { name: 'Ritmo', exact: true });
    await expect(few.getByText('Ancora pochi dati sul ritmo')).toBeVisible();
    await expect(few.getByText('A questo ritmo')).toHaveCount(0);
    // No data: plain lines, not a box inside the card.
    await expect(few).toHaveCSS('border-top-width', '0px');
    await expect(few).toHaveCSS('padding-top', '0px');
    await expect(few).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN (?, '*')").run(PLAN);
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (prevPreferences) {
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        prevPreferences.weekly_hours,
        prevPreferences.mix,
      );
    }
    const restoreGlobal = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of prevGlobal) restoreGlobal.run(row.kind, row.id, row.value);
    db.prepare('DELETE FROM days WHERE plan_id = ?').run(PLAN);
    db.prepare('DELETE FROM plans WHERE id = ?').run(PLAN);
    const restorePlan = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of prevActive) if (typeof row.id === 'string') restorePlan.run(row.id);
    db.close();
    await rm(file, { force: true });
  }
});
