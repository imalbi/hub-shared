import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from '../../../apps/e2e/tests/fixtures.ts';
import { PC_URL, RUN_TMP, fakeStoragePath } from '../../../apps/e2e/tests/hosts.ts';

test('remaining estimates follow ticks and show unestimated steps', async ({ page, pc }, testInfo) => {
  const inbox = join(RUN_TMP, 'study', 'in-arrivo');
  await mkdir(inbox, { recursive: true });
  const plan = JSON.parse(await readFile(new URL('../fixtures/example.json', import.meta.url), 'utf8'));
  plan.id = 'estimate';
  plan.subjects = [plan.subjects[0]];
  plan.threads = [plan.threads[0]];
  plan.phases = [];
  plan.days = [
    {
      ...plan.days[0],
      phase: undefined,
      minutes: undefined,
      blocks: [
        {
          id: 'estimate-block',
          title: 'Studio',
          steps: [
            { id: 'estimated-first', text: 'Prima lettura', minutes: 60 },
            { id: 'estimated-second', text: 'Seconda lettura', minutes: 120 },
          ],
        },
      ],
    },
  ];
  const file = join(inbox, 'estimate.json');
  await writeFile(file, JSON.stringify(plan));
  const db = new DatabaseSync(fakeStoragePath('modules', 'study.db'));
  const active = db.prepare('SELECT id FROM plans WHERE active = 1').all();
  const preferences = db.prepare("SELECT weekly_hours, mix FROM preferences WHERE plan_id = '*'").get();
  const globalProgress = db.prepare("SELECT kind, id, value FROM progress WHERE plan_id = '*'").all();
  db.prepare('UPDATE plans SET active = 0').run();
  try {
    expect((await pc.post('/trpc/study.activate', { data: { name: 'estimate.json' } })).ok()).toBe(true);
    expect((await pc.post('/trpc/study.setMix', { data: { hours: 10, mix: { 'estimate:a': 100 } } })).ok()).toBe(true);
    expect(
      (
        await pc.post('/trpc/study.setAvailability', { data: { weekdays: [new Date().getDay()], maxSubjects: 1 } })
      ).ok(),
    ).toBe(true);
    await page.setViewportSize({ width: 3840, height: 2160 });
    await page.goto(`${PC_URL}/desk/studio?tab=piani`);
    await expect(page.getByText('Circa 3 ore rimaste, 0,3 settimane a questo ritmo')).toBeVisible();
    await page.getByRole('tab', { name: 'Oggi', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Prima lettura' }).check();
    await page.getByRole('tab', { name: 'Materie', exact: true }).click();
    await expect(page.getByText('Circa 2 ore rimaste, 0,2 settimane a questo ritmo')).toBeVisible();
    const row = db.prepare("SELECT data FROM days WHERE plan_id = 'estimate' AND id = 'A01'").get();
    if (typeof row?.data !== 'string') throw new Error('Missing fixture day');
    const day = JSON.parse(row.data);
    day.blocks[0].steps.push({ id: 'unknown', text: 'Da stimare' });
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'estimate' AND id = 'A01'").run(JSON.stringify(day));
    await page.reload();
    await expect(page.getByText('2 ore stimate · 1 passo da stimare')).toBeVisible();
    await expect(page.getByText(/settimane a questo ritmo/)).toHaveCount(0);
    await testInfo.attach('estimate-4k', { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('tab', { name: 'Piano', exact: true }).click();
    await page.getByRole('button', { name: /^Studio 120 min/ }).click();
    await expect(page.getByText('Prima lettura')).toBeVisible();
    await expect(page.getByText('Da stimare', { exact: true })).toBeVisible();
    await testInfo.attach('piano-4k', { body: await page.screenshot(), contentType: 'image/png' });
    delete day.blocks[0].steps[1].minutes;
    db.prepare("UPDATE days SET data = ? WHERE plan_id = 'estimate' AND id = 'A01'").run(JSON.stringify(day));
    await page.reload();
    await page.getByRole('tab', { name: 'Materie', exact: true }).click();
    await expect(page.getByText('2 passi da stimare')).toBeVisible();
    await expect(page.getByText('0 ore stimate')).toHaveCount(0);
  } finally {
    db.prepare("DELETE FROM progress WHERE plan_id IN ('estimate', '*')").run();
    db.prepare("DELETE FROM preferences WHERE plan_id = '*'").run();
    if (preferences)
      db.prepare("INSERT INTO preferences (plan_id, weekly_hours, mix) VALUES ('*', ?, ?)").run(
        preferences.weekly_hours,
        preferences.mix,
      );
    const restoreProgress = db.prepare("INSERT INTO progress (plan_id, kind, id, value) VALUES ('*', ?, ?, ?)");
    for (const row of globalProgress) restoreProgress.run(row.kind, row.id, row.value);
    db.prepare("DELETE FROM days WHERE plan_id = 'estimate'").run();
    db.prepare("DELETE FROM plans WHERE id = 'estimate'").run();
    const restore = db.prepare('UPDATE plans SET active = 1 WHERE id = ?');
    for (const row of active) if (typeof row.id === 'string') restore.run(row.id);
    db.close();
    await rm(file, { force: true });
  }
});
